import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { WorkspaceRegistry } from "./workspace-registry.js";

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-registry-"));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function readRaw(): Array<Record<string, unknown>> {
  return JSON.parse(
    fs.readFileSync(path.join(dataDir, "workspaces.json"), "utf-8")
  );
}

describe("WorkspaceRegistry", () => {
  it("round-trip create with repoPath", () => {
    const reg = new WorkspaceRegistry(dataDir);
    const ws = reg.create("demo", path.join(dataDir, "data"), "/tmp/myrepo");
    expect(ws.repoPath).toBe(path.resolve("/tmp/myrepo"));

    const loaded = reg.get(ws.id);
    expect(loaded?.repoPath).toBe(path.resolve("/tmp/myrepo"));
    expect(loaded?.path).toBe(path.resolve(path.join(dataDir, "data")));
  });

  it("create without repoPath leaves field undefined", () => {
    const reg = new WorkspaceRegistry(dataDir);
    const ws = reg.create("demo", path.join(dataDir, "data"));
    expect(ws.repoPath).toBeUndefined();
    const raw = readRaw()[0];
    expect("repoPath" in raw).toBe(false);
  });

  it("legacy record whose path contains .git reads as repoPath=path (in-memory only)", () => {
    const legacyPath = "/tmp/some-repo.git";
    fs.writeFileSync(
      path.join(dataDir, "workspaces.json"),
      JSON.stringify([
        {
          id: "ws-legacy",
          name: "legacy",
          path: legacyPath,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ])
    );
    const reg = new WorkspaceRegistry(dataDir);
    const loaded = reg.get("ws-legacy");
    expect(loaded?.repoPath).toBe(path.resolve(legacyPath));

    // No file rewrite on read
    const raw = readRaw()[0];
    expect("repoPath" in raw).toBe(false);
  });

  it("legacy record without .git in path gets no repoPath", () => {
    fs.writeFileSync(
      path.join(dataDir, "workspaces.json"),
      JSON.stringify([
        {
          id: "ws-plain",
          name: "plain",
          path: "/tmp/data-dir",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ])
    );
    const reg = new WorkspaceRegistry(dataDir);
    expect(reg.get("ws-plain")?.repoPath).toBeUndefined();
  });

  it("update() persists migrated repoPath for legacy records", () => {
    const legacyPath = "/tmp/some-repo.git";
    fs.writeFileSync(
      path.join(dataDir, "workspaces.json"),
      JSON.stringify([
        {
          id: "ws-legacy",
          name: "legacy",
          path: legacyPath,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ])
    );
    const reg = new WorkspaceRegistry(dataDir);
    const updated = reg.update("ws-legacy", { name: "renamed" });
    expect(updated?.repoPath).toBe(path.resolve(legacyPath));

    const raw = readRaw()[0];
    expect(raw.repoPath).toBe(path.resolve(legacyPath));
    expect(raw.name).toBe("renamed");
  });

  it("update() can set repoPath explicitly", () => {
    const reg = new WorkspaceRegistry(dataDir);
    const ws = reg.create("demo", path.join(dataDir, "data"));
    const updated = reg.update(ws.id, { repoPath: "/tmp/repo2" });
    expect(updated?.repoPath).toBe(path.resolve("/tmp/repo2"));
    expect(readRaw()[0].repoPath).toBe(path.resolve("/tmp/repo2"));
  });
});
