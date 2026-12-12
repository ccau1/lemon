import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { actionRuns } from "./schema.js";
import { getWorkspaceDb } from "./index.js";

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-db-migration-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("action_runs migrations", () => {
  it("adds action-run columns to existing workspace databases", async () => {
    const dataDir = makeTempDir();
    const workspaceId = "legacy";
    const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
    fs.mkdirSync(workspaceDir, { recursive: true });
    const legacy = new Database(path.join(workspaceDir, "data.db"));
    legacy.exec(`
      CREATE TABLE action_runs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT '',
        action_name TEXT NOT NULL,
        ticket_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        response TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    legacy.close();

    const db = getWorkspaceDb(dataDir, workspaceId);
    const migrated = new Database(path.join(workspaceDir, "data.db"));
    const columns = migrated.prepare("PRAGMA table_info(action_runs)").all() as Array<{ name: string }>;
    expect(columns.map(({ name }) => name)).toEqual(expect.arrayContaining([
      "action_type", "error_message", "stage_index", "stage_total",
    ]));
    migrated.close();

    await db.insert(actionRuns).values({
      id: "run-1",
      workspaceId,
      actionName: "test",
      response: "",
      createdAt: new Date().toISOString(),
    });
    const [run] = await db.select().from(actionRuns);
    expect(run).toMatchObject({
      actionType: "llm",
      errorMessage: null,
      stageIndex: 0,
      stageTotal: 1,
    });
  });
});
