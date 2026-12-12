import type { CliHandler, CliHandlerConfig } from "../index.js";

export function resolveGrokCmdAndArgs(modelId?: string): [string, string[]] {
  if (!modelId || modelId === "grok") {
    return ["grok", []];
  }
  const separator = modelId.indexOf(":", /^[a-zA-Z]:[\\/]/.test(modelId) ? 2 : 0);
  if (separator > 1) {
    const model = modelId.slice(separator + 1);
    return [modelId.slice(0, separator), model ? ["-m", model] : []];
  }
  if (modelId.startsWith("grok-")) {
    return ["grok", ["-m", modelId]];
  }
  return [modelId, []];
}

export const grokCliHandler: CliHandler = {
  getCommand(config: CliHandlerConfig): [string, string[]] {
    const [cmd, modelArgs] = resolveGrokCmdAndArgs(config.modelId);
    return [cmd, ["--always-approve", "--no-auto-update", ...modelArgs, "-p"]];
  },

  getStreamCommand(config: CliHandlerConfig): [string, string[]] {
    const [cmd, modelArgs] = resolveGrokCmdAndArgs(config.modelId);
    return [cmd, ["--always-approve", "--no-auto-update", "--output-format", "streaming-json", ...modelArgs, "-p"]];
  },

  parseStreamLine(line: string) {
    try {
      const obj = JSON.parse(line);
      if (!obj || typeof obj !== "object") return null;
      const events: Array<{ type: "content" | "reasoning"; text: string }> = [];

      if (obj.type === "thought" || obj.type === "thinking") {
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
      } else if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
        for (const block of obj.message.content) {
          if (block?.type === "thinking" && typeof block.thinking === "string") {
            events.push({ type: "reasoning", text: block.thinking });
          } else if (block?.type === "text" && typeof block.text === "string") {
            events.push({ type: "content", text: block.text });
          }
        }
      } else if (obj.type === "stream_event" && obj.event?.delta) {
        const delta = obj.event.delta;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          events.push({ type: "content", text: delta.text });
        } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          events.push({ type: "reasoning", text: delta.thinking });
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
