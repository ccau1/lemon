import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitError } from "./errors.js";
import { createPr } from "./pr.js";

let root: string;
let binDir: string;
let logFile: string;
let savedPath: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-pr-"));
  binDir = path.join(root, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  logFile = path.join(root, "gh-args.log");
  savedPath = process.env.PATH;
  process.env.PATH = `${binDir}:${savedPath ?? ""}`;
  process.env.GH_STUB_LOG = logFile;
});

afterEach(() => {
  process.env.PATH = savedPath;
  delete process.env.GH_STUB_LOG;
  fs.rmSync(root, { recursive: true, force: true });
});

/**
 * Install a stub `gh` executable on PATH. `body` is bash handling
 * `pr create` / `pr view`; `--version` is always handled.
 */
function installGhStub(body: string): void {
  const script = `#!/bin/bash
echo "$@" >> "$GH_STUB_LOG"
if [ "$1" == "--version" ]; then
  echo "gh version 2.62.0 (stub)"
  exit 0
fi
${body}
`;
  const ghPath = path.join(binDir, "gh");
  fs.writeFileSync(ghPath, script, { mode: 0o755 });
}

const OPTS = {
  base: "main",
  head: "lemon/t1-my-feature",
  title: "My Feature",
  body: "Implements the thing",
};

describe("createPr", () => {
  it("constructs gh args and parses PR URL from stdout", async () => {
    installGhStub(`
if [ "$1" == "pr" ] && [ "$2" == "create" ]; then
  echo "https://github.com/acme/repo/pull/42"
  exit 0
fi
exit 1
`);
    const url = await createPr(root, OPTS);
    expect(url).toBe("https://github.com/acme/repo/pull/42");

    const log = fs.readFileSync(logFile, "utf8");
    expect(log).toContain(
      "pr create --base main --head lemon/t1-my-feature --title My Feature --body Implements the thing",
    );
  });

  it("returns existing PR URL when gh reports 'already exists' (idempotent)", async () => {
    installGhStub(`
if [ "$1" == "pr" ] && [ "$2" == "create" ]; then
  echo "a pull request for branch \\"lemon/t1-my-feature\\" already exists" >&2
  exit 1
fi
if [ "$1" == "pr" ] && [ "$2" == "view" ]; then
  echo '{"url":"https://github.com/acme/repo/pull/7"}'
  exit 0
fi
exit 1
`);
    const url = await createPr(root, OPTS);
    expect(url).toBe("https://github.com/acme/repo/pull/7");

    const log = fs.readFileSync(logFile, "utf8");
    expect(log).toContain("pr view lemon/t1-my-feature --json url");
  });

  it("propagates GitError on other gh failures", async () => {
    installGhStub(`
echo "GraphQL: something broke" >&2
exit 1
`);
    await expect(createPr(root, OPTS)).rejects.toMatchObject({
      name: "GitError",
      op: "create-pr",
    });
  });

  it("throws actionable error when gh is not on PATH", async () => {
    // binDir contains no gh stub; point PATH at an empty dir only.
    process.env.PATH = path.join(root, "empty-bin");
    fs.mkdirSync(process.env.PATH, { recursive: true });

    const err = await createPr(root, OPTS).catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toMatch(/gh auth login/);
    expect((err as GitError).message).toMatch(/cli\.github\.com/);
  });
});
