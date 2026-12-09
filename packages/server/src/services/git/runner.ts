import { exec } from "node:child_process";
import { promisify } from "node:util";
import { GitError } from "./errors.js";

const execAsync = promisify(exec);

export interface RunOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface RunResult {
  stdout: string;
  stderr: string;
}

/** Shell-quote a single argument (POSIX). */
export function shq(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Run a command via promisified `child_process.exec` (matches the verify-command
 * pattern used by the workflow engine; no simple-git dependency).
 * Throws `GitError` on non-zero exit, carrying stderr.
 */
export async function run(
  command: string,
  op: string,
  opts: RunOptions = {},
): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execAsync(command, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      timeout: opts.timeoutMs ?? 600_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stderr?: string; message?: string; code?: unknown };
    const stderr = (e.stderr ?? "").trim() || (e.message ?? "unknown error");
    throw new GitError(op, stderr);
  }
}

/** Run `git <args...>` with proper quoting. */
export async function runGit(
  args: string[],
  opts: RunOptions = {},
): Promise<RunResult> {
  const command = ["git", ...args.map(shq)].join(" ");
  return run(command, args[0] ?? "git", opts);
}
