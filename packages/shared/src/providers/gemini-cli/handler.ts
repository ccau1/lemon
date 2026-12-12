import type { CliHandler, CliHandlerConfig } from "../index.js";

export function resolveGeminiCmdAndArgs(modelId?: string): [string, string[]] {
  if (!modelId || modelId === "gemini" || modelId === "auto") {
    return ["gemini", []];
  }
  const separator = modelId.lastIndexOf(":");
  if (separator > 1) {
    const model = modelId.slice(separator + 1);
    return [modelId.slice(0, separator), model ? ["-m", model] : []];
  }
  if (modelId.startsWith("gemini-")) {
    return ["gemini", ["-m", modelId]];
  }
  return [modelId, []];
}

export const geminiCliHandler: CliHandler = {
  getCommand(config: CliHandlerConfig): [string, string[]] {
    const [cmd, modelArgs] = resolveGeminiCmdAndArgs(config.modelId);
    return [cmd, ["-y", ...modelArgs, "-p"]];
  },

  getStreamCommand(config: CliHandlerConfig): [string, string[]] {
    const [cmd, modelArgs] = resolveGeminiCmdAndArgs(config.modelId);
    return [cmd, ["-y", "-o", "stream-json", ...modelArgs, "-p"]];
  },

  parseStreamLine(line: string) {
    try {
      const obj = JSON.parse(line);
      if (!obj || typeof obj !== "object") return null;
      const events: Array<{ type: "content" | "reasoning"; text: string }> = [];

      if (obj.type === "thought" && typeof obj.content === "string") {
        events.push({ type: "reasoning", text: obj.content });
      } else if (obj.type === "message" && obj.role === "assistant") {
        if (typeof obj.content === "string") {
          events.push({ type: "content", text: obj.content });
        } else if (Array.isArray(obj.content)) {
          for (const block of obj.content) {
            if (block?.type === "thinking" || block?.type === "thought") {
              const text = block.text || block.thinking || block.thought;
              if (text) events.push({ type: "reasoning", text });
            } else if (typeof block === "string") {
              events.push({ type: "content", text: block });
            } else if (block?.type === "text" && typeof block.text === "string") {
              events.push({ type: "content", text: block.text });
            }
          }
        }
      }
      return events.length > 0 ? events : null;
    } catch {
      return null;
    }
  },

  enrichError(stderr: string, stdout: string): string {
    return (stderr || stdout).trim();
  },
};
