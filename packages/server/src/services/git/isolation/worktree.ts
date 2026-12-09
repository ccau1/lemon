import type { Settings } from "@lemon/shared";
import type {
  IsolationResult,
  IsolationStrategy,
  IsolationTicket,
} from "./types.js";

/**
 * Worktree-based isolation stub. Schema-valid (`isolationMode: 'worktree'`)
 * so the strategy seam is proven; real `git worktree add` support lands in a
 * follow-up ticket.
 */
export class WorktreeIsolationStrategy implements IsolationStrategy {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async create(ticket: IsolationTicket, settings: Settings): Promise<IsolationResult> {
    throw new Error("worktree isolation not yet implemented");
  }

  async remove(dir: string): Promise<void> {
    throw new Error("worktree isolation not yet implemented");
  }
}
