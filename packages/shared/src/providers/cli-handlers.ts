import type { CliHandler } from "./index.js";
import { claudeCodeCliHandler } from "./claude-code-cli/handler.js";
import { copilotCliHandler } from "./copilot-cli/handler.js";
import { geminiCliHandler } from "./gemini-cli/handler.js";
import { grokCliHandler } from "./grok-cli/handler.js";
import { kimiCodeCliHandler } from "./kimi-code-cli/handler.js";

const handlers = new Map<string, CliHandler>([
  ["claude-code-cli", claudeCodeCliHandler],
  ["copilot-cli", copilotCliHandler],
  ["gemini-cli", geminiCliHandler],
  ["grok-cli", grokCliHandler],
  ["kimi-code-cli", kimiCodeCliHandler],
]);

export async function getCliHandler(
  provider: string
): Promise<CliHandler | undefined> {
  return handlers.get(provider);
}
