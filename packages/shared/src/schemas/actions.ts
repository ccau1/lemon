import { z } from "zod";
import type { ActionMessage } from "../types.js";

export const actionOnFailureSchema = z.enum(["stop", "continue", "fail"]);
export type ActionOnFailure = z.infer<typeof actionOnFailureSchema>;

export const actionMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

export const llmActionSchema = z.object({
  type: z.literal("llm"),
  messages: z.array(actionMessageSchema),
});

export const shellActionSchema = z.object({
  type: z.literal("shell"),
  command: z.string(),
  timeoutMs: z.number().optional(),
  onFailure: actionOnFailureSchema.optional(),
});

export const notificationActionSchema = z.object({
  type: z.literal("notification"),
  provider: z.enum(["teams", "email", "webhook"]),
  target: z.string(),
  template: z.string(),
  retries: z.number().optional(),
  onFailure: actionOnFailureSchema.optional(),
});

export const gitActionSchema = z.object({
  type: z.literal("git"),
  op: z.enum(["commit-push", "create-pr"]),
  onFailure: actionOnFailureSchema.optional(),
});

export const ticketControlActionSchema = z.object({
  type: z.literal("ticket-control"),
  move: z.enum(["back", "step"]),
  step: z.string().optional(),
  prompt: z.string().optional(),
  onFailure: actionOnFailureSchema.optional(),
});

export const stepActionSchema = z.discriminatedUnion("type", [
  llmActionSchema,
  shellActionSchema,
  notificationActionSchema,
  gitActionSchema,
  ticketControlActionSchema,
]);

export type LlmAction = z.infer<typeof llmActionSchema>;
export type ShellAction = z.infer<typeof shellActionSchema>;
export type NotificationAction = z.infer<typeof notificationActionSchema>;
export type GitAction = z.infer<typeof gitActionSchema>;
export type TicketControlAction = z.infer<typeof ticketControlActionSchema>;
export type StepAction = z.infer<typeof stepActionSchema>;

// Trigger stage: legacy bare action-name array, or object form with stage timeout
export const triggerStageSchema = z.union([
  z.array(z.string()),
  z.object({
    actions: z.array(z.string()),
    timeoutMs: z.number().optional(),
  }),
]);

export type TriggerStage = z.infer<typeof triggerStageSchema>;

export interface ActionContext {
  workspaceId: string;
  ticketId: string;
  step?: string;
  repoDir?: string;
  branch?: string;
  prUrl?: string;
  [key: string]: unknown;
}

export interface ActionResult {
  success: boolean;
  output?: string;
  error?: string;
  prUrl?: string;
}

// Re-export for consumers importing message type from this module
export type { ActionMessage };
