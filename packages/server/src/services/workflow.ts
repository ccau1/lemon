import PQueue from "p-queue";
import { exec } from "node:child_process";
import { eq, and, or } from "drizzle-orm";
import type { DB } from "../db/index.js";
import { tickets, eventActionLinkages, stepRuns } from "../db/schema.js";
import type { LlmService } from "./llm.js";
import type { CoordinatorService } from "./coordinator.js";
import type { ConfigManager } from "../config/settings.js";
import type { WorkspaceRegistry } from "../config/workspace-registry.js";
import type { WorkflowStep, IntegrationEventName, WorkflowStepDef, WorkflowConcern, ModelConfig } from "@lemon/shared";
import { resolveStepType } from "@lemon/shared";
import { scanWorkspaceContext } from "./context-scanner.js";
import type { WorkflowRegistry } from "./workflow-registry.js";
import {
  hasStepArtifact,
  readStep,
  writeStep,
  readTasks,
  writeTasks,
  readImplement,
  isTicketArchived,
  deriveCurrentStep as deriveCurrentStepFromFiles,
  clearDownstreamArtifacts,
  markDownstreamOutdated,
  clearOutdatedStep,
  readOutdatedSteps,
  readTicketState,
  writeTicketState,
  readTicketConf,
  pushSteeringNote,
  drainSteeringNotes,
  appendActivity,
  type TaskItem,
} from "./file-sync.js";
import { getThreadMessages, appendThreadMessages, type ThreadMessage } from "./thread.js";
import type { EventDispatcher } from "./event-dispatcher.js";
import type { ActionTriggerService } from "./action-trigger.js";

class StopError extends Error {  constructor() {
    super("Implementation stopped by user");
    this.name = "StopError";
  }
}

function nextStepId(defs: WorkflowStepDef[], current: string): string {
  const idx = defs.findIndex((s) => s.id === current);
  if (idx === -1) return defs[defs.length - 1].id;
  return defs[Math.min(idx + 1, defs.length - 1)].id;
}

function terminalStepId(defs: WorkflowStepDef[]): string {
  return defs.find((s) => resolveStepType(s) === "terminal")?.id ?? "done";
}

function firstStepId(defs: WorkflowStepDef[]): string {
  return defs[0]?.id ?? "spec";
}

export type BroadcastFn = (event: string, payload: unknown) => void;

export function stripPreamble(content: string): string {
  const lines = content.split("\n");
  const startIdx = lines.findIndex((l) => {
    const trimmed = l.trim();
    // Skip "Thought for..." lines entirely
    if (/^Thought for/i.test(trimmed)) return false;
    // If line starts with a bullet, check if markdown follows it
    if (trimmed.startsWith("• ")) {
      const rest = trimmed.slice(2);
      return (
        /^#{1,6}\s/.test(rest) ||
        /^[-*]\s/.test(rest) ||
        /^\d+\./.test(rest) ||
        rest.startsWith("```")
      );
    }
    return (
      /^#{1,6}\s/.test(trimmed) ||
      /^[-*]\s/.test(trimmed) ||
      /^\d+\./.test(trimmed) ||
      trimmed.startsWith("```")
    );
  });
  if (startIdx >= 0 && startIdx < lines.length && lines[startIdx].trim().startsWith("• ")) {
    lines[startIdx] = lines[startIdx].trim().slice(2);
  }
  if (startIdx > 0) return lines.slice(startIdx).join("\n").trim();
  return content.trim();
}

export const defaultPrompts: Record<string, string> = {
  spec: "You are an expert product manager. Write a clear, concise product spec in markdown. Use the following sections with ATX headings: # Title, ## Overview, ## In Scope, ## Out of Scope, ## Technical Requirements, ## File Structure, ## Acceptance Criteria. Use bullet lists under each section. Wrap file trees in triple backticks. Use the provided workspace context (README, docs, config files) to keep the spec realistic for the existing codebase. Do not include preamble like 'Here is the final spec:'; output only the markdown. If anything is unclear and you need to ask a clarifying question before writing the spec, respond with ONLY lines of the form \"QUESTION: <question>\" (one question per line, ask as many as needed). Otherwise, write the complete spec.",
  plan: "You are a senior software architect. Given a spec, write a high-level implementation plan in markdown. Use the following sections with ATX headings: # Title, ## Overview, ## Key Files / Changes, ## Step-by-step Implementation, ## Testing Strategy, ## Risks and Considerations. Use bullet lists and numbered lists where appropriate. Wrap file trees or code snippets in triple backticks. Do not include preamble like 'Here is the plan:'; output only the markdown. If anything is unclear and you need to ask a clarifying question before writing the plan, respond with ONLY lines of the form \"QUESTION: <question>\" (one question per line, ask as many as needed). Otherwise, write the complete plan.",
  tasks: 'You are a project manager. Given a plan, break it into a list of implementation tasks. Each task has a concise title (one line, under 8 words) and a detailed description (indented lines below). The description must be significantly more detailed than the title — include specific file paths, exact values, expected behavior, and constraints. The description must be self-contained so the task can run independently without reading other tasks. Format:\n- [ ] Short task title\n  Detailed description with specifics...\n- [ ] Another short title\n  Its detailed description...\nDo not include preamble; output only the markdown checklist. If anything is unclear and you need to ask a clarifying question before writing the tasks, respond with ONLY lines of the form "QUESTION: <question>" (one question per line, ask as many as needed).',
  implement: "You are a senior engineer. Given the tasks, describe the implementation approach, key code changes, and file names in markdown. Do not include preamble like 'Here is the implementation:'; output only the markdown.",
  done: "",
};

const defaultConcernPrompts: Record<string, string> = {
  security:
    "Check for authentication/authorization gaps, injection risks, secret handling, data exposure, unsafe dependencies, and missing input validation.",
  scalability:
    "Check whether the design handles growth: database bottlenecks, N+1 patterns, unbounded queues or memory, caching strategy, and horizontal scaling limits.",
  "design-consistency":
    "Check that the design follows existing codebase conventions, naming, layering, and patterns, and stays consistent with the spec and prior artifacts.",
  enterprise:
    "Check for enterprise readiness: observability, auditability, configurability, migration/rollback strategy, compliance concerns, and operational runbooks.",
};

export function parseQuestion(content: string): string | undefined {
  const match = content.trim().match(/^QUESTION:\s*([\s\S]+)$/i);
  return match ? match[1].trim() : undefined;
}

export function parseQuestions(content: string): string[] {
  const matches = content.trim().match(/^QUESTION:\s*.+$/gim);
  if (!matches) return [];
  return matches.map((m) => m.replace(/^QUESTION:\s*/i, "").trim()).filter((q) => q.length > 0);
}

export function isValidContent(step: string, content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;
  // Detect CLI garbage / tool rejection traces
  if (trimmed.startsWith("Thought for") || trimmed.includes("Rejected by user")) return false;
  if (step === "tasks") {
    return /^\s*[-*]\s+\[[ xX]\]/m.test(trimmed);
  }
  if (step === "done") return true;
  // Artifact steps (spec, plan, implement, custom) must contain at least one markdown heading
  return /^#{1,6}\s/m.test(trimmed);
}

export function assertValidContent(step: string, content: string): void {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new Error("AI returned empty output. Please try again or regenerate this step.");
  }
  if (trimmed.startsWith("Thought for") || trimmed.includes("Rejected by user")) {
    throw new Error(
      "AI attempted to use workspace tools (e.g., reading files) but the tool calls were rejected. " +
        "This usually happens when a CLI-based model runs without auto-approval. " +
        "Please regenerate this step — the configuration has been updated to allow tools."
    );
  }
  if (step === "tasks") {
    if (!/^\s*[-*]\s+\[[ xX]\]/m.test(trimmed)) {
      throw new Error("AI returned tasks that are not a valid markdown task list. Please try again or regenerate this step.");
    }
    return;
  }
  if (step === "done") return;
  if (!/^#{1,6}\s/m.test(trimmed)) {
    throw new Error(
      `AI returned ${step} without markdown headings. Please try again or regenerate this step.`
    );
  }
}

export class WorkflowEngine {
  private queues = new Map<string, PQueue>();
  private running = new Map<string, Set<string>>();
  private abortControllers = new Map<string, AbortController>();
  private stoppedTickets = new Set<string>();
  private processingTaskIds = new Map<string, Set<string>>();

  constructor(
    private getDb: (workspaceId: string) => DB,
    private llm: LlmService,
    private config: ConfigManager,
    private broadcast: BroadcastFn,
    private workspaces: WorkspaceRegistry,
    private dispatcher?: EventDispatcher,
    private actionTriggerService?: ActionTriggerService,
    private workflowRegistry?: WorkflowRegistry,
    private coordinator?: CoordinatorService
  ) {}

  setWorkflowRegistry(registry: WorkflowRegistry) {
    this.workflowRegistry = registry;
  }

  setCoordinator(coordinator: CoordinatorService) {
    this.coordinator = coordinator;
  }

  private getStepDefs(workspaceId: string, ticket?: { workflowId?: string | null }): WorkflowStepDef[] {
    if (!this.workflowRegistry) {
      return [
        { id: "spec" },
        { id: "plan" },
        { id: "tasks" },
        { id: "implement" },
        { id: "done" },
      ];
    }
    return this.workflowRegistry.resolveWorkflow(workspaceId, ticket?.workflowId).def.steps;
  }

  private getStepDef(defs: WorkflowStepDef[], stepId: string): WorkflowStepDef {
    return defs.find((s) => s.id === stepId) ?? defs[0];
  }

  setActionTriggerService(service: ActionTriggerService) {
    this.actionTriggerService = service;
  }

  private async recordStepRun(
    workspaceId: string,
    ticketId: string,
    step: string,
    modelId: string,
    startedAtMs: number,
    durationMs: number,
    status: "done" | "error"
  ) {
    const db = this.getDb(workspaceId);
    await db.insert(stepRuns).values({
      id: crypto.randomUUID(),
      ticketId,
      step,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: new Date(startedAtMs + durationMs).toISOString(),
      durationMs,
      modelId,
      status,
      createdAt: new Date().toISOString(),
    });
  }

  private getQueue(workspaceId: string): PQueue {
    if (!this.queues.has(workspaceId)) {
      const settings = this.config.resolve(workspaceId);
      this.queues.set(
        workspaceId,
        new PQueue({ concurrency: settings.parallelConcurrency })
      );
    }
    return this.queues.get(workspaceId)!;
  }

  private getRunning(workspaceId: string): Set<string> {
    if (!this.running.has(workspaceId)) {
      this.running.set(workspaceId, new Set());
    }
    return this.running.get(workspaceId)!;
  }

  private getProcessingTaskIds(ticketId: string): Set<string> {
    if (!this.processingTaskIds.has(ticketId)) {
      this.processingTaskIds.set(ticketId, new Set());
    }
    return this.processingTaskIds.get(ticketId)!;
  }

  async queueTicket(workspaceId: string, ticketId: string) {
    const db = this.getDb(workspaceId);
    await db
      .update(tickets)
      .set({ state: "queued", status: "in_progress", updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    this.broadcast("ticket:queued", { workspaceId, ticketId });
    const ticketRow = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    const firstStep = firstStepId(this.getStepDefs(workspaceId, ticketRow ?? undefined));
    await this.dispatchStepEvent("ticketQueued", workspaceId, ticketId, firstStep);
    // Immediately start processing; PQueue handles concurrency
    this.runTicket(workspaceId, ticketId).catch(() => {});
  }

  async runTicket(workspaceId: string, ticketId: string) {
    const running = this.getRunning(workspaceId);
    if (running.has(ticketId)) return;

    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({
      where: eq(tickets.id, ticketId),
    });
    if (!ticket) throw new Error("Ticket not found");

    const ws = this.workspaces.get(workspaceId);
    if (ws && isTicketArchived(ws.path, ticketId)) return;

    running.add(ticketId);
    this.stoppedTickets.delete(ticketId);
    let controller = this.abortControllers.get(ticketId);
    if (!controller) {
      controller = new AbortController();
      this.abortControllers.set(ticketId, controller);
    }

    if (ticket.state === "awaiting_actions") {
      return this.resumeTicket(workspaceId, ticketId).finally(() => {
        running.delete(ticketId);
        this.abortControllers.delete(ticketId);
      });
    }

    const queue = this.getQueue(workspaceId);
    return queue
      .add(async () => {
        if (controller.signal.aborted) return;
        await db
          .update(tickets)
          .set({ state: "running", status: "in_progress", updatedAt: new Date().toISOString() })
          .where(eq(tickets.id, ticketId));
        this.broadcast("ticket:running", { workspaceId, ticketId });
        await this.dispatchStepEvent("ticketRunning", workspaceId, ticketId, (ticket.step as string) || "spec");
        await this.processStep(workspaceId, ticket as any);
      })
      .finally(() => {
        running.delete(ticketId);
        const inFlight = this.getProcessingTaskIds(ticketId);
        if (inFlight.size === 0) {
          this.abortControllers.delete(ticketId);
          this.processingTaskIds.delete(ticketId);
        }
      });
  }

  async runQueued(workspaceId: string, allWorkspaces = false) {
    const targetWorkspaces = allWorkspaces
      ? (() => {
          // We'd need a workspace registry injected here; for now just run current
          return [workspaceId];
        })()
      : [workspaceId];

    for (const wsId of targetWorkspaces) {
      const db = this.getDb(wsId);
      const ws = this.workspaces.get(wsId);
      const allRows = await db.select().from(tickets).where(eq(tickets.state, "queued"));
      const queued = ws
        ? allRows.filter((t) => !isTicketArchived(ws.path, t.id))
        : allRows;
      this.broadcast("ticket:batch_started", {
        workspaceId: wsId,
        count: queued.length,
      });
      await this.dispatchStepEvent("ticketBatchStarted", wsId, "", "spec", { count: queued.length });
      await Promise.allSettled(queued.map((t) => this.runTicket(wsId, t.id)));
    }
  }

  async recover(registry: WorkspaceRegistry): Promise<void> {
    for (const ws of registry.list()) {
      const db = this.getDb(ws.id);
      const rows = await db
        .select()
        .from(tickets)
        .where(or(eq(tickets.state, "queued"), eq(tickets.state, "running")));

      if (rows.length === 0) continue;

      for (const row of rows) {
        if (isTicketArchived(ws.path, row.id)) continue;

        // Reset any tasks stuck in "processing" back to "pending" (pipeline was interrupted)
        const taskItems = readTasks(ws.path, row.id);
        if (taskItems && taskItems.some((t) => t.status === "processing")) {
          const resetTasks = taskItems.map((t) =>
            t.status === "processing" ? { ...t, status: "pending" as const } : t
          );
          writeTasks(ws.path, row.id, resetTasks);
        }
        this.processingTaskIds.delete(row.id);

        // If it was running when the server crashed, reset to queued
        if (row.state === "running") {
          await db
            .update(tickets)
            .set({ state: "queued", status: "in_progress", updatedAt: new Date().toISOString() })
            .where(eq(tickets.id, row.id));
          this.broadcast("ticket:queued", { workspaceId: ws.id, ticketId: row.id });
        }

        // Re-start processing; runTicket handles deduplication and queueing
        this.runTicket(ws.id, row.id).catch(() => {});
      }
    }
  }

  private resolveCurrentStep(
    ticket: { id: string; step: string },
    workspacePath?: string
  ): string {
    const step = ticket.step;
    if (step === "done" && workspacePath) {
      const tasks = readTasks(workspacePath, ticket.id);
      if (tasks && tasks.some((t) => t.status === "pending" || t.status === "queued" || t.status === "processing")) {
        return "implement";
      }
    }
    return step;
  }

  private async pauseTicket(
    db: DB,
    ticketId: string,
    step: string,
    event: IntegrationEventName,
    resumeTarget: string
  ) {
    await db
      .update(tickets)
      .set({ state: "awaiting_actions", status: "pending", step, pendingEvent: event, resumeTarget, updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
  }

  private async setAwaitingReview(
    db: DB,
    ticketId: string,
    step: string,
    workspaceId: string
  ) {
    const current = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (current && current.state !== "awaiting_review") {
      await db
        .update(tickets)
        .set({ state: "awaiting_review", status: "pending", step, pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
    }
    this.broadcast("ticket:awaiting_review", { workspaceId, ticketId, step });
  }

  private async canAdvanceFromImplement(workspaceId: string, ticketId: string): Promise<boolean> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return true;
    const taskItems = readTasks(ws.path, ticketId) ?? [];
    return !taskItems.some((t) => t.status === "error");
  }

  private async advanceTicketStatus(
    db: DB,
    ticketId: string,
    newStep: string,
    isDone: boolean
  ) {
    await db
      .update(tickets)
      .set({ step: newStep, state: isDone ? "done" : "idle", status: isDone ? "done" : "pending", pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
  }

  private async setTicketError(
    db: DB,
    ticketId: string,
    step: string,
    error: any,
    workspaceId: string,
    workspacePath?: string
  ) {
    await db
      .update(tickets)
      .set({ state: "error", status: "error", step, pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    if (workspacePath) {
      writeTicketState(workspacePath, ticketId, { errorStep: step, errorMessage: error.message || String(error) });
    }
    this.broadcast("ticket:error", { workspaceId, ticketId, step, error: error.message || String(error) });
  }

  async cancelTicketRun(workspaceId: string, ticketId: string): Promise<void> {
    const controller = this.abortControllers.get(ticketId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(ticketId);
    }
    const running = this.getRunning(workspaceId);
    running.delete(ticketId);
    this.processingTaskIds.delete(ticketId);
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");
    const step = (ticket.step as WorkflowStep) || deriveCurrentStepFromFiles(this.workspaces.get(workspaceId)?.path || "", ticketId);
    await this.setTicketError(db, ticketId, step, new Error("Run cancelled by user"), workspaceId, this.workspaces.get(workspaceId)?.path);
  }

  private implementStepId(workspaceId: string, ticket?: { workflowId?: string | null }): string {
    const defs = this.getStepDefs(workspaceId, ticket);
    return defs.find((s) => resolveStepType(s) === "implement")?.id ?? "implement";
  }

  async stopImplementation(workspaceId: string, ticketId: string): Promise<void> {
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");
    const defs = this.getStepDefs(workspaceId, ticket);
    const implId = defs.find((s) => resolveStepType(s) === "implement")?.id ?? "implement";
    const terminalId = terminalStepId(defs);
    if (ticket.step !== implId && ticket.step !== terminalId) {
      throw new Error("Ticket is not in implement step");
    }
    const controller = this.abortControllers.get(ticketId);
    if (controller) {
      this.stoppedTickets.add(ticketId);
      controller.abort();
      this.abortControllers.delete(ticketId);
    }
    const running = this.getRunning(workspaceId);
    running.delete(ticketId);
    const ws = this.workspaces.get(workspaceId);

    if (ws) {
      const taskItems = readTasks(ws.path, ticketId) ?? [];
      const resetTasks = taskItems.map((t) =>
        t.status === "processing" || t.status === "error" || t.status === "queued"
          ? { ...t, status: "pending" as const, errorMessage: undefined, thoughts: undefined }
          : t
      );
      writeTasks(ws.path, ticketId, resetTasks);
    }
    this.processingTaskIds.delete(ticketId);

    await db
      .update(tickets)
      .set({ step: implId, state: "stopped", status: "pending", pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    if (ws) {
      writeTicketState(ws.path, ticketId, { errorStep: null, errorMessage: null });
    }
    this.broadcast("ticket:stopped", { workspaceId, ticketId });
  }

  async startImplementation(workspaceId: string, ticketId: string): Promise<void> {
    const ws = this.workspaces.get(workspaceId);
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (ws) {
      const taskItems = readTasks(ws.path, ticketId) ?? [];
      const needsReset = taskItems.some((t) => t.status === "error" || t.status === "processing" || t.status === "pending");
      if (needsReset) {
        const resetTasks = taskItems.map((t) =>
          t.status === "error" || t.status === "processing" || t.status === "pending"
            ? { ...t, status: "queued" as const, errorMessage: undefined, thoughts: undefined }
            : t
        );
        writeTasks(ws.path, ticketId, resetTasks);
      }
    }
    this.processingTaskIds.delete(ticketId);
    if (ticket && ticket.step === terminalStepId(this.getStepDefs(workspaceId, ticket))) {
      await db
        .update(tickets)
        .set({ step: this.implementStepId(workspaceId, ticket), state: "idle", status: "pending", updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
    }
    if (ws) writeTicketState(ws.path, ticketId, { errorStep: null, errorMessage: null });
    await this.runTicket(workspaceId, ticketId);
  }

  async retryTask(workspaceId: string, ticketId: string, taskId: string): Promise<void> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const taskItems = readTasks(ws.path, ticketId) ?? [];
    const idx = taskItems.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new Error("Task not found");

    taskItems[idx] = { ...taskItems[idx], status: "queued" as const, errorMessage: undefined };
    writeTasks(ws.path, ticketId, taskItems);

    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");

    if (ticket.state === "error" || ticket.step === terminalStepId(this.getStepDefs(workspaceId, ticket))) {
      await db
        .update(tickets)
        .set({ step: this.implementStepId(workspaceId, ticket), state: "idle", status: "pending", updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
    }
    writeTicketState(ws.path, ticketId, { errorStep: null, errorMessage: null });

    this.broadcast("task:updated", {
      workspaceId,
      ticketId,
      taskId,
      status: "queued",
    });

    await this.runTicket(workspaceId, ticketId);
  }

  async recoverTicket(workspaceId: string, ticketId: string): Promise<{ recovered: boolean; message: string }> {
    const running = this.getRunning(workspaceId);
    if (running.has(ticketId)) {
      return { recovered: false, message: "Ticket is actively running" };
    }

    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");

    if (ticket.state !== "running" && ticket.state !== "queued") {
      return { recovered: false, message: `Ticket state is ${ticket.state}, not stuck` };
    }

    const ws = this.workspaces.get(workspaceId);
    if (ws) {
      const taskItems = readTasks(ws.path, ticketId);
      if (taskItems && taskItems.some((t) => t.status === "processing")) {
        const resetTasks = taskItems.map((t) =>
          t.status === "processing" ? { ...t, status: "pending" as const } : t
        );
        writeTasks(ws.path, ticketId, resetTasks);
      }
    }
    this.processingTaskIds.delete(ticketId);

    await db
      .update(tickets)
      .set({ state: "queued", status: "in_progress", updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    this.broadcast("ticket:queued", { workspaceId, ticketId });

    this.runTicket(workspaceId, ticketId).catch(() => {});
    return { recovered: true, message: "Ticket recovered and re-queued" };
  }

  async validateStartEarly(
    workspaceId: string,
    ticketId: string,
    taskId: string
  ): Promise<{ allowed: boolean; reason?: string }> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const taskItems = readTasks(ws.path, ticketId) ?? [];
    const idx = taskItems.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new Error("Task not found");

    const earlyTask = taskItems[idx];
    const priorTasks = taskItems.slice(0, idx);

    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    const model = await this.resolveStepModel(workspaceId, ticket?.projectId ?? "", { id: "implement" }, ticketId);
    if (!model) return { allowed: true }; // no model configured, allow fallback

    const messages = this.buildStartEarlyValidationPrompt(earlyTask, priorTasks);
    const signal = this.abortControllers.get(ticketId)?.signal;

    try {
      const { content } = await this.llm.chat(model, messages, ws.path, signal);
      const jsonMatch = content.trim().match(/\{[\s\S]*\}/);
      if (!jsonMatch) return { allowed: true }; // unparseable, default allow
      const result = JSON.parse(jsonMatch[0]);
      if (typeof result.allowed === "boolean") {
        return { allowed: result.allowed, reason: result.reason };
      }
      return { allowed: true };
    } catch {
      return { allowed: true }; // validation failed, default allow
    }
  }

  private buildStartEarlyValidationPrompt(
    earlyTask: TaskItem,
    priorTasks: TaskItem[]
  ): Array<{ role: "system" | "user"; content: string }> {
    const tableRows = priorTasks
      .map((t, i) => {
        const desc = t.description.replace(/\n/g, " ").slice(0, 120);
        const ellipsis = t.description.length > 120 ? "..." : "";
        return `| ${i + 1} | ${t.title} | ${desc}${ellipsis} | ${t.status ?? "pending"} |`;
      })
      .join("\n");

    return [
      {
        role: "system",
        content:
          'You are a task dependency analyzer. Given a task that a user wants to start early (run in parallel with incomplete prior tasks) and a list of prior tasks with their statuses, determine if the early task can safely run in parallel. Consider file dependencies, data dependencies, and logical ordering. Respond with ONLY a JSON object: {"allowed":true} or {"allowed":false,"reason":"short reason"}. Be conservative — reject if there is any dependency risk.',
      },
      {
        role: "user",
        content: `Task to start early:\nTitle: ${earlyTask.title}\nDescription: ${earlyTask.description}\n\nPrior tasks:\n| # | Title | Description | Status |\n|---|-------|-------------|--------|\n${tableRows}\n\nCan the task "${earlyTask.title}" safely run in parallel with any incomplete prior tasks?`,
      },
    ];
  }

  async startTaskEarly(workspaceId: string, ticketId: string, taskId: string): Promise<void> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const taskItems = readTasks(ws.path, ticketId) ?? [];
    const idx = taskItems.findIndex((t) => t.id === taskId);
    if (idx === -1) throw new Error("Task not found");
    if (taskItems[idx].status !== "queued") {
      throw new Error("Task is not queued");
    }

    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");

    if (ticket.state === "error") {
      await db
        .update(tickets)
        .set({ step: this.implementStepId(workspaceId, ticket), state: "idle", status: "pending", updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
      writeTicketState(ws.path, ticketId, { errorStep: null, errorMessage: null });
    }

    // Ensure an abort controller exists so stopImplementation can cancel this task
    if (!this.abortControllers.has(ticketId)) {
      this.abortControllers.set(ticketId, new AbortController());
    }

    if (ticket.state !== "running" && ticket.state !== "queued") {
      await db
        .update(tickets)
        .set({ state: "running", status: "in_progress", updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
      this.broadcast("ticket:running", { workspaceId, ticketId });
    }

    // Start the specific task directly without cancelling prior tasks
    this.stoppedTickets.delete(ticketId);
    const runEarly = async () => {
      try {
        await this.processSingleTask(workspaceId, ticket as any, taskId, false);
      } catch {
        // processSingleTask handles its own error reporting
      } finally {
        const items = readTasks(ws.path, ticketId) ?? [];
        const inFlight = this.getProcessingTaskIds(ticketId);
        const hasActive = items.some((t) => inFlight.has(t.id) && t.status === "processing");
        if (!hasActive) {
          this.processTasks(workspaceId, ticket as any).catch(() => {});
        }
      }
    };
    runEarly();
  }

  private getStepHandler(stepDef: WorkflowStepDef): {
    hasArtifact: (wsPath: string, ticketId: string) => boolean;
    generate: (workspaceId: string, ticket: any) => Promise<boolean>;
  } {
    const type = resolveStepType(stepDef);
    switch (type) {
      case "artifact":
        return {
          hasArtifact: (p, id) => hasStepArtifact(p, id, stepDef.id),
          generate: (wsId, t) => this.generateArtifactStep(wsId, t, stepDef),
        };
      case "tasklist":
        return {
          hasArtifact: (p, id) => hasStepArtifact(p, id, stepDef.id),
          generate: (wsId, t) => this.generateTasksFromMarkdown(wsId, t, stepDef),
        };
      case "implement":
        return {
          hasArtifact: () => false,
          generate: (wsId, t) => this.processTasks(wsId, t),
        };
      case "terminal":
        return {
          hasArtifact: () => true,
          generate: () => Promise.resolve(true),
        };
    }
  }

  private async processStep(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; status: string; workflowId?: string | null }
  ) {
    const db = this.getDb(workspaceId);
    const freshTicket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticket.id) });
    if (!freshTicket) return;

    const ws = this.workspaces.get(workspaceId);
    const defs = this.getStepDefs(workspaceId, freshTicket);
    const currentStep = this.resolveCurrentStep(freshTicket as any, ws?.path);
    const stepDef = this.getStepDef(defs, currentStep);
    const terminalId = terminalStepId(defs);

    // terminal step: events only, no generation
    if (resolveStepType(stepDef) === "terminal") {
      const pre = await this.dispatchStepEvent(`preRun${this.capitalize(currentStep)}` as IntegrationEventName, workspaceId, ticket.id, currentStep);
      if (pre) return this.pauseTicket(db, ticket.id, currentStep, `preRun${this.capitalize(currentStep)}` as IntegrationEventName, "processStep");
      const post = await this.dispatchStepEvent(`postRun${this.capitalize(currentStep)}` as IntegrationEventName, workspaceId, ticket.id, currentStep, { newStep: currentStep });
      if (post) return this.pauseTicket(db, ticket.id, currentStep, `postRun${this.capitalize(currentStep)}` as IntegrationEventName, "processStep");
      return;
    }

    try {
      const state = ws ? readTicketState(ws.path, ticket.id) : {};
      const forceStep = state.forceStep;
      if (ws) writeTicketState(ws.path, ticket.id, { errorStep: null, errorMessage: null, forceStep: null });

      // Checkpoint steering: drain pending user notes into this step's thread
      this.drainSteeringIntoThread(workspaceId, ticket.id, currentStep);

      const settings = this.config.resolve(workspaceId);
      let autoApprove = stepDef.autoApprove ?? (settings.autoApprove as Record<string, boolean>)[currentStep] ?? false;
      const ticketConf = ws ? readTicketConf(ws.path, ticket.id) : {};
      if (ticketConf.autoApprove && currentStep in ticketConf.autoApprove) {
        autoApprove = ticketConf.autoApprove[currentStep]!;
      }

      const handler = this.getStepHandler(stepDef);
      const outdatedSteps = ws ? readOutdatedSteps(ws.path, ticket.id) : [];
      const isOutdated = outdatedSteps.includes(currentStep);
      const shouldSkip = ws ? (forceStep !== currentStep && handler.hasArtifact(ws.path, ticket.id) && !isOutdated) : false;
      let generated = true;

      const preRunEvent = `preRun${this.capitalize(currentStep)}` as IntegrationEventName;
      if (await this.dispatchStepEvent(preRunEvent, workspaceId, ticket.id, currentStep)) {
        return this.pauseTicket(db, ticket.id, currentStep, preRunEvent, "processStep");
      }

      if (!shouldSkip) {
        generated = await handler.generate(workspaceId, ticket);
      }

      // Guard: if ticket was stopped during generation, do not advance or pause
      if (this.stoppedTickets.has(ticket.id)) {
        return;
      }

      if (generated && !shouldSkip) {
        if (ws) clearOutdatedStep(ws.path, ticket.id, currentStep);
      }
      if (generated) {
        const postRunEvent = `postRun${this.capitalize(currentStep)}` as IntegrationEventName;
        if (await this.dispatchStepEvent(postRunEvent, workspaceId, ticket.id, currentStep)) {
          return this.pauseTicket(db, ticket.id, currentStep, postRunEvent, "processStep");
        }
      }

      if (!generated) {
        // Question pause (awaiting_input) or action pause already set state — do not override
        const cur = await db.query.tickets.findFirst({ where: eq(tickets.id, ticket.id) });
        if (cur?.state === "awaiting_input" || cur?.state === "awaiting_actions") return;
        return this.setAwaitingReview(db, ticket.id, currentStep, workspaceId);
      }

      // implement handler may have already advanced ticket to terminal step
      const afterGen = await db.query.tickets.findFirst({ where: eq(tickets.id, ticket.id) });
      if (afterGen?.step === terminalId) return;

      if (!autoApprove) {
        await this.setAwaitingReview(db, ticket.id, currentStep, workspaceId);
        await this.dispatchStepEvent("ticketAwaitingReview", workspaceId, ticket.id, currentStep);
        return;
      }

      const preApproveEvent = `preApprove${this.capitalize(currentStep)}` as IntegrationEventName;
      if (await this.dispatchStepEvent(preApproveEvent, workspaceId, ticket.id, currentStep)) {
        return this.pauseTicket(db, ticket.id, currentStep, preApproveEvent, "processStep");
      }

      const newStep = nextStepId(defs, currentStep);
      if (resolveStepType(stepDef) === "implement" && !(await this.canAdvanceFromImplement(workspaceId, ticket.id))) {
        return this.setAwaitingReview(db, ticket.id, currentStep, workspaceId);
      }
      const reachedTerminal = newStep === terminalId;
      await this.advanceTicketStatus(db, ticket.id, newStep, reachedTerminal);
      this.broadcast("ticket:advanced", { workspaceId, ticketId: ticket.id, newStep });

      const postApproveEvent = `postApprove${this.capitalize(currentStep)}` as IntegrationEventName;
      if (await this.dispatchStepEvent(postApproveEvent, workspaceId, ticket.id, currentStep, { newStep })) {
        return this.pauseTicket(db, ticket.id, newStep, postApproveEvent, "processStep");
      }

      await this.dispatchStepEvent("ticketAdvanced", workspaceId, ticket.id, currentStep, { newStep });

      if (!reachedTerminal) {
        const updated = await db.query.tickets.findFirst({ where: eq(tickets.id, ticket.id) });
        if (updated) {
          if (updated.state !== "running" && updated.state !== "queued") {
            await db
              .update(tickets)
              .set({ state: "running", status: "in_progress", pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
              .where(eq(tickets.id, ticket.id));
            this.broadcast("ticket:running", { workspaceId, ticketId: ticket.id });
            (updated as any).state = "running";
            (updated as any).status = "in_progress";
          }
          try { await this.processStep(workspaceId, updated as any); } catch {}
        }
      }
    } catch (e: any) {
      if (e.name === "StopError") {
        return;
      }
      await this.setTicketError(db, ticket.id, currentStep, e, workspaceId, ws?.path);
      throw e;
    }
  }

  private async resolveStepModel(
    workspaceId: string,
    projectId: string,
    stepDef: WorkflowStepDef,
    ticketId?: string
  ) {
    if (ticketId) {
      const ws = this.workspaces.get(workspaceId);
      if (ws) {
        const conf = readTicketConf(ws.path, ticketId);
        const ticketModelId =
          conf.models?.[stepDef.id] ||
          (stepDef.id === "implement" ? conf.models?.["tasks"] : undefined) ||
          (stepDef.id === "tasks" ? conf.models?.["implement"] : undefined);
        if (ticketModelId) {
          const m = this.llm.getModelById(ticketModelId);
          if (m) return m;
        }
      }
    }
    if (stepDef.model) {
      const pinned = this.llm.getModelById(stepDef.model);
      if (pinned) return pinned;
    }
    return this.llm.resolveModel(workspaceId, projectId, stepDef.id);
  }

  private async generateArtifactStep(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef
  ): Promise<boolean> {
    const { success } = await this.generateMarkdownArtifact(workspaceId, ticket, stepDef, (p, id, c) =>
      writeStep(p, id, stepDef.id, c)
    );
    if (!success) return false;
    await this.runVerifyLoop(workspaceId, ticket, stepDef);
    return true;
  }

  private async handleQuestions(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef,
    questions: string[],
    messages: Array<{ role: "system" | "user"; content: string }>,
    model: ModelConfig,
    signal: AbortSignal | undefined,
    mode: "pause" | "coordinator" | "never",
    canRetry: boolean
  ): Promise<"answered" | "paused" | "exhausted"> {
    const ws = this.workspaces.get(workspaceId);
    const step = stepDef.id;
    if (ws) {
      await appendThreadMessages(ws.path, ticket.id, [
        ...messages.map((m) => ({ ...m, modelId: model.id, step })),
        ...questions.map((q) => ({ role: "assistant" as const, content: `QUESTION: ${q}`, modelId: model.id, step })),
      ]);
      this.logActivity(workspaceId, ticket.id, step, questions.length === 1 ? `Asked: ${questions[0]}` : `Asked ${questions.length} questions`);
    }

    // never = full automation: answer with "proceed" guidance, never block on a human
    if (mode === "never") {
      if (!canRetry) {
        this.logActivity(workspaceId, ticket.id, step, "Question retry budget exhausted — leaving for review", "action", "error");
        return "exhausted";
      }
      if (ws) {
        await appendThreadMessages(ws.path, ticket.id, questions.map((q) => ({
          role: "user" as const,
          content: "ANSWER (auto): Proceed with reasonable assumptions; do not ask again.",
          modelId: model.id,
          step,
        })));
      }
      this.logActivity(workspaceId, ticket.id, step, "Auto-answered (ask-human disabled): proceeding with assumptions");
      return "answered";
    }

    const unanswered: string[] = [];
    if (mode === "coordinator" && canRetry && this.coordinator && ws) {
      const context = await this.buildContext(workspaceId, ticket, stepDef);
      for (const q of questions) {
        const answer = await this.coordinator.tryAnswerQuestion(
          model,
          { ticketTitle: ticket.title, ticketDescription: ticket.description, step, question: q, context },
          ws.path,
          signal
        );
        if (answer) {
          await appendThreadMessages(ws.path, ticket.id, [
            { role: "user", content: `ANSWER (coordinator): ${answer}`, modelId: model.id, step },
          ]);
          this.logActivity(workspaceId, ticket.id, step, `Coordinator answered: ${answer}`, "action", "done");
          this.broadcast("ticket:question_answered", { workspaceId, ticketId: ticket.id, step, question: q, answer, by: "coordinator" });
        } else {
          unanswered.push(q);
        }
      }
      if (unanswered.length === 0) return "answered";
      this.logActivity(workspaceId, ticket.id, step, `${unanswered.length} question${unanswered.length === 1 ? "" : "s"} need a human`);
    } else {
      unanswered.push(...questions);
    }

    const askedAt = new Date().toISOString();
    if (ws) {
      writeTicketState(ws.path, ticket.id, {
        pendingQuestion: null,
        pendingQuestions: unanswered.map((q) => ({ from: step, question: q, askedAt })),
      });
    }
    const db = this.getDb(workspaceId);
    await db
      .update(tickets)
      .set({ state: "awaiting_input", status: "pending", updatedAt: askedAt })
      .where(eq(tickets.id, ticket.id));
    this.broadcast("ticket:question", { workspaceId, ticketId: ticket.id, step, count: unanswered.length });
    // Fire-and-forget: let actions (notifications, webhooks) react without
    // interfering with the awaiting_input pause
    this.dispatchNotify("ticketQuestion", workspaceId, ticket.id, step, { count: unanswered.length });
    return "paused";
  }

  private async dispatchNotify(
    event: IntegrationEventName,
    workspaceId: string,
    ticketId: string,
    step: string,
    extra?: Record<string, unknown>
  ): Promise<void> {
    try {
      if (this.dispatcher) {
        await this.dispatcher.dispatch(event, { workspaceId, ticketId, step, ...extra });
      }
      if (this.actionTriggerService) {
        await this.actionTriggerService.onEvent(event, { workspaceId, ticketId, step });
      }
    } catch {
      // notification path must never break the pipeline
    }
  }

  private logActivity(
    workspaceId: string,
    ticketId: string,
    step: string,
    text: string,
    kind: "action" | "thought" = "action",
    status?: string
  ) {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;
    try {
      appendActivity(ws.path, ticketId, { kind, step, text, status });
      this.broadcast("ticket:activity", { workspaceId, ticketId, step, kind, text, status });
    } catch {
      // activity logging must never break the pipeline
    }
  }

  private drainSteeringIntoThread(workspaceId: string, ticketId: string, step: string): string[] {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return [];
    const notes = drainSteeringNotes(ws.path, ticketId);
    if (notes.length > 0) {
      appendThreadMessages(
        ws.path,
        ticketId,
        notes.map((content) => ({ role: "user" as const, content: `STEERING: ${content}`, step }))
      ).catch(() => {});
      this.logActivity(workspaceId, ticketId, step, `Applied ${notes.length} steering note${notes.length > 1 ? "s" : ""}`, "action", "done");
      this.broadcast("ticket:steering_applied", { workspaceId, ticketId, step, count: notes.length });
    }
    return notes;
  }

  private readPendingQuestions(wsPath: string, ticketId: string): Array<{ from: string; question: string; askedAt: string }> {
    const state = readTicketState(wsPath, ticketId);
    if (state.pendingQuestions?.length) return state.pendingQuestions;
    if (state.pendingQuestion) return [state.pendingQuestion];
    return [];
  }

  async answerTicketQuestions(
    workspaceId: string,
    ticketId: string,
    answers: Array<{ question: string; answer: string }>
  ): Promise<void> {
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const pending = this.readPendingQuestions(ws.path, ticketId);
    if (pending.length === 0) throw new Error("No pending questions for this ticket");
    const step = pending[0].from;

    await appendThreadMessages(ws.path, ticketId, answers.map((a) => ({
      role: "user" as const,
      content: `ANSWER: ${a.answer || "No strong preference — use your judgment."}`,
      step,
    })));
    writeTicketState(ws.path, ticketId, { pendingQuestion: null, pendingQuestions: null, errorStep: null, errorMessage: null });
    await db
      .update(tickets)
      .set({ state: "idle", status: "pending", updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    this.logActivity(workspaceId, ticketId, step, `Human answered ${answers.length} question${answers.length === 1 ? "" : "s"}`);
    this.broadcast("ticket:question_answered", { workspaceId, ticketId, step, count: answers.length, by: "human" });
    this.runTicket(workspaceId, ticketId).catch(() => {});
  }

  async answerTicketQuestion(workspaceId: string, ticketId: string, answer: string): Promise<void> {
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const pending = this.readPendingQuestions(ws.path, ticketId);
    if (pending.length === 0) throw new Error("No pending question for this ticket");
    const [head, ...rest] = pending;

    await appendThreadMessages(ws.path, ticketId, [
      { role: "user", content: `ANSWER: ${answer}`, step: head.from },
    ]);
    this.logActivity(workspaceId, ticketId, head.from, `Human answered: ${answer}`);
    this.broadcast("ticket:question_answered", { workspaceId, ticketId, step: head.from, question: head.question, answer, by: "human" });

    if (rest.length > 0) {
      // More questions remain in the queue — stay paused
      writeTicketState(ws.path, ticketId, { pendingQuestion: null, pendingQuestions: rest });
      this.broadcast("ticket:question", { workspaceId, ticketId, step: head.from, count: rest.length });
      return;
    }

    writeTicketState(ws.path, ticketId, { pendingQuestion: null, pendingQuestions: null, errorStep: null, errorMessage: null });
    await db
      .update(tickets)
      .set({ state: "idle", status: "pending", updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    this.runTicket(workspaceId, ticketId).catch(() => {});
  }

  async steerTicket(workspaceId: string, ticketId: string, message: string): Promise<{ immediate: boolean }> {
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    pushSteeringNote(ws.path, ticketId, message);
    this.logActivity(workspaceId, ticketId, ticket.step, `Steering queued: ${message}`);
    this.broadcast("ticket:steering", { workspaceId, ticketId, message });

    // Immediate mode: abort the in-flight LLM call so the current unit
    // restarts with the steering note in context.
    const defs = this.getStepDefs(workspaceId, ticket);
    const stepDef = this.getStepDef(defs, ticket.step);
    const immediate = stepDef.hitl?.steering === "immediate";
    if (immediate && this.getRunning(workspaceId).has(ticketId)) {
      const controller = this.abortControllers.get(ticketId);
      if (controller) {
        controller.abort();
        this.abortControllers.delete(ticketId);
        // Abort surfaces as StopError; the run loop re-queues and the note
        // is drained at the next checkpoint.
        this.runTicket(workspaceId, ticketId).catch(() => {});
      }
    }
    return { immediate };
  }

  private async runTestConcern(
    workspaceId: string,
    ticket: { id: string },
    stepDef: WorkflowStepDef,
    concern: WorkflowConcern,
    signal?: AbortSignal
  ): Promise<{ concernId: string; pass: boolean; issues: Array<{ section?: string; problem: string; fix?: string }> }> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return { concernId: concern.id, pass: true, issues: [] };
    if (!concern.command) {
      return { concernId: concern.id, pass: false, issues: [{ problem: `Test concern "${concern.id}" has no command configured` }] };
    }
    const threadStep = `${stepDef.id}:verify:${concern.id}`;
    const callStartedAt = Date.now();

    const result = await new Promise<{ code: number; output: string }>((resolve) => {
      const child = exec(concern.command!, {
        cwd: ws.path,
        timeout: 600_000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, CI: "1" },
      }, (error, stdout, stderr) => {
        const code = error && typeof error.code === "number" ? error.code : 0;
        resolve({ code, output: (stdout + "\n" + stderr).trim() });
      });
      if (signal) {
        const onAbort = () => {
          child.kill("SIGTERM");
          resolve({ code: 130, output: "Aborted by user" });
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });

    const durationMs = Date.now() - callStartedAt;
    await this.recordStepRun(workspaceId, ticket.id, threadStep, "shell", callStartedAt, durationMs, result.code === 0 ? "done" : "error");
    this.logActivity(
      workspaceId,
      ticket.id,
      threadStep,
      result.code === 0
        ? `Ran \`${concern.command}\` → passed (${(durationMs / 1000).toFixed(1)}s)`
        : `Ran \`${concern.command}\` → exited ${result.code}`,
      "action",
      result.code === 0 ? "done" : "error"
    );

    if (result.code === 0) return { concernId: concern.id, pass: true, issues: [] };
    const tail = result.output.split("\n").slice(-40).join("\n");
    return {
      concernId: concern.id,
      pass: false,
      issues: [{ problem: `Command \`${concern.command}\` exited with code ${result.code}.\nOutput tail:\n\`\`\`\n${tail}\n\`\`\`` }],
    };
  }

  private async runVerifyLoop(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef
  ): Promise<void> {
    const verify = stepDef.verify;
    if (!verify || verify.concerns.length === 0) return;
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return;

    const model = await this.resolveStepModel(workspaceId, ticket.projectId, stepDef, ticket.id);
    if (!model) return;
    const signal = this.abortControllers.get(ticket.id)?.signal;
    const passed = new Set<string>();

    for (let iteration = 0; iteration < verify.maxIterations; iteration++) {
      if (signal?.aborted) throw new StopError();
      const steeringNotes = this.drainSteeringIntoThread(workspaceId, ticket.id, `${stepDef.id}:consolidate`);
      const content = readStep(ws.path, ticket.id, stepDef.id);

      const pending = verify.concerns.filter((c) => !passed.has(c.id));
      if (pending.length === 0) return;
      // Test concerns run commands against the repo and need no artifact;
      // review concerns do.
      const needsContent = pending.some((c) => c.kind !== "test");
      if (!content && needsContent) return;

      this.broadcast("ticket:verify", {
        workspaceId,
        ticketId: ticket.id,
        step: stepDef.id,
        iteration: iteration + 1,
        concerns: pending.map((c) => c.id),
      });

      // Fan-out: reviewers and test runners are read-only and run in parallel
      const verdicts = await Promise.all(
        pending.map((concern) =>
          concern.kind === "test"
            ? this.runTestConcern(workspaceId, ticket, stepDef, concern, signal)
            : this.reviewConcern(workspaceId, ticket, stepDef, concern, content ?? "", model, signal)
        )
      );
      for (const v of verdicts) {
        if (v.pass) passed.add(v.concernId);
      }
      const failed = verdicts.filter((v) => !v.pass);
      if (failed.length === 0) {
        this.broadcast("ticket:verify_passed", { workspaceId, ticketId: ticket.id, step: stepDef.id });
        return;
      }

      if (iteration === verify.maxIterations - 1) {
        // Convergence guard: proceed with best draft rather than loop forever
        this.broadcast("ticket:verify_incomplete", {
          workspaceId,
          ticketId: ticket.id,
          step: stepDef.id,
          failedConcerns: failed.map((f) => f.concernId),
        });
        this.dispatchNotify("ticketVerifyIncomplete", workspaceId, ticket.id, stepDef.id, {
          failedConcerns: failed.map((f) => f.concernId),
        });
        return;
      }

      // Single writer: one consolidator call applies all issues
      const revised = await this.consolidateArtifact(workspaceId, ticket, stepDef, content, failed, model, signal, steeringNotes);
      if (revised && revised.trim() !== (content ?? "").trim()) {
        writeStep(ws.path, ticket.id, stepDef.id, revised);
      } else if (!revised) {
        // Consolidation failed to produce valid content; stop looping
        this.broadcast("ticket:verify_incomplete", {
          workspaceId,
          ticketId: ticket.id,
          step: stepDef.id,
          failedConcerns: failed.map((f) => f.concernId),
        });
        return;
      }
    }
  }

  private async reviewConcern(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef,
    concern: { id: string; prompt?: string; model?: string },
    artifactContent: string,
    stepModel: ModelConfig,
    signal?: AbortSignal
  ): Promise<{ concernId: string; pass: boolean; issues: Array<{ section?: string; problem: string; fix?: string }> }> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return { concernId: concern.id, pass: true, issues: [] };

    const model = (concern.model ? this.llm.getModelById(concern.model) : undefined) ?? stepModel;
    const threadStep = `${stepDef.id}:verify:${concern.id}`;
    const concernGuide = concern.prompt?.trim() || defaultConcernPrompts[concern.id] ||
      `Review the document for ${concern.id} concerns.`;
    const messages: Array<{ role: "system" | "user"; content: string }> = [
      {
        role: "system",
        content:
          `You are a ${concern.id} reviewer for the "${stepDef.id}" step of a software ticket. ${concernGuide}\n` +
          `You do NOT edit the document. Respond with ONLY a JSON object:\n` +
          `{"pass": true}` +
          ` or {"pass": false, "issues": [{"section": "<markdown heading>", "problem": "<what is wrong>", "fix": "<concrete suggested fix>"}]}.\n` +
          `Be strict but constructive: fail only on real, material gaps.`,
      },
      {
        role: "user",
        content: `Ticket: ${ticket.title}\n\nDocument under review:\n\n${artifactContent}`,
      },
    ];

    const callStartedAt = Date.now();
    let content: string;
    try {
      const result = await this.llm.chat(model, messages, ws.path, signal);
      content = result.content;
      await this.recordStepRun(workspaceId, ticket.id, threadStep, model.id, callStartedAt, result.durationMs, "done");
    } catch (e) {
      await this.recordStepRun(workspaceId, ticket.id, threadStep, model.id, callStartedAt, Date.now() - callStartedAt, "error");
      throw e;
    }

    await appendThreadMessages(ws.path, ticket.id, [
      ...messages.map((m) => ({ ...m, modelId: model.id, step: threadStep })),
      { role: "assistant", content, modelId: model.id, step: threadStep },
    ]);

    const jsonMatch = content.trim().match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { concernId: concern.id, pass: true, issues: [] };
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed.pass === "boolean") {
        const issues = Array.isArray(parsed.issues) ? parsed.issues : [];
        this.logActivity(
          workspaceId,
          ticket.id,
          threadStep,
          parsed.pass ? `${concern.id} review: pass` : `${concern.id} review: ${issues.length} issue${issues.length === 1 ? "" : "s"} found`,
          "action",
          parsed.pass ? "done" : "error"
        );
        return { concernId: concern.id, pass: parsed.pass, issues };
      }
    } catch {
      // unparseable verdict — treat as pass to avoid blocking on reviewer noise
    }
    return { concernId: concern.id, pass: true, issues: [] };
  }

  private async consolidateArtifact(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef,
    content: string | null,
    failed: Array<{ concernId: string; issues: Array<{ section?: string; problem: string; fix?: string }> }>,
    model: ModelConfig,
    signal?: AbortSignal,
    steeringNotes?: string[]
  ): Promise<string | null> {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return null;

    const issueList = failed
      .map((f) => `### ${f.concernId}\n${f.issues.map((i) => `- [${i.section ?? "general"}] ${i.problem}${i.fix ? ` — fix: ${i.fix}` : ""}`).join("\n")}`)
      .join("\n\n");

    const steeringSection = steeringNotes?.length
      ? `\n\nThe user steered this work while it was running — incorporate these notes:\n${steeringNotes.map((n) => `- ${n}`).join("\n")}`
      : "";

    const threadStep = `${stepDef.id}:consolidate`;
    const messages: Array<{ role: "system" | "user"; content: string }> = [
      {
        role: "system",
        content:
          `You are the consolidator for the "${stepDef.id}" document. Reviewers found issues listed below. ` +
          (content
            ? `Rewrite the FULL document addressing every issue while preserving everything reviewers did not flag. `
            : `No document exists yet — produce a remediation plan addressing the issues. `) +
          `Output only the complete revised markdown, no preamble.`,
      },
      {
        role: "user",
        content: `Ticket: ${ticket.title}\n\nCurrent document:\n\n${content ?? "(none)"}\n\nIssues to fix:\n\n${issueList}${steeringSection}`,
      },
    ];

    const callStartedAt = Date.now();
    let revised: string;
    this.logActivity(workspaceId, ticket.id, threadStep, `Consolidating feedback from: ${failed.map((f) => f.concernId).join(", ")}`);
    try {
      const result = await this.llm.chat(model, messages, ws.path, signal);
      revised = this.stripPreamble(result.content);
      await this.recordStepRun(workspaceId, ticket.id, threadStep, model.id, callStartedAt, result.durationMs, "done");
    } catch (e) {
      await this.recordStepRun(workspaceId, ticket.id, threadStep, model.id, callStartedAt, Date.now() - callStartedAt, "error");
      throw e;
    }

    await appendThreadMessages(ws.path, ticket.id, [
      ...messages.map((m) => ({ ...m, modelId: model.id, step: threadStep })),
      { role: "assistant", content: revised, modelId: model.id, step: threadStep },
    ]);

    if (!isValidContent(stepDef.id, revised)) return null;
    return revised;
  }

  private async generateMarkdownArtifact(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef,
    writer: (path: string, ticketId: string, content: string) => void,
    questionRound: number = 0
  ): Promise<{ success: boolean; content: string }> {
    const step = stepDef.id;
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const model = await this.resolveStepModel(workspaceId, ticket.projectId, stepDef, ticket.id);
    if (!model) throw new Error(`No model configured for step ${step}`);

    const context = await this.buildContext(workspaceId, ticket, stepDef);
    const messages = this.buildPrompt(workspaceId, stepDef, ticket.title, ticket.description, context);
    const threadMessages = await getThreadMessages(ws.path, ticket.id, model.id, step);
    const signal = this.abortControllers.get(ticket.id)?.signal;
    const callStartedAt = Date.now();
    let content = "";
    let durationMs: number;
    this.logActivity(workspaceId, ticket.id, step, `Drafting ${step} with ${model.name}...`);
    try {
      const stream = await this.llm.chatStreamEvents(model, [...threadMessages, ...messages], ws.path, signal);
      let reasoning = "";
      let flushedLength = 0;
      let lastThought = Date.now();
      for await (const ev of stream) {
        if (signal?.aborted) break;
        if (ev.type === "content") {
          content += ev.text;
        } else {
          reasoning += ev.text;
          const now = Date.now();
          if (now - lastThought > 1500) {
            this.logActivity(workspaceId, ticket.id, step, reasoning.slice(-400), "thought");
            lastThought = now;
            flushedLength = reasoning.length;
          }
        }
      }
      if (reasoning.length > flushedLength) {
        this.logActivity(workspaceId, ticket.id, step, reasoning.slice(-400), "thought");
      }
      if (signal?.aborted) {
        throw new StopError();
      }
      durationMs = Date.now() - callStartedAt;
    } catch (e) {
      durationMs = Date.now() - callStartedAt;
      await this.recordStepRun(workspaceId, ticket.id, step, model.id, callStartedAt, durationMs, "error");
      throw e;
    }
    await this.recordStepRun(workspaceId, ticket.id, step, model.id, callStartedAt, durationMs, "done");
    content = this.stripPreamble(content);

    const questions = parseQuestions(content);
    if (questions.length > 0) {
      const mode = stepDef.hitl?.onQuestion ?? "pause";
      const outcome = await this.handleQuestions(workspaceId, ticket, stepDef, questions, messages, model, signal, mode, questionRound < 2);
      if (outcome === "answered") {
        // Coordinator/auto answered — regenerate with the Q&A in the thread
        return this.generateMarkdownArtifact(workspaceId, ticket, stepDef, writer, questionRound + 1);
      }
      return { success: false, content: "" };
    }

    assertValidContent(step, content);

    await appendThreadMessages(ws.path, ticket.id, [
      ...messages.map((m) => ({ ...m, modelId: model.id, step })),
      { role: "assistant", content, modelId: model.id, step, kind: "artifact" as const },
    ]);

    const sequence = this.getStepDefs(workspaceId, ticket).map((s) => s.id);
    markDownstreamOutdated(ws.path, ticket.id, step, sequence);
    writer(ws.path, ticket.id, content);
    clearOutdatedStep(ws.path, ticket.id, step);
    this.logActivity(workspaceId, ticket.id, step, `Wrote ${step} (${(durationMs / 1000).toFixed(1)}s)`, "action", "done");
    return { success: true, content };
  }

  private async generateTasksFromMarkdown(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    stepDef: WorkflowStepDef
  ): Promise<boolean> {
    const step = stepDef.id;
    const { success, content } = await this.generateMarkdownArtifact(workspaceId, ticket, stepDef, () => {});
    if (!success) return false;

    const taskList = this.parseTasks(content);
    if (taskList.length === 0) {
      throw new Error("LLM returned empty or unparseable task list");
    }

    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");
    writeTasks(
      ws.path,
      ticket.id,
      taskList.map((t) => ({ id: crypto.randomUUID(), title: t.title, description: t.description, done: t.done, status: "pending" as const }))
    );
    const sequence = this.getStepDefs(workspaceId, ticket).map((s) => s.id);
    clearOutdatedStep(ws.path, ticket.id, step);
    markDownstreamOutdated(ws.path, ticket.id, step, sequence);
    return true;
  }

  private async buildContext(
    workspaceId: string,
    ticket: { id: string; workflowId?: string | null },
    stepDef: WorkflowStepDef
  ): Promise<string> {
    let context = "";
    const ws = this.workspaces.get(workspaceId);
    const step = stepDef.id;

    if (ws) {
      const globs = stepDef.contextGlobs ?? this.config.resolveContextGlobs(workspaceId, step);
      const workspaceContext = await scanWorkspaceContext({
        workspacePath: ws.path,
        globs,
      });
      context += workspaceContext;
    }

    // Include artifacts from the current step and all prior artifact/tasklist
    // steps in the resolved workflow sequence (mirrors legacy behavior where
    // spec is always present, plan for plan+, tasks for tasks+).
    const defs = this.getStepDefs(workspaceId, ticket);
    const idx = defs.findIndex((s) => s.id === step);
    const included = defs.slice(0, idx === -1 ? defs.length : idx + 1);
    for (const def of included) {
      const type = resolveStepType(def);
      if (type === "terminal" || type === "implement") continue;
      const content = ws ? (type === "tasklist" ? this.readTasksAsText(ws.path, ticket.id) : readStep(ws.path, ticket.id, def.id)) : null;
      if (content) {
        const label = def.name ?? def.id.charAt(0).toUpperCase() + def.id.slice(1);
        context += `\n\n${label}:\n${content}`;
      }
    }
    return context;
  }

  private readTasksAsText(workspacePath: string, ticketId: string): string | null {
    const taskList = readTasks(workspacePath, ticketId);
    if (!taskList?.length) return null;
    return taskList.map((t) => `- ${t.description}`).join("\n");
  }

  private buildPrompt(
    workspaceId: string,
    stepDef: WorkflowStepDef,
    title: string,
    description: string,
    context: string
  ): Array<{ role: "system" | "user"; content: string }> {
    const step = stepDef.id;
    const ticketLine = description.trim()
      ? `Ticket: ${title}\nDescription: ${description}`
      : `Ticket: ${title}`;
    const configured = (this.config.resolve(workspaceId).prompts as Record<string, string | undefined>)[step];
    const systemContent =
      stepDef.prompt?.trim() ||
      configured?.trim() ||
      defaultPrompts[step] ||
      `You are a senior software architect. Write the "${step}" document in markdown with ATX headings. Do not include preamble; output only the markdown. If anything is unclear and you need to ask a clarifying question first, respond with ONLY lines of the form "QUESTION: <question>" (one question per line, ask as many as needed).`;
    return [
      { role: "system", content: systemContent },
      { role: "user", content: `${ticketLine}${context}\n\nWrite the ${step}.` },
    ];
  }

  private async processTasks(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null }
  ): Promise<boolean> {
    const db = this.getDb(workspaceId);
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");
    const defs = this.getStepDefs(workspaceId, ticket);
    const terminalId = terminalStepId(defs);

    if (this.stoppedTickets.has(ticket.id)) {
      return true;
    }
    let taskItems = readTasks(ws.path, ticket.id) ?? [];
    if (taskItems.some((task) => task.status === "error")) {
      const inFlight = this.getProcessingTaskIds(ticket.id);
      const hasActiveProcessing = taskItems.some(
        (task) => inFlight.has(task.id) && task.status === "processing"
      );
      if (!hasActiveProcessing) {
        await this.setAwaitingReview(db, ticket.id, this.implementStepId(workspaceId, ticket), workspaceId);
      }
      return true;
    }
    // Convert pending tasks to queued when the pipeline is active
    const hasPendingTasks = taskItems.some((t) => t.status === "pending");
    if (hasPendingTasks) {
      taskItems = taskItems.map((t) =>
        t.status === "pending" ? { ...t, status: "queued" as const } : t
      );
      writeTasks(ws.path, ticket.id, taskItems);
    }
    const inFlight = this.getProcessingTaskIds(ticket.id);
    // If another task is actively processing (e.g., an early-started task running in parallel),
    // wait until it finishes before picking the next one so we keep the default 1-by-1 queue.
    const hasActiveProcessing = taskItems.some((t) => inFlight.has(t.id) && t.status === "processing");
    if (hasActiveProcessing) {
      return true;
    }
    const nextTaskIndex = taskItems.findIndex((t) => t.status === "queued" && !inFlight.has(t.id));
    if (nextTaskIndex === -1) {
      const hasPending = taskItems.some((t) => t.status === "queued" || t.status === "processing");
      if (hasPending) return true;

      // All tasks complete: run implement-step verification (test concerns,
      // doc reviewers) before advancing to the terminal step
      const implDef = defs.find((s) => resolveStepType(s) === "implement");
      if (implDef?.verify?.concerns?.length && !taskItems.some((t) => t.status === "error")) {
        await this.runVerifyLoop(workspaceId, ticket, implDef);
        if (this.stoppedTickets.has(ticket.id)) return true;
      }
      clearOutdatedStep(ws.path, ticket.id, terminalId);

      const preRunDonePaused = await this.dispatchStepEvent(`preRun${this.capitalize(terminalId)}` as IntegrationEventName, workspaceId, ticket.id, terminalId);
      if (preRunDonePaused) {
        await db
          .update(tickets)
          .set({ step: terminalId, state: "awaiting_actions", status: "pending", pendingEvent: `preRun${this.capitalize(terminalId)}`, resumeTarget: "processTasks", updatedAt: new Date().toISOString() })
          .where(eq(tickets.id, ticket.id));
        return true;
      }
      await db
        .update(tickets)
        .set({ step: terminalId, state: "idle", status: "done", pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticket.id));
      this.broadcast("ticket:advanced", {
        workspaceId,
        ticketId: ticket.id,
        newStep: terminalId,
      });
      const postRunDonePaused = await this.dispatchStepEvent(`postRun${this.capitalize(terminalId)}` as IntegrationEventName, workspaceId, ticket.id, terminalId, { newStep: terminalId });
      if (postRunDonePaused) {
        await db
          .update(tickets)
          .set({ step: terminalId, state: "awaiting_actions", status: "pending", pendingEvent: `postRun${this.capitalize(terminalId)}`, resumeTarget: "processStep", updatedAt: new Date().toISOString() })
          .where(eq(tickets.id, ticket.id));
        return true;
      }
      await this.dispatchStepEvent("ticketAdvanced", workspaceId, ticket.id, terminalId, { newStep: terminalId });
      return true;
    }

    const nextTask = taskItems[nextTaskIndex];
    inFlight.add(nextTask.id);
    taskItems[nextTaskIndex] = { ...nextTask, status: "processing" };
    writeTasks(ws.path, ticket.id, taskItems);

    // Checkpoint steering between tasks
    this.drainSteeringIntoThread(workspaceId, ticket.id, this.implementStepId(workspaceId, ticket));

    this.broadcast("task:updated", {
      workspaceId,
      ticketId: ticket.id,
      taskId: nextTask.id,
      status: "processing",
    });

    try {
      await this.processSingleTask(workspaceId, ticket, nextTask.id);
    } catch {
      // processSingleTask handles its own error reporting
    }
    return true;
  }

  private async processSingleTask(
    workspaceId: string,
    ticket: { id: string; projectId: string; title: string; description: string; workflowId?: string | null },
    taskId: string,
    resumeQueue: boolean = true
  ): Promise<void> {
    const db = this.getDb(workspaceId);
    const ws = this.workspaces.get(workspaceId);
    if (!ws) throw new Error("Workspace not found");

    const inFlight = this.getProcessingTaskIds(ticket.id);
    if (!inFlight.has(taskId)) {
      const items = readTasks(ws.path, ticket.id) ?? [];
      const t = items.find((t) => t.id === taskId);
      if (!t || t.status !== "queued") return;
      inFlight.add(taskId);
    }

    if (this.stoppedTickets.has(ticket.id)) {
      inFlight.delete(taskId);
      return;
    }

    try {
      let taskItems = readTasks(ws.path, ticket.id) ?? [];
      const idx = taskItems.findIndex((t) => t.id === taskId);
      if (idx === -1) return;
      if (taskItems[idx].status !== "processing") {
        if (taskItems[idx].status !== "queued") return;
        taskItems[idx] = { ...taskItems[idx], status: "processing" };
        writeTasks(ws.path, ticket.id, taskItems);
      }

      const task = taskItems[idx];
      this.logActivity(workspaceId, ticket.id, "implement", `Started task: ${task.title}`);

      await this.dispatchStepEvent("taskPreRun", workspaceId, ticket.id, "implement", { taskId });

      const defs = this.getStepDefs(workspaceId, ticket);
      const implDef = defs.find((s) => resolveStepType(s) === "implement") ?? { id: "implement" };
      let model: ModelConfig | undefined;
      if (task.model) {
        model = this.llm.getModelById(task.model);
      }
      if (!model) {
        model = await this.resolveStepModel(workspaceId, ticket.projectId, implDef, ticket.id);
      }
      if (!model) throw new Error("No model configured for implement step");

      const context = await this.buildContext(workspaceId, ticket, implDef);
      const messages = this.buildTaskPrompt(ticket.title, ticket.description, task.description, context);
      // Tasks are independent: do not accumulate full implement thread history
      // into every task prompt to avoid unbounded growth and timeouts.
      const allMessages: ThreadMessage[] = messages;
      const signal = this.abortControllers.get(ticket.id)?.signal;
      const callStartedAt = Date.now();
      let content = "";
      let durationMs: number;
      try {
        const stream = await this.llm.chatStreamEvents(model, allMessages, ws.path, signal);
        let buffer = "";
        let reasoning = "";
        let flushedLength = 0;
        let lastBroadcast = Date.now();
        let lastThought = Date.now();
        for await (const ev of stream) {
          if (signal?.aborted) break;
          if (ev.type === "content") {
            buffer += ev.text;
            content += ev.text;
            const now = Date.now();
            if (now - lastBroadcast > 300) {
              this.broadcast("task:updated", {
                workspaceId,
                ticketId: ticket.id,
                taskId,
                status: "processing",
                // Live panel shows reasoning when available, else content tail
                thoughts: reasoning || buffer.slice(-400),
              });
              lastBroadcast = now;
            }
          } else {
            reasoning += ev.text;
            const now = Date.now();
            if (now - lastThought > 1500) {
              this.logActivity(workspaceId, ticket.id, "implement", reasoning.slice(-400), "thought");
              this.broadcast("task:updated", {
                workspaceId,
                ticketId: ticket.id,
                taskId,
                status: "processing",
                thoughts: reasoning,
              });
              lastThought = now;
              flushedLength = reasoning.length;
            }
          }
        }
        if (reasoning.length > flushedLength) {
          this.logActivity(workspaceId, ticket.id, "implement", reasoning.slice(-400), "thought");
        }
        if (signal?.aborted) {
          throw new StopError();
        }
        durationMs = Date.now() - callStartedAt;
      } catch (e: any) {
        durationMs = Date.now() - callStartedAt;
        await this.recordStepRun(workspaceId, ticket.id, "implement", model.id, callStartedAt, durationMs, "error");
        if (e.message?.includes("Run cancelled by user")) {
          throw new StopError();
        }
        throw e;
      }
      await this.recordStepRun(workspaceId, ticket.id, "implement", model.id, callStartedAt, durationMs, "done");
      content = this.stripPreamble(content);
      await appendThreadMessages(ws.path, ticket.id, [
        ...messages.map((m) => ({ ...m, modelId: model.id, step: "implement" as WorkflowStep })),
        { role: "assistant", content, modelId: model.id, step: "implement" },
      ]);

      taskItems = readTasks(ws.path, ticket.id) ?? [];
      const doneIdx = taskItems.findIndex((t) => t.id === taskId);
      if (doneIdx !== -1) {
        taskItems[doneIdx] = {
          ...taskItems[doneIdx],
          status: "done",
          done: true,
          result: content,
          thoughts: undefined,
        };
        writeTasks(ws.path, ticket.id, taskItems);
      }

      this.broadcast("task:updated", {
        workspaceId,
        ticketId: ticket.id,
        taskId,
        status: "done",
        result: content,
      });
      this.logActivity(workspaceId, ticket.id, "implement", `Finished task: ${task.title} (${(durationMs / 1000).toFixed(1)}s)`, "action", "done");

      await this.dispatchStepEvent("taskPostRun", workspaceId, ticket.id, "implement", { taskId, result: content });

      if (resumeQueue) {
        await this.processTasks(workspaceId, ticket);
      }
    } catch (e: any) {
      if (e.name === "StopError") {
        const items = readTasks(ws.path, ticket.id) ?? [];
        const errIdx = items.findIndex((t) => t.id === taskId);
        if (errIdx !== -1) {
          items[errIdx] = { ...items[errIdx], status: "pending" as const, errorMessage: undefined, thoughts: undefined };
          writeTasks(ws.path, ticket.id, items);
        }
        throw e;
      }
      const items = readTasks(ws.path, ticket.id) ?? [];
      const errIdx = items.findIndex((t) => t.id === taskId);
      if (errIdx !== -1) {
        items[errIdx] = {
          ...items[errIdx],
          status: "error",
          errorMessage: e.message || String(e),
          thoughts: undefined,
        };
        writeTasks(ws.path, ticket.id, items);
      }

      await db
        .update(tickets)
        .set({
          status: "error",
          updatedAt: new Date().toISOString(),
        })
        .where(eq(tickets.id, ticket.id));
      if (ws) {
        writeTicketState(ws.path, ticket.id, {
          errorStep: "implement",
          errorMessage: e.message || String(e),
        });
      }

      this.broadcast("task:updated", {
        workspaceId,
        ticketId: ticket.id,
        taskId,
        status: "error",
        error: e.message || String(e),
      });
      this.logActivity(workspaceId, ticket.id, "implement", `Task failed: ${e.message || String(e)}`, "action", "error");
      this.broadcast("ticket:error", {
        workspaceId,
        ticketId: ticket.id,
        step: "implement",
        error: e.message || String(e),
      });
      await this.dispatchStepEvent("taskError", workspaceId, ticket.id, "implement", { taskId, error: e.message || String(e) });
      await this.dispatchStepEvent("ticketError", workspaceId, ticket.id, "implement", { error: e.message || String(e) });
      throw e;
    } finally {
      inFlight.delete(taskId);
    }
  }

  private buildTaskPrompt(
    title: string,
    description: string,
    taskDescription: string,
    context: string
  ): Array<{ role: "system" | "user"; content: string }> {
    const ticketLine = description.trim()
      ? `Ticket: ${title}\nDescription: ${description}`
      : `Ticket: ${title}`;
    return [
      {
        role: "system",
        content:
          "You are a senior engineer. Implement the following task. Describe the implementation approach, key code changes, and file names in markdown. Do not include preamble like 'Here is the implementation:'; output only the markdown.",
      },
      {
        role: "user",
        content: `${ticketLine}\n\nTask: ${taskDescription}${context}\n\nWrite the implementation for this task.`,
      },
    ];
  }

  private stripPreamble(content: string): string {
    return stripPreamble(content);
  }

  private capitalize(str: string): string {
    return str.charAt(0).toUpperCase() + str.slice(1);
  }

  private async advanceTicketStep(workspaceId: string, ticketId: string, trigger: "approve" | "advance") {
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket) throw new Error("Ticket not found");

    const ws = this.workspaces.get(workspaceId);
    const defs = this.getStepDefs(workspaceId, ticket);
    const completedStep = ticket.step as string;
    const completedDef = this.getStepDef(defs, completedStep);
    const terminalId = terminalStepId(defs);

    const preApproveEvent = `preApprove${this.capitalize(completedStep)}` as IntegrationEventName;
    const preApprovePaused = await this.dispatchStepEvent(preApproveEvent, workspaceId, ticketId, completedStep);
    if (preApprovePaused) {
      await db
        .update(tickets)
        .set({ state: "awaiting_actions", status: "pending", pendingEvent: preApproveEvent, resumeTarget: trigger, updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
      return db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    }

    const newStep = nextStepId(defs, completedStep);
    const reachedTerminal = newStep === terminalId;
    if (resolveStepType(completedDef) === "implement" && !(await this.canAdvanceFromImplement(workspaceId, ticketId))) {
      throw new Error("Cannot advance: tasks have errors");
    }
    if (ws) writeTicketState(ws.path, ticketId, { errorStep: null, errorMessage: null });
    await db
      .update(tickets)
      .set({ step: newStep, state: "idle", status: reachedTerminal ? "done" : "pending", pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));

    this.broadcast(trigger === "approve" ? "ticket:approved" : "ticket:advanced", { workspaceId, ticketId, newStep });

    const postApproveEvent = `postApprove${this.capitalize(completedStep)}` as IntegrationEventName;
    const postApprovePaused = await this.dispatchStepEvent(postApproveEvent, workspaceId, ticketId, completedStep, { newStep });
    if (postApprovePaused) {
      await db
        .update(tickets)
        .set({ step: newStep, state: "awaiting_actions", status: "pending", pendingEvent: postApproveEvent, resumeTarget: trigger, updatedAt: new Date().toISOString() })
        .where(eq(tickets.id, ticketId));
      return db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    }

    await this.dispatchStepEvent(trigger === "approve" ? "ticketApproved" : "ticketAdvanced", workspaceId, ticketId, completedStep, { newStep });
    if (!reachedTerminal) {
      this.runTicket(workspaceId, ticketId).catch(() => {});
    }
    return db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
  }

  async approveTicket(workspaceId: string, ticketId: string) {
    return this.advanceTicketStep(workspaceId, ticketId, "approve");
  }

  async advanceTicket(workspaceId: string, ticketId: string) {
    return this.advanceTicketStep(workspaceId, ticketId, "advance");
  }

  async resumeTicket(workspaceId: string, ticketId: string) {
    const db = this.getDb(workspaceId);
    const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
    if (!ticket || ticket.state !== "awaiting_actions") return;

    await db
      .update(tickets)
      .set({ state: "running", status: "in_progress", pendingEvent: null, resumeTarget: null, updatedAt: new Date().toISOString() })
      .where(eq(tickets.id, ticketId));
    this.broadcast("ticket:running", { workspaceId, ticketId });

    const target = ticket.resumeTarget ?? "processStep";
    if (target === "processTasks") {
      await this.processTasks(workspaceId, ticket as any);
    } else if (target === "approve") {
      await this.approveTicket(workspaceId, ticketId);
    } else if (target === "advance") {
      await this.advanceTicket(workspaceId, ticketId);
    } else {
      await this.processStep(workspaceId, ticket as any);
    }
  }

  private async dispatchStepEvent(
    event: IntegrationEventName,
    workspaceId: string,
    ticketId: string,
    step: string,
    extra?: Record<string, unknown>
  ): Promise<boolean> {
    const db = this.getDb(workspaceId);
    if (this.dispatcher) {
      await this.dispatcher.dispatch(event, { workspaceId, ticketId, step, ...extra });
    }
    if (!this.actionTriggerService) return false;

    const existing = await db.query.eventActionLinkages.findMany({
      where: and(
        eq(eventActionLinkages.ticketId, ticketId),
        eq(eventActionLinkages.event, event)
      ),
    });

    if (existing.length > 0) {
      if (existing.some((l) => l.status === "pending")) {
        return true;
      }
      if (existing.some((l) => l.status === "error")) {
        await db
          .update(tickets)
          .set({ state: "error", status: "error", updatedAt: new Date().toISOString() })
          .where(eq(tickets.id, ticketId));
        return true;
      }
      return false;
    }

    const paused = await this.actionTriggerService.onEvent(event, { workspaceId, ticketId, step });
    return paused;
  }

  private parseTasks(content: string): Array<{ title: string; description: string; done: boolean }> {
    const lines = content.split("\n");
    const tasks: Array<{ title: string; description: string; done: boolean }> = [];
    let current: { title: string; descriptionLines: string[]; done: boolean } | null = null;

    const flush = () => {
      if (current) {
        const description = current.descriptionLines.join("\n").trim();
        tasks.push({
          title: current.title,
          description: description || current.title,
          done: current.done,
        });
        current = null;
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const trimmed = line.trim();
      const match = trimmed.match(/^[-*]\s+\[([ xX])\]\s*(.*)/);
      if (match) {
        flush();
        current = {
          title: match[2].trim(),
          descriptionLines: [],
          done: match[1].toLowerCase() === "x",
        };
      } else if (current && line.startsWith("  ")) {
        current.descriptionLines.push(line.trimStart());
      } else if (current && trimmed === "") {
        current.descriptionLines.push("");
      } else {
        flush();
      }
    }
    flush();

    return tasks.filter((t) => t.title.length > 0);
  }
}
