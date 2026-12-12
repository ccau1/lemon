import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node.js";
import { z } from "zod";

const timeout = 10_000;
const modelsSchema = z.array(z.object({
  id: z.string().min(1),
  name: z.string().min(1).optional(),
}));

async function listCopilotModels(): Promise<unknown> {
  const child = spawn("copilot", ["--headless", "--stdio", "--no-auto-update"], {
    cwd: homedir(),
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const connection = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin),
  );
  const deadline = setTimeout(() => child.kill("SIGKILL"), timeout);
  try {
    const exited = new Promise<never>((_, reject) => {
      child.once("error", reject);
      child.once("close", () => reject(new Error("Copilot CLI closed before returning its model catalog")));
    });
    connection.listen();
    const result = await Promise.race([
      connection.sendRequest<unknown>("models.list", {}),
      exited,
    ]);
    return z.object({ models: z.unknown() }).parse(result).models;
  } finally {
    clearTimeout(deadline);
    connection.dispose();
    child.kill("SIGKILL");
  }
}

function listGeminiModels(): Promise<unknown> {
  return new Promise<string>((resolve, reject) => {
    execFile("gemini", ["models", "list", "--output-format", "json"], {
      cwd: homedir(),
      timeout,
      killSignal: "SIGKILL",
      windowsHide: true,
    }, (err, stdout) => err ? reject(err) : resolve(stdout));
  }).then((stdout) => JSON.parse(stdout));
}

async function listClaudeModels(): Promise<unknown> {
  const abortController = new AbortController();
  const deadline = setTimeout(() => abortController.abort(), timeout);
  async function* noPrompt() {
    await new Promise<void>((resolve) => {
      if (abortController.signal.aborted) resolve();
      else abortController.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
  let session: ReturnType<typeof query> | undefined;
  try {
    session = query({
      prompt: noPrompt(),
      options: {
        cwd: homedir(),
        pathToClaudeCodeExecutable: "claude",
        settingSources: ["user"],
        abortController,
      },
    });
    return (await session.supportedModels()).map((model) => ({
      id: model.value,
      name: model.displayName,
    }));
  } finally {
    clearTimeout(deadline);
    abortController.abort();
    session?.close();
  }
}

async function listAcpModels(provider: "grok-cli" | "kimi-code-cli"): Promise<unknown> {
  const isGrok = provider === "grok-cli";
  const child = spawn(isGrok ? "grok" : "kimi", isGrok ? ["agent", "stdio"] : ["acp"], {
    cwd: homedir(),
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  let nextId = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const fail = (error: Error) => {
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.on("close", () => fail(new Error("CLI closed during model discovery")));
  lines.on("line", (line) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      fail(new Error("Invalid ACP response"));
      return;
    }
    const response = z.object({
      id: z.number(),
      result: z.unknown().optional(),
      error: z.object({ message: z.string() }).optional(),
    }).safeParse(message);
    if (!response.success) return;
    const request = pending.get(response.data.id);
    if (!request) return;
    pending.delete(response.data.id);
    if (response.data.error) request.reject(new Error(response.data.error.message));
    else request.resolve(response.data.result);
  });
  const deadline = setTimeout(() => {
    fail(new Error("CLI model discovery timed out"));
    child.kill("SIGKILL");
  }, timeout);
  const request = (method: string, params: object) => new Promise<unknown>((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  try {
    const init = await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "lemon", version: "0.1.0" },
    });
    if (isGrok) {
      const { authMethods } = z.object({
        authMethods: z.array(z.object({ id: z.string() })).default([]),
      }).parse(init);
      const ids = new Set(authMethods.map((method) => method.id));
      const methodId = process.env.XAI_API_KEY && ids.has("xai.api_key")
        ? "xai.api_key"
        : ids.has("cached_token") ? "cached_token" : undefined;
      if (!methodId) throw new Error("Grok CLI authentication is unavailable");
      await request("authenticate", { methodId, _meta: { headless: true } });
    }
    const result = await request("session/new", { cwd: homedir(), mcpServers: [] });
    const option = z.object({ value: z.string().min(1), name: z.string().min(1) });
    const parsed = z.object({
      models: z.object({
        availableModels: z.array(z.object({ modelId: z.string().min(1), name: z.string().min(1) })),
      }).optional(),
      configOptions: z.array(z.object({
        id: z.string(),
        category: z.string().optional(),
        type: z.string(),
        options: z.array(z.union([option, z.object({ options: z.array(option) })])).optional(),
      })).optional(),
    }).parse(result);
    const modelOption = parsed.configOptions?.find((item) =>
      (item.category === "model" || item.id === "model") && item.type === "select"
    );
    if (modelOption?.options) {
      return modelOption.options.flatMap((item) =>
        ("options" in item ? item.options : [item]).map(({ value, name }) => ({ id: value, name }))
      );
    }
    if (!parsed.models) throw new Error("CLI did not provide a model catalog");
    return parsed.models.availableModels.map((model) => ({ id: model.modelId, name: model.name }));
  } finally {
    clearTimeout(deadline);
    lines.close();
    child.kill("SIGKILL");
  }
}

export const subscriptionCliProviders = [
  "claude-code-cli", "copilot-cli", "gemini-cli", "grok-cli", "kimi-code-cli",
] as const;

export async function listCliModels(provider: typeof subscriptionCliProviders[number]) {
  let result: unknown;
  switch (provider) {
    case "claude-code-cli": result = await listClaudeModels(); break;
    case "copilot-cli": result = await listCopilotModels(); break;
    case "gemini-cli": result = await listGeminiModels(); break;
    case "grok-cli":
    case "kimi-code-cli": result = await listAcpModels(provider); break;
  }
  const models = new Map<string, string>();
  for (const { id, name } of modelsSchema.parse(result)) {
    models.set(id, name ?? id);
  }
  return [...models].map(([id, name]) => ({ id, name }));
}
