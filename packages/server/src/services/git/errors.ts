/**
 * Typed error for all git domain failures. Carries the operation that failed
 * and the raw stderr so callers can persist actionable messages (e.g. into
 * ticket `.lmstate` errorMessage).
 */
export class GitError extends Error {
  constructor(
    public readonly op: string,
    public readonly stderr: string,
    message?: string,
  ) {
    super(message ?? `git ${op} failed: ${stderr}`);
    this.name = "GitError";
  }
}
