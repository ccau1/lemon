import { z } from "zod";

export const workflowConcernSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["review", "test"]).default("review"),
  prompt: z.string().optional(),
  model: z.string().optional(),
  command: z.string().optional(), // kind=test: shell command, pass = exit code 0
});

export const workflowHitlSchema = z.object({
  onQuestion: z.enum(["pause", "coordinator", "never"]).default("pause"),
  steering: z.enum(["checkpoint", "immediate"]).default("checkpoint"),
});

export const workflowStepDefSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  type: z.enum(["artifact", "tasklist", "implement", "terminal"]).optional(),
  prompt: z.string().optional(),
  model: z.string().optional(),
  autoApprove: z.boolean().optional(),
  contextGlobs: z.array(z.string()).optional(),
  hitl: workflowHitlSchema.optional(),
  verify: z
    .object({
      concerns: z.array(workflowConcernSchema).min(1),
      maxIterations: z.number().int().min(1).max(10).default(3),
    })
    .optional(),
});

export const workflowDefSchema = z.object({
  name: z.string().optional(),
  steps: z.array(workflowStepDefSchema).min(1),
});

export const workflowRegistryFileSchema = z.object({
  defaultWorkflow: z.string().optional(),
  workflows: z.record(z.string(), workflowDefSchema).default({}),
});

export type WorkflowConcern = z.infer<typeof workflowConcernSchema>;
export type WorkflowHitl = z.infer<typeof workflowHitlSchema>;
export type WorkflowStepDef = z.infer<typeof workflowStepDefSchema>;
export type WorkflowDef = z.infer<typeof workflowDefSchema>;
export type WorkflowRegistryFile = z.infer<typeof workflowRegistryFileSchema>;

export type WorkflowStepType = "artifact" | "tasklist" | "implement" | "terminal";

export const BUILTIN_WORKFLOW_ID = "default";

export const builtinWorkflowDef: WorkflowDef = {
  name: "SDD Default",
  steps: [
    { id: "spec", type: "artifact" },
    { id: "plan", type: "artifact" },
    { id: "tasks", type: "tasklist" },
    { id: "implement", type: "implement" },
    { id: "done", type: "terminal" },
  ],
};

const builtinStepTypes: Record<string, WorkflowStepType> = {
  spec: "artifact",
  plan: "artifact",
  tasks: "tasklist",
  implement: "implement",
  done: "terminal",
};

export function resolveStepType(step: WorkflowStepDef): WorkflowStepType {
  return step.type ?? builtinStepTypes[step.id] ?? "artifact";
}

export function validateWorkflowDef(def: WorkflowDef): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const step of def.steps) {
    if (seen.has(step.id)) errors.push(`Duplicate step id "${step.id}"`);
    seen.add(step.id);
  }
  const terminals = def.steps.filter((s) => resolveStepType(s) === "terminal");
  if (terminals.length > 1) errors.push("Workflow has multiple terminal steps");
  return errors;
}
