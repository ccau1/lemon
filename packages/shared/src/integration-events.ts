// Step-specific lifecycle events
// Format: {phase}{action}{StepName}
// phases: pre, post
// actions: Run, Approve
// steps: Spec, Plan, Tasks, Implement, Done

export const integrationEvents = [
  "preRunSpec",
  "postRunSpec",
  "preApproveSpec",
  "postApproveSpec",

  "preRunPlan",
  "postRunPlan",
  "preApprovePlan",
  "postApprovePlan",

  "preRunTasks",
  "postRunTasks",
  "preApproveTasks",
  "postApproveTasks",

  "preRunImplement",
  "postRunImplement",
  "preApproveImplement",
  "postApproveImplement",

  "preRunDone",
  "postRunDone",
  "preApproveDone",
  "postApproveDone",

  // Ticket lifecycle
  "ticketCreated",
  "ticketUpdated",
  "ticketAdvanced",
  "ticketApproved",
  "ticketRejected",
  "ticketBacked",
  "ticketQueued",
  "ticketRunning",
  "ticketAwaitingReview",
  "ticketQuestion",
  "ticketVerifyIncomplete",
  "ticketError",
  "ticketBatchStarted",
  "ticket:moved_back",
  "ticket:pr_created",

  // Action lifecycle
  "action:started",
  "action:completed",
  "action:failed",

  // Task lifecycle
  "taskPreRun",
  "taskPostRun",
  "taskUpdated",
  "taskError",
] as const;

export type IntegrationEventName = (typeof integrationEvents)[number];

export interface ActionEventPayload {
  workspaceId: string;
  ticketId: string;
  actionName: string;
  actionType: string;
  stage: string;
  error?: string;
}

export interface TicketMovedBackPayload {
  workspaceId: string;
  ticketId: string;
  fromStep: string;
  toStep: string;
  prompt: string;
}

export interface IntegrationEventPayload {
  workspaceId: string;
  ticketId: string;
  step?: string;
  error?: string;
  result?: string;
  taskId?: string;
  count?: number;
  [key: string]: unknown;
}
