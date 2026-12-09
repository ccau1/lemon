import type { Settings } from "@lemon/shared";

/** Minimal ticket shape needed to provision an isolated working tree. */
export interface IsolationTicket {
  id: string;
  title: string;
}

export interface IsolationResult {
  dir: string;
  branch: string;
}

/**
 * Abstraction seam for per-ticket working-tree isolation.
 * `clone` ships first; `worktree` is a config-flip upgrade path (stubbed).
 */
export interface IsolationStrategy {
  create(ticket: IsolationTicket, settings: Settings): Promise<IsolationResult>;
  remove(dir: string): Promise<void>;
}
