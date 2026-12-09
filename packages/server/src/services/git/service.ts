import path from "node:path";
import PQueue from "p-queue";
import type { Settings } from "@lemon/shared";
import { GitError } from "./errors.js";
import { CloneIsolationStrategy } from "./isolation/clone.js";
import type {
  IsolationResult,
  IsolationStrategy,
  IsolationTicket,
} from "./isolation/types.js";
import { WorktreeIsolationStrategy } from "./isolation/worktree.js";
import { runGit } from "./runner.js";

export interface GitServiceOptions {
  /** Resolve effective settings (global ← workspace ← repo) per call. */
  resolveSettings: () => Settings;
  /** Fallback clone root when `settings.cloneDir` is unset (e.g. `<dataDir>/clones`). */
  defaultCloneDir?: string;
  /** Override isolation strategy (tests). Defaults per `settings.isolationMode`. */
  strategy?: IsolationStrategy;
  /**
   * Resolve the workspace-level repoPath. Clone source resolution order is
   * `settings.repoPath ?? workspace.repoPath` — workspace registry record is
   * not part of resolved Settings, so it is injected separately.
   */
  resolveWorkspaceRepoPath?: () => string | undefined;
}

/**
 * Git domain service. Shells out via promisified `child_process.exec`
 * (no simple-git). Owns:
 * - a `p-queue` gating isolation creation (`maxConcurrentClones`),
 * - a per-dir serialization map so mutating ops on the same working tree
 *   never interleave.
 */
export class GitService {
  private readonly queue: PQueue;
  private readonly dirChains = new Map<string, Promise<unknown>>();

  constructor(private readonly opts: GitServiceOptions) {
    const concurrency = opts.resolveSettings().maxConcurrentClones ?? 2;
    this.queue = new PQueue({ concurrency: Math.max(1, concurrency) });
  }

  /**
   * Provision an isolated working tree + branch for a ticket.
   * Gated by the clone concurrency queue. Idempotent per ticket id.
   */
  async ensureIsolation(ticket: IsolationTicket): Promise<IsolationResult> {
    const settings = this.withCloneSource(this.opts.resolveSettings());
    const strategy = this.strategyFor(settings);
    const result = await this.queue.add(() => strategy.create(ticket, settings));
    if (!result) throw new GitError("clone", "isolation queue returned no result");
    return result;
  }

  /**
   * Remove an isolated working tree. Guarded: target must live strictly
   * under the clone root (`settings.cloneDir ?? defaultCloneDir`).
   */
  async removeIsolation(dir: string): Promise<void> {
    const settings = this.opts.resolveSettings();
    const root = this.cloneRoot(settings);
    const target = path.resolve(dir);
    if (target === root || !target.startsWith(root + path.sep)) {
      throw new GitError(
        "remove",
        `refusing to remove '${target}': not under clone root '${root}'`,
      );
    }
    await this.serialize(target, () => this.strategyFor(settings).remove(target));
  }

  /** Stage + commit everything. No-op (returns false) on a clean tree. */
  async commitAll(dir: string, message: string): Promise<boolean> {
    return this.serialize(dir, async () => {
      const status = await runGit(["status", "--porcelain"], { cwd: dir });
      if (!status.stdout) return false;
      await runGit(["add", "-A"], { cwd: dir });
      const identity = await this.identityFallbackFlags(dir);
      await runGit([...identity, "commit", "-m", message], { cwd: dir });
      return true;
    });
  }

  /**
   * Push branch to remote. Unshallows first when the clone is shallow
   * (pushing from a shallow clone is unsupported).
   */
  async push(dir: string, remote: string, branch: string): Promise<void> {
    await this.serialize(dir, async () => {
      const shallow = await runGit(["rev-parse", "--is-shallow-repository"], {
        cwd: dir,
      });
      if (shallow.stdout === "true") {
        await runGit(["fetch", "--unshallow", remote], {
          cwd: dir,
          timeoutMs: 600_000,
        });
      }
      await runGit(["push", "-u", remote, branch], {
        cwd: dir,
        timeoutMs: 600_000,
      });
    });
  }

  /** Current checked-out branch of the working tree at `dir`. */
  async currentBranch(dir: string): Promise<string> {
    return this.serialize(dir, async () => {
      const { stdout } = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: dir,
      });
      return stdout;
    });
  }

  // ---- internals ----

  /** Apply clone-source fallback: `settings.repoPath ?? workspace.repoPath`. */
  private withCloneSource(settings: Settings): Settings {
    if (settings.repoPath) return settings;
    const workspaceRepoPath = this.opts.resolveWorkspaceRepoPath?.();
    return workspaceRepoPath
      ? { ...settings, repoPath: workspaceRepoPath }
      : settings;
  }

  private strategyFor(settings: Settings): IsolationStrategy {
    if (this.opts.strategy) return this.opts.strategy;
    if (settings.isolationMode === "worktree") {
      return new WorktreeIsolationStrategy();
    }
    return new CloneIsolationStrategy({
      defaultCloneDir: this.opts.defaultCloneDir,
    });
  }

  private cloneRoot(settings: Settings): string {
    const root = settings.cloneDir ?? this.opts.defaultCloneDir;
    if (!root) {
      throw new GitError(
        "remove",
        "cloneDir is not configured and no default clone root was provided",
      );
    }
    return path.resolve(root);
  }

  /** Serialize mutating ops per working-tree dir via a promise chain. */
  private serialize<T>(dir: string, fn: () => Promise<T>): Promise<T> {
    const key = path.resolve(dir);
    const prev = this.dirChains.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tracked = next.catch(() => undefined);
    this.dirChains.set(key, tracked);
    void tracked.finally(() => {
      if (this.dirChains.get(key) === tracked) this.dirChains.delete(key);
    });
    return next;
  }

  /** Supply a commit identity only when none is configured (fresh machines). */
  private async identityFallbackFlags(dir: string): Promise<string[]> {
    try {
      const { stdout } = await runGit(["config", "user.name"], { cwd: dir });
      if (stdout) return [];
    } catch {
      // user.name unset → fall through to fallback flags
    }
    return ["-c", "user.name=Lemon", "-c", "user.email=lemon@localhost"];
  }
}
