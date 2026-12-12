import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceDb } from "../db/index.js";
import { tickets } from "../db/schema.js";
import { writeTasks, readTasks } from "./file-sync.js";
import { WorkflowEngine } from "./workflow.js";

let tempDir: string;

afterEach(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("implementation task queue", () => {
  it("pauses on a failed task instead of starting later queued tasks", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-workflow-queue-"));
    const workspacePath = path.join(tempDir, "workspace");
    fs.mkdirSync(workspacePath);
    const workspaceId = "workspace";
    const ticketId = "ticket";
    const db = getWorkspaceDb(tempDir, workspaceId);
    const now = new Date().toISOString();
    await db.insert(tickets).values({
      id: ticketId,
      projectId: "project",
      title: "Test failed task",
      description: "",
      step: "implement",
      state: "running",
      status: "in_progress",
      createdAt: now,
      updatedAt: now,
    });
    writeTasks(workspacePath, ticketId, [
      { id: "failed", title: "Failed task", description: "failed", done: false, status: "error" },
      { id: "later", title: "Later task", description: "queued", done: false, status: "queued" },
    ]);

    const workspaces = {
      get: (id: string) => id === workspaceId
        ? { id, name: "Test workspace", path: workspacePath }
        : undefined,
    };
    const engine = new WorkflowEngine(
      () => db,
      {} as never,
      {} as never,
      () => {},
      workspaces as never,
    );

    await (engine as any).processTasks(workspaceId, {
      id: ticketId,
      projectId: "project",
      title: "Test failed task",
      description: "",
    });

    expect(readTasks(workspacePath, ticketId)?.map((task) => task.status)).toEqual(["error", "queued"]);
    const [ticket] = await db.select().from(tickets);
    expect(ticket.state).toBe("awaiting_review");
  });
});
