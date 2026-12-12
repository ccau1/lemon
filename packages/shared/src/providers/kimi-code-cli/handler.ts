import type { CliHandler, CliHandlerConfig } from "../index.js";

export function resolveKimiCmdAndArgs(modelId: string): [string, string[]] {
  const separator = modelId.indexOf(":", /^[a-zA-Z]:[\\/]/.test(modelId) ? 2 : 0);
  if (separator <= 1) return [modelId, []];
  const cmd = modelId.slice(0, separator);
  const model = modelId.slice(separator + 1);
  if (!model) return [cmd, []];
  if (model.endsWith(",thinking")) {
    return [cmd, ["--model", model.slice(0, -",thinking".length), "--thinking"]];
  }
  return [cmd, ["--model", model, "--no-thinking"]];
}

function parseAssistantLine(line: string) {
  try {
    const obj = JSON.parse(line);
    // Only assistant messages — tool results ("tool" role) also carry text
    // blocks and must not leak into artifacts or thought streams.
    if (!obj || typeof obj !== "object" || obj.role !== "assistant" || !Array.isArray(obj.content)) return null;
    const events: Array<{ type: "content" | "reasoning"; text: string }> = [];
    for (const block of obj.content) {
      if (block?.type === "think" && typeof block.think === "string") {
        events.push({ type: "reasoning", text: block.think });
      } else if (block?.type === "text" && typeof block.text === "string") {
        events.push({ type: "content", text: block.text });
      }
    }
    return events.length > 0 ? events : null;
  } catch {
    return null;
  }
}

function extractSessionId(output: string): string | undefined {
  const match = output.match(/kimi -r ([a-f0-9-]+)/);
  return match ? match[1] : undefined;
}

export const kimiCodeCliHandler: CliHandler = {
  getCommand(config: CliHandlerConfig): [string, string[]] {
    // --quiet: non-interactive mode that prints only the final assistant text
    //          (equivalent to --print --output-format text --final-message-only)
    // --yolo: explicit auto-approval (safeguards against config overriding the CLI flag)
    // --prompt: pass prompt text explicitly so it never gets parsed as a flag
    const [cmd, modelArgs] = resolveKimiCmdAndArgs(config.modelId);
    return [cmd, ["--quiet", "--yolo", ...modelArgs, "--prompt"]];
  },

  getStreamCommand(config: CliHandlerConfig): [string, string[]] {
    // stream-json emits NDJSON assistant messages with think/text blocks
    const [cmd, modelArgs] = resolveKimiCmdAndArgs(config.modelId);
    return [cmd, ["--print", "--output-format", "stream-json", "--yolo", ...modelArgs, "--prompt"]];
  },

  parseStreamLine(line) {
    return parseAssistantLine(line);
  },

  async enrichError(stderr: string, stdout: string): Promise<string> {
    const sessionId = extractSessionId(stderr + stdout);
    if (!sessionId) return stderr || stdout;

    try {
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");

      const logFile = path.join(os.homedir(), ".kimi", "logs", "kimi.log");
      if (!fs.existsSync(logFile)) return stderr || stdout;

      const logContent = fs.readFileSync(logFile, "utf-8");
      const lines = logContent.split("\n");
      const relevant = lines
        .filter(
          (l) =>
            l.includes(sessionId) &&
            (/\bERROR\b/.test(l) || /\bWARNING\b/.test(l) || l.includes("failed"))
        )
        .map((l) => {
          const m = l.match(new RegExp(`${sessionId} - (.+)`));
          return m ? m[1].trim() : l.trim();
        })
        .filter(Boolean);

      const unique = [...new Set(relevant)];
      if (unique.length === 0) return stderr || stdout;
      return `${stderr || stdout}\n\nDetails from kimi logs:\n${unique.join("\n")}`;
    } catch {
      return stderr || stdout;
    }
  },
};
