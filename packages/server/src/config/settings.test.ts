import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import yaml from "js-yaml";
import { ConfigManager } from "./settings.js";

let dataDir: string;

function writeYaml(p: string, value: unknown) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, yaml.dump(value), "utf-8");
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-settings-"));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("ConfigManager defaults/resolve", () => {
  it("defaults include all isolation + scalability keys", () => {
    const cm = new ConfigManager(dataDir);
    const s = cm.resolve("ws1");
    expect(s.repoPath).toBeUndefined();
    expect(s.clonePerTicket).toBe(false);
    expect(s.cloneDir).toBeUndefined();
    expect(s.baseBranch).toBe("main");
    expect(s.remote).toBe("origin");
    expect(s.isolationMode).toBe("clone");
    expect(s.shallowClone).toBe(false);
    expect(s.cloneCacheDir).toBeUndefined();
    expect(s.maxConcurrentClones).toBe(2);
    expect(s.cloneRetentionDays).toBe(7);
    expect(s.autoCleanClone).toBe(false);
  });

  it("resolve keeps global-level new keys when workspace unset", () => {
    writeYaml(path.join(dataDir, "config.yaml"), {
      autoApprove: {},
      clonePerTicket: true,
      cloneDir: "/tmp/clones",
      baseBranch: "develop",
      remote: "upstream",
      isolationMode: "worktree",
      shallowClone: true,
      cloneCacheDir: "/tmp/cache",
      maxConcurrentClones: 5,
      cloneRetentionDays: 14,
      autoCleanClone: true,
      repoPath: "/tmp/repo",
    });
    const cm = new ConfigManager(dataDir);
    const s = cm.resolve("ws1");
    expect(s.clonePerTicket).toBe(true);
    expect(s.cloneDir).toBe("/tmp/clones");
    expect(s.baseBranch).toBe("develop");
    expect(s.remote).toBe("upstream");
    expect(s.isolationMode).toBe("worktree");
    expect(s.shallowClone).toBe(true);
    expect(s.cloneCacheDir).toBe("/tmp/cache");
    expect(s.maxConcurrentClones).toBe(5);
    expect(s.cloneRetentionDays).toBe(14);
    expect(s.autoCleanClone).toBe(true);
    expect(s.repoPath).toBe("/tmp/repo");
  });

  it("workspace-level values override global (merge)", () => {
    writeYaml(path.join(dataDir, "config.yaml"), {
      autoApprove: {},
      baseBranch: "main",
      maxConcurrentClones: 2,
    });
    writeYaml(path.join(dataDir, "workspaces", "ws1", "config.yaml"), {
      baseBranch: "release",
      maxConcurrentClones: 8,
      clonePerTicket: true,
    });
    const cm = new ConfigManager(dataDir);
    const s = cm.resolve("ws1");
    expect(s.baseBranch).toBe("release");
    expect(s.maxConcurrentClones).toBe(8);
    expect(s.clonePerTicket).toBe(true);
    // untouched keys fall back to global/default
    expect(s.remote).toBe("origin");
  });
});

describe("actions.yaml parsing", () => {
  it("legacy message arrays normalize to type:'llm'", () => {
    writeYaml(path.join(dataDir, "workspaces", "ws1", "actions.yaml"), {
      "my-action": [
        { role: "system", content: "be helpful" },
        { role: "user", content: "do thing" },
      ],
    });
    const cm = new ConfigManager(dataDir);
    const ws = cm.readWorkspace("ws1");
    expect(ws.actions?.["my-action"]).toEqual([
      {
        type: "llm",
        messages: [
          { role: "system", content: "be helpful" },
          { role: "user", content: "do thing" },
        ],
      },
    ]);
  });

  it("typed action objects parse without normalization loss", () => {
    writeYaml(path.join(dataDir, "workspaces", "ws1", "actions.yaml"), {
      notify: [
        {
          type: "notification",
          provider: "teams",
          target: "https://example.com/hook",
          template: "PR ready: {{pr.url}}",
        },
      ],
      verify: [{ type: "shell", command: "npm test", onFailure: "stop" }],
    });
    const cm = new ConfigManager(dataDir);
    const ws = cm.readWorkspace("ws1");
    expect(ws.actions?.notify).toEqual([
      {
        type: "notification",
        provider: "teams",
        target: "https://example.com/hook",
        template: "PR ready: {{pr.url}}",
      },
    ]);
    expect(ws.actions?.verify).toEqual([
      { type: "shell", command: "npm test", onFailure: "stop" },
    ]);
  });

  it("repo-level actions.yaml parses typed actions", () => {
    const repoDir = path.join(dataDir, "repo");
    writeYaml(path.join(repoDir, ".lemon", "actions.yaml"), {
      pr: [{ type: "git", op: "create-pr" }],
    });
    const cm = new ConfigManager(dataDir, () => repoDir);
    const ws = cm.readWorkspace("ws1");
    expect(ws.actions?.pr).toEqual([{ type: "git", op: "create-pr" }]);
  });

  it("global config.yaml actions normalize to typed llm", () => {
    writeYaml(path.join(dataDir, "config.yaml"), {
      autoApprove: {},
      actions: {
        legacy: [{ role: "user", content: "hi" }],
      },
    });
    const cm = new ConfigManager(dataDir);
    const g = cm.readGlobal();
    expect(g.actions.legacy).toEqual([
      { type: "llm", messages: [{ role: "user", content: "hi" }] },
    ]);
  });
});

describe("triggers parsing", () => {
  it("stage-object trigger values parse alongside legacy arrays", () => {
    writeYaml(path.join(dataDir, "workspaces", "ws1", "config.yaml"), {
      triggers: {
        postRunImplement: { actions: ["pr", "notify"], timeoutMs: 60000 },
        preApproveImplement: ["notify"],
      },
    });
    const cm = new ConfigManager(dataDir);
    const s = cm.resolve("ws1");
    expect(s.triggers.postRunImplement).toEqual({
      actions: ["pr", "notify"],
      timeoutMs: 60000,
    });
    expect(s.triggers.preApproveImplement).toEqual(["notify"]);
  });
});
