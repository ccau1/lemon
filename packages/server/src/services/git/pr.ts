import { GitError } from "./errors.js";
import { run, shq } from "./runner.js";

export interface CreatePrOptions {
  base: string;
  head: string;
  title: string;
  body: string;
}

const PR_URL_RE = /https:\/\/\S+\/pull\/\d+/;

/** Ensure the GitHub CLI is installed; throw actionable error if missing. */
async function assertGhAvailable(): Promise<void> {
  try {
    await run("gh --version", "gh");
  } catch (err) {
    const stderr = err instanceof GitError ? err.stderr : String(err);
    throw new GitError(
      "create-pr",
      stderr,
      "GitHub CLI (`gh`) not found or not working. Install it from https://cli.github.com and run `gh auth login`.",
    );
  }
}

/**
 * Create a GitHub PR via `gh pr create` in `dir`; returns the PR URL.
 * Idempotent for crash recovery: if a PR already exists for the branch,
 * fetches and returns the existing URL via `gh pr view`.
 */
export async function createPr(
  dir: string,
  opts: CreatePrOptions,
): Promise<string> {
  await assertGhAvailable();

  const command = [
    "gh pr create",
    "--base", shq(opts.base),
    "--head", shq(opts.head),
    "--title", shq(opts.title),
    "--body", shq(opts.body),
  ].join(" ");

  try {
    const { stdout } = await run(command, "create-pr", { cwd: dir });
    const match = stdout.match(PR_URL_RE);
    if (!match) {
      throw new GitError(
        "create-pr",
        stdout,
        `gh pr create succeeded but no PR URL found in output: ${stdout}`,
      );
    }
    return match[0];
  } catch (err) {
    if (err instanceof GitError && /already exists/i.test(err.stderr)) {
      return viewExistingPr(dir, opts.head);
    }
    throw err;
  }
}

/** Fetch the URL of an existing PR for `head` (crash-recovery path). */
async function viewExistingPr(dir: string, head: string): Promise<string> {
  const { stdout } = await run(
    `gh pr view ${shq(head)} --json url`,
    "pr-view",
    { cwd: dir },
  );
  try {
    const parsed = JSON.parse(stdout) as { url?: string };
    if (parsed.url) return parsed.url;
  } catch {
    // fall through — try regex on raw output
  }
  const match = stdout.match(PR_URL_RE);
  if (match) return match[0];
  throw new GitError(
    "pr-view",
    stdout,
    `PR reported as existing but URL could not be parsed: ${stdout}`,
  );
}
