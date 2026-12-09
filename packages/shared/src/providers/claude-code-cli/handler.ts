import type { CliHandler, CliHandlerConfig } from "../index.js";

export const claudeCodeCliHandler: CliHandler = {
  getCommand(config: CliHandlerConfig): [string, string[]] {
    // --dangerously-skip-permissions: auto-approve all file/shell operations
    // -p: non-interactive print mode (prompt passed as the following arg)
    return [config.modelId, ["--dangerously-skip-permissions", "-p"]];
  },

  getStreamCommand(config: CliHandlerConfig): [string, string[]] {
    // stream-json emits NDJSON: assistant messages (text/thinking blocks),
    // stream_event deltas, and a final result object. --verbose is required
    // for stream-json in print mode.
    return [config.modelId, ["--dangerously-skip-permissions", "-p", "--output-format", "stream-json", "--verbose"]];
  },

  parseStreamLine(line) {
    try {
      const obj = JSON.parse(line);
      if (!obj || typeof obj !== "object") return null;
      const events: Array<{ type: "content" | "reasoning"; text: string }> = [];

      if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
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
      // system/result lines are ignored (result duplicates assistant content)
      return events.length > 0 ? events : null;
    } catch {
      return null;
    }
  },
};
