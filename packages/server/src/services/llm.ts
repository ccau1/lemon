import { spawn } from "node:child_process";
import OpenAI from "openai";
import type { ModelConfig } from "@lemon/shared";
import { isCliProvider } from "@lemon/shared";
import { getCliHandler } from "@lemon/shared/providers/cli-handlers";
import { ModelRegistry } from "../config/model-registry.js";
import { ConfigManager } from "../config/settings.js";

const THINK_OPEN_TAGS = ["<think>", "<thinking>"];
const THINK_CLOSE_TAGS = ["</think>", "</thinking>"];

/**
 * Provider-agnostic reasoning extraction: some models (Ollama deepseek-r1,
 * Qwen, etc.) emit inline <think>...</think> tags inside content instead of
 * structured reasoning fields. Wraps an event stream and splits those tags
 * into reasoning events, holding back a small tail to avoid emitting
 * partial tags across chunk boundaries.
 */
async function* withInlineThinking(
  inner: AsyncIterable<{ type: "content" | "reasoning"; text: string }>
): AsyncIterable<{ type: "content" | "reasoning"; text: string }> {
  let buffer = "";
  let inThink = false;
  const HOLD = "</thinking>".length;

  function firstTag(tags: string[]): { idx: number; tag: string } | null {
    let best: { idx: number; tag: string } | null = null;
    for (const tag of tags) {
      const idx = buffer.indexOf(tag);
      if (idx !== -1 && (best === null || idx < best.idx)) best = { idx, tag };
    }
    return best;
  }

  function drain(flush: boolean): Array<{ type: "content" | "reasoning"; text: string }> {
    const out: Array<{ type: "content" | "reasoning"; text: string }> = [];
    for (;;) {
      if (inThink) {
        const close = firstTag(THINK_CLOSE_TAGS);
        if (close) {
          out.push({ type: "reasoning", text: buffer.slice(0, close.idx) });
          buffer = buffer.slice(close.idx + close.tag.length);
          inThink = false;
          continue;
        }
        if (flush || buffer.length > HOLD) {
          const keep = flush ? 0 : HOLD;
          out.push({ type: "reasoning", text: buffer.slice(0, buffer.length - keep) });
          buffer = buffer.slice(buffer.length - keep);
        }
        break;
      }
      const open = firstTag(THINK_OPEN_TAGS);
      if (open) {
        if (open.idx > 0) out.push({ type: "content", text: buffer.slice(0, open.idx) });
        buffer = buffer.slice(open.idx + open.tag.length);
        inThink = true;
        continue;
      }
      if (flush || buffer.length > HOLD) {
        const keep = flush ? 0 : HOLD;
        if (buffer.length - keep > 0) {
          out.push({ type: "content", text: buffer.slice(0, buffer.length - keep) });
          buffer = buffer.slice(buffer.length - keep);
        }
      }
      break;
    }
    return out;
  }

  for await (const ev of inner) {
    if (ev.type === "reasoning") {
      yield ev;
      continue;
    }
    buffer += ev.text;
    yield* drain(false);
  }
  yield* drain(true);
}

export class LlmService {
  private clients = new Map<string, OpenAI>();

  constructor(
    private modelRegistry: ModelRegistry,
    private configManager: ConfigManager
  ) {}

  getModelById(id: string): ModelConfig | undefined {
    return this.modelRegistry.get(id);
  }

  async resolveModel(
    workspaceId: string,
    projectId: string,
    step: string
  ): Promise<ModelConfig | undefined> {    // 1. Check per-project/step override in workspace config
    const overrides = this.configManager.resolve(workspaceId).stepModelOverrides[projectId];
    const overrideId = (overrides as Record<string, string | undefined> | undefined)?.[step];
    if (overrideId) {
      const m = this.modelRegistry.get(overrideId);
      if (m) return m;
    }

    // 2. Check workspace/default config for step
    const settings = this.configManager.resolve(workspaceId);
    const defaultModelId = (settings.defaultModels as Record<string, string | undefined>)[step];
    if (defaultModelId) {
      const m = this.modelRegistry.get(defaultModelId);
      if (m) return m;
    }

    // 3. Fallback to any registered model
    const all = this.modelRegistry.list();
    return all[0];
  }

  private getClient(config: ModelConfig): OpenAI {
    const key = config.id;
    if (!this.clients.has(key)) {
      this.clients.set(
        key,
        new OpenAI({
          apiKey: config.apiKey ?? "sk-no-key",
          baseURL: config.baseUrl,
        })
      );
    }
    return this.clients.get(key)!;
  }

  private formatCliPrompt(
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>
  ): string {
    return messages
      .map((m) => {
        const label = m.role === "system" ? "System" : m.role === "user" ? "User" : "Assistant";
        return `=== ${label} ===\n${m.content}`;
      })
      .join("\n\n");
  }

  private async enrichCliError(
    config: ModelConfig,
    stderr: string,
    stdout: string
  ): Promise<string> {
    const handler = await getCliHandler(config.provider);
    if (!handler?.enrichError) return stderr || stdout;
    const enriched = handler.enrichError(stderr, stdout);
    return enriched;
  }

  private async chatCli(
    config: ModelConfig,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    workspacePath?: string,
    signal?: AbortSignal,
    timeoutMs = 900_000 // 15 minutes
  ): Promise<string> {
    const handler = await getCliHandler(config.provider);
    if (!handler) {
      throw new Error(`No CLI handler registered for provider: ${config.provider}`);
    }
    const prompt = this.formatCliPrompt(messages);
    const [cmd, baseArgs] = handler.getCommand(config);
    const args = [...baseArgs, prompt];
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], cwd: workspacePath });
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGTERM");
        const killTimeout = setTimeout(() => {
          child.kill("SIGKILL");
        }, 5000);
        child.once("close", () => clearTimeout(killTimeout));
        reject(new Error(`${config.provider} timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timeout);
        child.kill("SIGTERM");
        const killTimeout = setTimeout(() => {
          child.kill("SIGKILL");
        }, 5000);
        child.once("close", () => clearTimeout(killTimeout));
        reject(new Error("Run cancelled by user"));
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort);
      }
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (data) => {
        stdout += data;
      });
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      child.on("error", (err: any) => {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener("abort", onAbort);
        if (err.code === "ENOENT" && err.syscall === "spawn") {
          reject(new Error(`Command '${cmd}' not found. Please install it or check your PATH.`));
        } else {
          reject(new Error(`Failed to spawn ${cmd}: ${err.message}`));
        }
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (signal) signal.removeEventListener("abort", onAbort);
        if (code !== 0) {
          this.enrichCliError(config, stderr, stdout).then((details) => {
            reject(new Error(`${config.provider} exited with code ${code}: ${details}`));
          });
        } else {
          resolve(stdout.trim());
        }
      });
      child.stdin.end();
    });
  }

  private async chatStreamCli(
    config: ModelConfig,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    workspacePath?: string,
    signal?: AbortSignal
  ): Promise<AsyncIterable<string>> {
    const handler = await getCliHandler(config.provider);
    if (!handler) {
      throw new Error(`No CLI handler registered for provider: ${config.provider}`);
    }
    const prompt = this.formatCliPrompt(messages);
    const [cmd, baseArgs] = handler.getCommand(config);
    const args = [...baseArgs, prompt];
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], cwd: workspacePath });
    let stderr = "";
    const onAbort = () => {
      child.kill("SIGTERM");
      stderr = "Run cancelled by user";
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort);
      }
    }
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("error", (err: any) => {
      if (signal) signal.removeEventListener("abort", onAbort);
      if (err.code === "ENOENT" && err.syscall === "spawn") {
        stderr = `Command '${cmd}' not found. Please install it or check your PATH.`;
      } else {
        stderr = `Failed to spawn ${cmd}: ${err.message}`;
      }
    });
    child.stdin.end();

    const enrich = this.enrichCliError.bind(this);
    return (async function* () {
      try {
        for await (const chunk of child.stdout) {
          if (signal?.aborted) break;
          yield chunk.toString();
        }
      } finally {
        if (signal) signal.removeEventListener("abort", onAbort);
      }
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      if (code !== 0) {
        const details = await enrich(config, stderr, "");
        throw new Error(`${config.provider} exited with code ${code}: ${details}`);
      }
    })();
  }

  async testConnection(
    config: ModelConfig
  ): Promise<{ success: boolean; durationMs: number; reply?: string; error?: string }> {
    const startedAt = Date.now();
    const messages = [{ role: "user" as const, content: 'Reply with exactly: ok' }];
    try {
      if (isCliProvider(config.provider)) {
        const content = await this.chatCli(config, messages, undefined, undefined, 60_000);
        return { success: true, durationMs: Date.now() - startedAt, reply: content.slice(0, 200) };
      }

      const client = this.getClient(config);
      const body: any = {
        model: config.modelId,
        messages: messages as any,
        max_tokens: 5,
      };
      let response;
      try {
        response = await client.chat.completions.create(body, { timeout: 30_000 });
      } catch (err: any) {
        // Some models (e.g. reasoning models) reject max_tokens; retry without it
        if (err?.status === 400) {
          delete body.max_tokens;
          response = await client.chat.completions.create(body, { timeout: 30_000 });
        } else {
          throw err;
        }
      }
      const content = response.choices[0]?.message?.content ?? "";
      return { success: true, durationMs: Date.now() - startedAt, reply: content.slice(0, 200) };
    } catch (err: any) {
      return {
        success: false,
        durationMs: Date.now() - startedAt,
        error: err?.message || String(err),
      };
    }
  }

  async chat(
    config: ModelConfig,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    workspacePath?: string,
    signal?: AbortSignal
  ): Promise<{ content: string; durationMs: number }> {
    const startedAt = Date.now();
    if (isCliProvider(config.provider)) {
      const content = await this.chatCli(config, messages, workspacePath, signal);
      return { content, durationMs: Date.now() - startedAt };
    }

    const client = this.getClient(config);
    const body: any = {
      model: config.modelId,
      messages: messages as any,
    };
    if (config.temperature !== undefined) {
      body.temperature = config.temperature;
    }
    const response = await client.chat.completions.create(body, { timeout: 300_000, signal });
    const content = response.choices[0]?.message?.content ?? "";
    return { content, durationMs: Date.now() - startedAt };
  }

  async chatStream(
    config: ModelConfig,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    workspacePath?: string,
    signal?: AbortSignal
  ): Promise<AsyncIterable<string>> {
    if (isCliProvider(config.provider)) {
      return this.chatStreamCli(config, messages, workspacePath, signal);
    }

    const client = this.getClient(config);
    const body: any = {
      model: config.modelId,
      messages: messages as any,
      stream: true,
    };
    if (config.temperature !== undefined) {
      body.temperature = config.temperature;
    }
    const stream = await client.chat.completions.create(body, { signal }) as any;

    return (async function* () {
      for await (const chunk of stream) {
        const content = chunk.choices[0]?.delta?.content;
        if (content) yield content;
      }
    })();
  }

  /**
   * Rich stream: separates reasoning (chain-of-thought, e.g. DeepSeek/Qwen
   * `reasoning_content`) from final content. CLI providers emit content only.
   */
  private async chatStreamEventsCli(
    config: ModelConfig,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    workspacePath?: string,
    signal?: AbortSignal
  ): Promise<AsyncIterable<{ type: "content" | "reasoning"; text: string }>> {
    const handler = await getCliHandler(config.provider);
    if (!handler) {
      throw new Error(`No CLI handler registered for provider: ${config.provider}`);
    }
    // Fallback to plain text streaming when the handler has no structured mode
    if (!handler.getStreamCommand || !handler.parseStreamLine) {
      const inner = await this.chatStreamCli(config, messages, workspacePath, signal);
      const typed = (async function* () {
        for await (const text of inner) {
          yield { type: "content" as const, text };
        }
      })();
      return withInlineThinking(typed);
    }
    // Structured CLI output (stream-json) — also run inline think-tag
    // extraction so models that only emit tags are still covered.
    const parseLine = handler.parseStreamLine;

    const prompt = this.formatCliPrompt(messages);
    const [cmd, baseArgs] = handler.getStreamCommand(config);
    const args = [...baseArgs, prompt];
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], cwd: workspacePath });
    let stderr = "";
    const onAbort = () => {
      child.kill("SIGTERM");
      stderr = "Run cancelled by user";
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort);
      }
    }
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("error", (err: any) => {
      if (err.code === "ENOENT" && err.syscall === "spawn") {
        stderr = `Command '${cmd}' not found. Please install it or check your PATH.`;
      } else {
        stderr = `Failed to spawn ${cmd}: ${err.message}`;
      }
    });
    child.stdin.end();

    const enrich = this.enrichCliError.bind(this);
    const structured = (async function* () {
      let lineBuffer = "";
      try {
        for await (const chunk of child.stdout) {
          if (signal?.aborted) break;
          lineBuffer += chunk.toString();
          let nl: number;
          while ((nl = lineBuffer.indexOf("\n")) !== -1) {
            const line = lineBuffer.slice(0, nl).trim();
            lineBuffer = lineBuffer.slice(nl + 1);
            if (!line) continue;
            const events = parseLine(line);
            if (events) {
              for (const ev of events) yield ev;
            }
          }
        }
        const tail = lineBuffer.trim();
        if (tail) {
          const events = parseLine(tail);
          if (events) {
            for (const ev of events) yield ev;
          }
        }
      } finally {
        if (signal) signal.removeEventListener("abort", onAbort);
      }
      const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
      if (code !== 0) {
        const details = await enrich(config, stderr, "");
        throw new Error(`${config.provider} exited with code ${code}: ${details}`);
      }
    })();
    return withInlineThinking(structured);
  }

  async chatStreamEvents(
    config: ModelConfig,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    workspacePath?: string,
    signal?: AbortSignal
  ): Promise<AsyncIterable<{ type: "content" | "reasoning"; text: string }>> {
    if (isCliProvider(config.provider)) {
      return this.chatStreamEventsCli(config, messages, workspacePath, signal);
    }

    const client = this.getClient(config);
    const body: any = {
      model: config.modelId,
      messages: messages as any,
      stream: true,
    };
    if (config.temperature !== undefined) {
      body.temperature = config.temperature;
    }
    const stream = await client.chat.completions.create(body, { signal }) as any;

    const apiEvents = (async function* () {
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta;
        const reasoning = delta?.reasoning_content ?? delta?.reasoning;
        if (reasoning) yield { type: "reasoning" as const, text: reasoning };
        if (delta?.content) yield { type: "content" as const, text: delta.content };
      }
    })();
    return withInlineThinking(apiEvents);
  }
}
