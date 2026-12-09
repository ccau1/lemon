import { describe, it, expect } from "vitest";
import {
  stepActionSchema,
  triggerStageSchema,
  actionMessageSchema,
  settingsSchema,
} from "../schemas.js";

describe("stepActionSchema", () => {
  it("accepts llm action", () => {
    const result = stepActionSchema.safeParse({
      type: "llm",
      messages: [{ role: "system", content: "be terse" }],
    });
    expect(result.success).toBe(true);
  });

  it("accepts shell action with optional fields", () => {
    const result = stepActionSchema.safeParse({
      type: "shell",
      command: "pnpm test",
      timeoutMs: 60000,
      onFailure: "continue",
    });
    expect(result.success).toBe(true);
  });

  it("accepts notification action", () => {
    const result = stepActionSchema.safeParse({
      type: "notification",
      provider: "teams",
      target: "https://example.com/webhook",
      template: "{{ticket.title}} ready",
      retries: 3,
      onFailure: "fail",
    });
    expect(result.success).toBe(true);
  });

  it("accepts git action", () => {
    const result = stepActionSchema.safeParse({
      type: "git",
      op: "create-pr",
      onFailure: "stop",
    });
    expect(result.success).toBe(true);
  });

  it("accepts ticket-control action", () => {
    const result = stepActionSchema.safeParse({
      type: "ticket-control",
      move: "step",
      step: "plan",
      prompt: "security is lacking XXX compliance coverage",
    });
    expect(result.success).toBe(true);
  });

  it("rejects unknown action type", () => {
    const result = stepActionSchema.safeParse({
      type: "bogus",
      command: "rm -rf /",
    });
    expect(result.success).toBe(false);
  });

  it("rejects invalid onFailure value", () => {
    const result = stepActionSchema.safeParse({
      type: "shell",
      command: "true",
      onFailure: "explode",
    });
    expect(result.success).toBe(false);
  });
});

describe("triggerStageSchema", () => {
  it("accepts legacy bare array", () => {
    expect(triggerStageSchema.safeParse(["a", "b"]).success).toBe(true);
  });

  it("accepts stage object with timeoutMs", () => {
    expect(
      triggerStageSchema.safeParse({ actions: ["a"], timeoutMs: 5000 }).success
    ).toBe(true);
  });

  it("accepts stage object without timeoutMs", () => {
    expect(triggerStageSchema.safeParse({ actions: ["a"] }).success).toBe(true);
  });

  it("rejects invalid shape", () => {
    expect(triggerStageSchema.safeParse({ nope: true }).success).toBe(false);
  });
});

describe("schemas.ts re-export", () => {
  it("re-exports action schemas from schemas/actions.js", () => {
    expect(stepActionSchema).toBeDefined();
    expect(triggerStageSchema).toBeDefined();
    expect(actionMessageSchema).toBeDefined();
  });

  it("settings actions accept legacy message arrays and typed actions", () => {
    const legacy = settingsSchema.parse({
      autoApprove: {},
      actions: { greet: [{ role: "user", content: "hi" }] },
    });
    expect(legacy.actions.greet).toHaveLength(1);

    const typed = settingsSchema.parse({
      autoApprove: {},
      actions: { ship: [{ type: "git", op: "commit-push" }] },
    });
    expect(typed.actions.ship).toHaveLength(1);

    expect(
      settingsSchema.safeParse({
        autoApprove: {},
        actions: { bad: [{ type: "bogus" }] },
      }).success
    ).toBe(false);
  });

  it("settings triggers accept stage objects", () => {
    const parsed = settingsSchema.parse({
      autoApprove: {},
      triggers: {
        postRunImplement: { actions: ["create-pr"], timeoutMs: 30000 },
        postRunSpec: ["legacy-action"],
      },
    });
    expect(parsed.triggers.postRunImplement).toEqual({
      actions: ["create-pr"],
      timeoutMs: 30000,
    });
  });

  it("settings defaults include isolation and scalability keys", () => {
    const parsed = settingsSchema.parse({ autoApprove: {} });
    expect(parsed.clonePerTicket).toBe(false);
    expect(parsed.baseBranch).toBe("main");
    expect(parsed.remote).toBe("origin");
    expect(parsed.isolationMode).toBe("clone");
    expect(parsed.shallowClone).toBe(false);
    expect(parsed.maxConcurrentClones).toBe(2);
    expect(parsed.cloneRetentionDays).toBe(7);
    expect(parsed.autoCleanClone).toBe(false);
    expect(parsed.repoPath).toBeUndefined();
    expect(parsed.cloneDir).toBeUndefined();
    expect(parsed.cloneCacheDir).toBeUndefined();
  });
});
