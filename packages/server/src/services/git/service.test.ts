import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Settings } from "@lemon/shared";
import { GitError } from "./errors.js";
import type { IsolationStrategy } from "./isolation/types.js";
import { GitService } from "./service.js";

const GIT_TIMEOUT = 30_000;

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function baseSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    actions: {},
    autoApprove: {} as Settings["autoApprove"],
    defaultModels: {},
    prompts: {},
    parallelConcurrency: 2,
    contextGlobs: [],
    theme: "dark",
    stepModelOverrides: {},
    triggers: {},
    clonePerTicket: true,
    baseBranch: "main",
    remote: "origin",
    isolationMode: "clone",
    shallowClone: false,
    maxConcurrentClones: 2,
    cloneRetentionDays: 7,
    autoCleanClone: false,
    ...overrides,
  };
}

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-git-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * Fixture: source repo with two commits on `main`, cloned into a bare repo
 * that doubles as clone source and push remote.
 */
function makeRemote(): string {
  const src = path.join(root, "src-repo");
  fs.mkdirSync(src, { recursive: true });
  git(["init", "-b", "main"], src);
  git(["config", "user.name", "Test"], src);
  git(["config", "user.email", "test@example.com"], src);
  fs.writeFileSync(path.join(src, "README.md"), "hello\n");
  git(["add", "-A"], src);
  git(["commit", "-m", "init"], src);
  fs.writeFileSync(path.join(src, "second.txt"), "second\n");
  git(["add", "-A"], src);
  git(["commit", "-m", "second"], src);

  const bare = path.join(root, "remote.git");
  git(["clone", "--bare", src, bare], root);
  return bare;
}

function makeService(settings: Settings): GitService {
  return new GitService({ resolveSettings: () => settings });
}

describe("GitService.ensureIsolation", () => {
  it("clones fixture repo and creates branch from baseBranch", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
    });
    const svc = makeService(settings);

    const { dir, branch } = await svc.ensureIsolation({
      id: "t1",
      title: "My Feature!",
    });

    expect(dir).toBe(path.join(root, "clones", "t1"));
    expect(branch).toBe("lemon/t1-my-feature");
    expect(await svc.currentBranch(dir)).toBe(branch);
    // Branch starts at origin/main tip.
    expect(git(["rev-parse", "HEAD"], dir)).toBe(
      git(["rev-parse", "main"], remote),
    );
    // Idempotent: second call reuses the clone.
    const again = await svc.ensureIsolation({ id: "t1", title: "My Feature!" });
    expect(again.dir).toBe(dir);
  }, GIT_TIMEOUT);

  it("falls back to workspace.repoPath when settings.repoPath unset", async () => {
    const remote = makeRemote();
    const settings = baseSettings({ cloneDir: path.join(root, "clones") });
    const svc = new GitService({
      resolveSettings: () => settings,
      resolveWorkspaceRepoPath: () => remote,
    });

    const { dir } = await svc.ensureIsolation({ id: "t2", title: "Ws Fallback" });
    expect(fs.existsSync(path.join(dir, "README.md"))).toBe(true);
  }, GIT_TIMEOUT);

  it("throws actionable GitError when no clone source resolvable", async () => {
    const settings = baseSettings({ cloneDir: path.join(root, "clones") });
    const svc = makeService(settings);
    await expect(
      svc.ensureIsolation({ id: "t3", title: "No Source" }),
    ).rejects.toMatchObject({ name: "GitError", op: "clone" });
  });

  it("worktree isolation mode throws not-yet-implemented", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
      isolationMode: "worktree",
    });
    const svc = makeService(settings);
    await expect(
      svc.ensureIsolation({ id: "t4", title: "Worktree" }),
    ).rejects.toThrow(/not yet implemented/);
  }, GIT_TIMEOUT);

  it("two parallel clones produce isolated working trees", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
    });
    const svc = makeService(settings);

    const [a, b] = await Promise.all([
      svc.ensureIsolation({ id: "ta", title: "Ticket A" }),
      svc.ensureIsolation({ id: "tb", title: "Ticket B" }),
    ]);

    expect(a.branch).not.toBe(b.branch);
    fs.writeFileSync(path.join(a.dir, "only-a.txt"), "a\n");
    expect(fs.existsSync(path.join(b.dir, "only-a.txt"))).toBe(false);
    fs.writeFileSync(path.join(b.dir, "only-b.txt"), "b\n");
    expect(fs.existsSync(path.join(a.dir, "only-b.txt"))).toBe(false);
  }, GIT_TIMEOUT);

  it("reference-cache mode shares objects via alternates and reuses one cache", async () => {
    const remote = makeRemote();
    const cacheDir = path.join(root, "cache");
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
      cloneCacheDir: cacheDir,
    });
    const svc = makeService(settings);

    const { dir } = await svc.ensureIsolation({ id: "rc1", title: "Ref Cache" });

    // One bare reference repo maintained under cacheDir.
    const cacheEntries = fs.readdirSync(cacheDir);
    expect(cacheEntries).toHaveLength(1);
    // Clone borrows objects from the cache via alternates (assert on cache
    // entry name — git may canonicalize the tmpdir symlink in the path).
    const alternates = fs.readFileSync(
      path.join(dir, ".git", "objects", "info", "alternates"),
      "utf8",
    );
    expect(alternates).toContain(cacheEntries[0]);

    // Second ticket reuses the same cache (no new cache entry).
    await svc.ensureIsolation({ id: "rc2", title: "Ref Cache Two" });
    expect(fs.readdirSync(cacheDir)).toHaveLength(1);
  }, GIT_TIMEOUT);

  it("reference-cache failure falls back to plain clone", async () => {
    const remote = makeRemote();
    // cloneCacheDir points at an existing *file* → cache creation fails.
    const cacheDir = path.join(root, "cache-blocked");
    fs.writeFileSync(cacheDir, "not a dir");
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
      cloneCacheDir: cacheDir,
    });
    const svc = makeService(settings);

    const { dir, branch } = await svc.ensureIsolation({ id: "fb1", title: "Fallback" });

    // Fell back to a plain clone — no alternates, fully functional tree.
    expect(
      fs.existsSync(path.join(dir, ".git", "objects", "info", "alternates")),
    ).toBe(false);
    expect(await svc.currentBranch(dir)).toBe(branch);
    expect(fs.existsSync(path.join(dir, "README.md"))).toBe(true);
  }, GIT_TIMEOUT);

  it("shallow clone is depth 1 and push unshallows first", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      // file:// URL required — git ignores --depth for plain local paths.
      repoPath: `file://${remote}`,
      cloneDir: path.join(root, "clones"),
      shallowClone: true,
    });
    const svc = makeService(settings);

    const { dir, branch } = await svc.ensureIsolation({
      id: "sh1",
      title: "Shallow",
    });
    expect(git(["rev-parse", "--is-shallow-repository"], dir)).toBe("true");
    // Depth 1: single commit reachable.
    expect(git(["rev-list", "--count", "HEAD"], dir)).toBe("1");

    fs.writeFileSync(path.join(dir, "change.txt"), "change\n");
    await svc.commitAll(dir, "shallow change");
    await svc.push(dir, "origin", branch);

    // Unshallow happened before push.
    expect(git(["rev-parse", "--is-shallow-repository"], dir)).toBe("false");
    expect(git(["ls-remote", "--heads", "origin", branch], dir)).toContain(branch);
  }, GIT_TIMEOUT);

  it("serializes clone creation under maxConcurrentClones", async () => {
    let active = 0;
    let maxActive = 0;
    const strategy: IsolationStrategy = {
      async create(ticket) {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 50));
        active--;
        return { dir: path.join(root, "clones", ticket.id), branch: "b" };
      },
      async remove() {},
    };
    const settings = baseSettings({ maxConcurrentClones: 1 });
    const svc = new GitService({
      resolveSettings: () => settings,
      strategy,
    });

    await Promise.all([
      svc.ensureIsolation({ id: "c1", title: "One" }),
      svc.ensureIsolation({ id: "c2", title: "Two" }),
      svc.ensureIsolation({ id: "c3", title: "Three" }),
    ]);
    expect(maxActive).toBe(1);
  });
});

describe("GitService.commitAll", () => {
  it("no-ops on a clean tree and commits when dirty", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
    });
    const svc = makeService(settings);
    const { dir } = await svc.ensureIsolation({ id: "t5", title: "Commit" });

    expect(await svc.commitAll(dir, "should not happen")).toBe(false);

    fs.writeFileSync(path.join(dir, "new.txt"), "new\n");
    expect(await svc.commitAll(dir, "add new file")).toBe(true);
    expect(git(["log", "-1", "--pretty=%s"], dir)).toBe("add new file");
    expect(git(["status", "--porcelain"], dir)).toBe("");
  }, GIT_TIMEOUT);
});

describe("GitService.push", () => {
  it("pushes branch to a local bare remote", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
    });
    const svc = makeService(settings);
    const { dir, branch } = await svc.ensureIsolation({
      id: "t6",
      title: "Push Me",
    });

    fs.writeFileSync(path.join(dir, "pushed.txt"), "pushed\n");
    await svc.commitAll(dir, "push me");
    await svc.push(dir, "origin", branch);

    const remoteHeads = git(["--git-dir", remote, "branch", "--list", branch], root);
    expect(remoteHeads).toContain(branch);
  }, GIT_TIMEOUT);
});

describe("GitService.removeIsolation", () => {
  it("removes a clone under the clone root", async () => {
    const remote = makeRemote();
    const settings = baseSettings({
      repoPath: remote,
      cloneDir: path.join(root, "clones"),
    });
    const svc = makeService(settings);
    const { dir } = await svc.ensureIsolation({ id: "t7", title: "Remove" });

    await svc.removeIsolation(dir);
    expect(fs.existsSync(dir)).toBe(false);
  }, GIT_TIMEOUT);

  it("refuses to remove dirs outside the clone root", async () => {
    const settings = baseSettings({ cloneDir: path.join(root, "clones") });
    const svc = makeService(settings);

    await expect(svc.removeIsolation(root)).rejects.toBeInstanceOf(GitError);
    await expect(
      svc.removeIsolation(path.join(root, "clones", "..", "escape")),
    ).rejects.toBeInstanceOf(GitError);
    await expect(svc.removeIsolation("/etc")).rejects.toMatchObject({
      op: "remove",
    });
  });
});
