import type { CliHandler, CliHandlerConfig } from "../index.js";

export function resolveCopilotCmdAndArgs(modelId?: string): [string, string[]] {
  if (!modelId || modelId === "copilot") {
    return ["copilot", []];
  }
  const separator = modelId.lastIndexOf(":");
  if (separator > 1) {
    const model = modelId.slice(separator + 1);
    return [modelId.slice(0, separator), model ? ["--model", model] : []];
  }
  if (/[\\/]/.test(modelId)) return [modelId, []];
  return ["copilot", ["--model", modelId]];
}

export const copilotCliHandler: CliHandler = {
  getCommand(config: CliHandlerConfig): [string, string[]] {
    const [cmd, modelArgs] = resolveCopilotCmdAndArgs(config.modelId);
    return [cmd, ["--allow-all-tools", "-s", ...modelArgs, "-p"]];
  },

  getStreamCommand(config: CliHandlerConfig): [string, string[]] {
    const [cmd, modelArgs] = resolveCopilotCmdAndArgs(config.modelId);
    return [cmd, ["--allow-all-tools", "-s", "--output-format", "json", ...modelArgs, "-p"]];
  },

  parseStreamLine(line: string) {
    try {
      const obj = JSON.parse(line);
      if (!obj || typeof obj !== "object") return null;
      const events: Array<{ type: "content" | "reasoning"; text: string }> = [];

      if (obj.type === "assistant.message") {
        if (typeof obj.data?.reasoningText === "string" && obj.data.reasoningText) {
          events.push({ type: "reasoning", text: obj.data.reasoningText });
        }
        if (typeof obj.data?.content === "string" && obj.data.content) {
          events.push({ type: "content", text: obj.data.content });
        }
      } else if (obj.type === "thought" || obj.type === "thinking") {
        const text =
          typeof obj.content === "string"
            ? obj.content
            : typeof obj.text === "string"
              ? obj.text
              : "";
        if (text) events.push({ type: "reasoning", text });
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
