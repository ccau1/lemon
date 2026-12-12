import type { ProviderDefinition } from "../index.js";
import { geminiProvider } from "../gemini/index.js";

export const geminiCliProvider = {
  id: "gemini-cli" as const,
  name: "Gemini CLI",
  category: "cli" as const,
  defaultCommand: "gemini",
  discoversModels: true,
  icon: geminiProvider.icon,
} satisfies ProviderDefinition;
