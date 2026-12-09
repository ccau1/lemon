import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Settings } from "@lemon/shared";
import { GitError } from "../errors.js";
import { runGit } from "../runner.js";
import { branchNameFor } from "../slug.js";
import type {
  IsolationResult,
  IsolationStrategy,
  IsolationTicket,
} from "./types.js";

export interface CloneStrategyOptions {
  /** Fallback clone root when `settings.cloneDir` is unset (e.g. `<dataDir>/clones`). */
  defaultCloneDir?: string;
}

/**
 * Clone-based isolation. One full working tree per ticket under the clone root.
 *
 * Variants:
 * - `cloneCacheDir` set  → one bare reference repo per remote source
 *   (`git clone --bare <src> <cacheDir>/<hash>`), per-ticket clones via
 *   `git clone --reference <cache> <src> <dest>`; reference failure falls
 *   back to a plain clone.
 * - `shallowClone: true` → `git clone --depth 1 --branch <baseBranch>`;
 *   GitService unshallows lazily before push.
 * - otherwise            → plain `git clone`.
 */
export class CloneIsolationStrategy implements IsolationStrategy {
  constructor(private readonly opts: CloneStrategyOptions = {}) {}

  /** Resolve the clone root for the given settings. */
  cloneRoot(settings: Settings): string {
    const root = settings.cloneDir ?? this.opts.defaultCloneDir;
    if (!root) {
      throw new GitError(
        "clone",
        "cloneDir is not configured and no default clone root was provided",
      );
    }
    return path.resolve(root);
  }

  async create(ticket: IsolationTicket, settings: Settings): Promise<IsolationResult> {
    const source = settings.repoPath;
    if (!source) {
      throw new GitError(
        "clone",
        "no clone source: set settings.repoPath (or workspace repoPath) when clonePerTicket is enabled",
      );
    }
    const baseBranch = settings.baseBranch ?? "main";
    const root = this.cloneRoot(settings);
    const dest = path.join(root, ticket.id);
    const branch = branchNameFor(ticket);

    // Idempotent: reuse an existing clone (crash recovery / re-run).
    if (fs.existsSync(path.join(dest, ".git"))) {
      return { dir: dest, branch };
    }

    await fs.promises.mkdir(root, { recursive: true });
    await this.cloneRepo(source, dest, baseBranch, settings);
    await this.createBranch(dest, branch, baseBranch);
    return { dir: dest, branch };
  }

  async remove(dir: string): Promise<void> {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }

  private async cloneRepo(
    source: string,
    dest: string,
    baseBranch: string,
    settings: Settings,
  ): Promise<void> {
    if (settings.cloneCacheDir) {
      try {
        const cache = await this.ensureReferenceCache(source, settings.cloneCacheDir);
        await runGit(["clone", "--reference", cache, source, dest], {
          timeoutMs: 600_000,
        });
        return;
      } catch {
        // Reference failure (corrupt/stale cache, cache dir not writable)
        // → fall back to plain clone.
        await fs.promises.rm(dest, { recursive: true, force: true });
      }
    }

    if (settings.shallowClone) {
      // `--depth` is ignored for local path clones; force file:// URL.
      const shallowSource = /^[a-z][a-z0-9+.-]*:\/\//i.test(source) || source.includes("@")
        ? source
        : pathToFileURL(path.resolve(source)).href;
      await runGit(
        ["clone", "--depth", "1", "--branch", baseBranch, shallowSource, dest],
        { timeoutMs: 600_000 },
      );
      return;
    }

    await runGit(["clone", source, dest], { timeoutMs: 600_000 });
  }

  /** Maintain one bare reference repo per remote source under cacheDir. */
  private async ensureReferenceCache(
    source: string,
    cacheDir: string,
  ): Promise<string> {
    const hash = createHash("sha1").update(source).digest("hex").slice(0, 12);
    const cachePath = path.join(path.resolve(cacheDir), hash);
    if (!fs.existsSync(cachePath)) {
      await fs.promises.mkdir(path.resolve(cacheDir), { recursive: true });
      await runGit(["clone", "--bare", source, cachePath], {
        timeoutMs: 600_000,
      });
    }
    return cachePath;
  }

  /** `git fetch` then branch off `origin/<baseBranch>`; reuse branch on retry. */
  private async createBranch(
    dest: string,
    branch: string,
    baseBranch: string,
  ): Promise<void> {
    await runGit(["fetch", "origin"], { cwd: dest, timeoutMs: 600_000 });
    try {
      await runGit(["checkout", "-b", branch, `origin/${baseBranch}`], {
        cwd: dest,
      });
    } catch (err) {
      // Branch may already exist from a previous run — check it out instead.
      const existing = await runGit(
        ["branch", "--list", branch],
        { cwd: dest },
      );
      if (!existing.stdout) throw err;
      await runGit(["checkout", branch], { cwd: dest });
    }
  }
}
