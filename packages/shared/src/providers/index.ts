import { openaiProvider } from "./openai/index.js";
import { anthropicProvider } from "./anthropic/index.js";
import { openaiCompatibleProvider } from "./openai-compatible/index.js";
import { claudeCodeCliProvider } from "./claude-code-cli/index.js";
import { kimiCodeCliProvider } from "./kimi-code-cli/index.js";
import { geminiCliProvider } from "./gemini-cli/index.js";
import { grokCliProvider } from "./grok-cli/index.js";
import { copilotCliProvider } from "./copilot-cli/index.js";
import { ollamaProvider } from "./ollama/index.js";
import { qwenProvider } from "./qwen/index.js";
import { geminiProvider } from "./gemini/index.js";

export interface CliHandlerConfig {
  modelId: string;
}

export interface CliHandler {
  getCommand(config: CliHandlerConfig): [string, string[]];
  enrichError?(stderr: string, stdout: string): string | Promise<string>;
  /** Optional structured-output invocation (e.g. stream-json) for reasoning/thought extraction. */
  getStreamCommand?(config: CliHandlerConfig): [string, string[]];
  /** Parse one NDJSON stdout line into content/reasoning events. Return null to ignore the line. */
  parseStreamLine?(line: string): Array<{ type: "content" | "reasoning"; text: string }> | null;
}

export interface ProviderDefinition {
  id: string;
  name: string;
  category: "api" | "cli";
  icon: string;
  defaultCommand?: string;
  supportedModels?: readonly string[];
  discoversModels?: boolean;
}

export const providers = [
  openaiProvider,
  anthropicProvider,
  openaiCompatibleProvider,
  claudeCodeCliProvider,
  kimiCodeCliProvider,
  geminiCliProvider,
  grokCliProvider,
  copilotCliProvider,
  ollamaProvider,
  qwenProvider,
  geminiProvider,
] as const satisfies readonly ProviderDefinition[];

export {
  openaiProvider,
  anthropicProvider,
  openaiCompatibleProvider,
  claudeCodeCliProvider,
  kimiCodeCliProvider,
  geminiCliProvider,
  grokCliProvider,
  copilotCliProvider,
  ollamaProvider,
  qwenProvider,
  geminiProvider,
};

export type ProviderId = (typeof providers)[number]["id"];
export type ProviderCategory = (typeof providers)[number]["category"];

export const providerIds = providers.map((p) => p.id) as [
  typeof providers[number]["id"],
  typeof providers[number]["id"],
  ...typeof providers[number]["id"][],
];

export const cliProviderIds = providers
  .filter((p) => p.category === "cli")
  .map((p) => p.id) as string[];

export const apiProviderIds = providers
  .filter((p) => p.category === "api")
  .map((p) => p.id) as string[];

export function isCliProvider(provider: string): boolean {
  return cliProviderIds.includes(provider);
}
