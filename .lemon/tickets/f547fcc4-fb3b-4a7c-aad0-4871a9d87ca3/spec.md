# Clone Per Ticket & Pluggable Step Actions

## Overview

- Enable simultaneous tickets on same repo without change clashes. Today every ticket in a workspace shares single checkout at `Workspace.path` — parallel ticket runs (existing `p-queue` concurrency) mutate same working tree.
- Split workspace identity: workspace = Lemon data dir (tickets, settings, DB); repo = optional path. Workspace gains optional `repoPath` distinct from its data dir.
- If `repoPath` defined → build on top of that repo dir (current behavior, shared checkout).
- If `repoPath` undefined → per-ticket flow: temp clone, new branch from `main`, implement on branch, push branch, open PR, send PR link as notification.
- Deliver via new pluggable action system. Current actions = LLM-prompt-only message arrays (`actions.yaml` + `triggers` map, executed by `ActionRunQueue`). Extend to typed actions: `llm`, `shell`, `notification`, `git`, `ticket-control`.
- Actions attach to existing step lifecycle events (`preRun{Step}`, `postRun{Step}`, `preApprove{Step}`, `postApprove{Step}`, ticket/task lifecycle). A stage can trigger multiple actions; PR creation + notification = two chained post-step actions, keeping flow logic modular.
- Actions gain ticket-control capability: move ticket back to earlier stage/prior step with injected prompt (e.g. security verify fails → back to `plan` with "security is lacking XXX compliance coverage"; AI regenerates `plan.md`).

## In Scope

- **Workspace model change**
  - `Workspace` gains optional `repoPath` field; workspace `path` repurposed/kept as Lemon data root (tickets, settings, DB).
  - Settings key `clonePerTicket` (bool) + `cloneDir` (temp clone location, default `<dataDir>/clones/<ticketId>`), `baseBranch` (default `main`), `remote` (default `origin`).
  - CLI `workspace create` accepts `--repo <path>` optional; `config set` supports new keys.
- **Per-ticket git lifecycle** (new `GitService` in server)
  - Clone: `git clone` repo URL/path → temp dir per ticket; create branch `lemon/<ticketId>-<slug>` from `baseBranch`.
  - Implement step uses clone dir as LLM cwd and verify-command cwd (instead of `ws.path`) when clone mode active.
  - Commit + push branch after implement step passes verify.
  - PR creation via `gh` CLI (GitHub) as first-party action; PR URL stored on ticket and broadcast via WS.
- **Typed action system**
  - Action schema extended: `{ type: 'llm' | 'shell' | 'notification' | 'git' | 'ticket-control', ...typeSpecificConfig }`. Existing LLM-message actions remain valid (default `type: 'llm'`), no migration needed.
  - Shell action: run script/command with cwd = active repo dir (clone or `repoPath`); env vars injected (`LEMON_TICKET_ID`, `LEMON_STEP`, `LEMON_REPO_DIR`, `LEMON_BRANCH`).
  - Ticket-control action: targets = `{ move: 'back' | 'step', step?: <stepId>, prompt?: string }`; writes prompt into ticket thread/steering, sets ticket status to target step, re-queues.
  - Multiple actions per event stage, executed sequentially in declared order; failure policy per action: `fail | continue | stop` (default `stop` → ticket `error`).
- **Notification actions**
  - First-party providers: `teams` (incoming webhook), `email` (SMTP via env config), `webhook` (generic POST).
  - Config per action: provider, target (webhook URL / recipients), message template with placeholders (`{{ticket.title}}`, `{{pr.url}}`, `{{step}}`).
  - Pre-approval stage notifications: `preApprove{Step}` actions fire when ticket hits `awaiting_review`, notifying user to review/advance.
- **UI/CLI surface (minimal)**
  - Settings page: repo path field, clone-per-ticket toggle.
  - Ticket page: shows branch name + PR URL when present.
  - CLI: `ticket details` prints branch/PR fields.

## Out of Scope

- Git providers beyond GitHub `gh` CLI (GitLab/Bitbucket PR creation).
- Automatic PR merge, CI status polling, review-comment sync back to ticket.
- Worktree-based isolation (clone only; worktrees future optimization).
- Bidirectional external ticket sync (covered by integration-sync doc).
- Push notification to paired mobile devices (device registry exists; separate effort).
- Cleaning up temp clones (manual `lemon clean` command deferred; clones persist for inspection).
- Rich template engine — simple `{{key}}` substitution only.

## Technical Requirements

- **Workspace registry** (`config/workspace-registry.ts`): add optional `repoPath` to workspace record in `workspaces.json`; `create(name, dataPath, repoPath?)`. Backward compat: existing `path` (repo) records migrate — treat `path` as both data root and `repoPath` until edited.
- **Settings** (`packages/shared/src/schemas.ts` + `config/settings.ts`): add `repoPath?`, `clonePerTicket`, `cloneDir`, `baseBranch`, `remote` to `settingsSchema`. Must update `resolve()`, `mergeSettingsPartials()`, and `defaults()` — resolve builds object key-by-key, new keys dropped otherwise.
- **GitService** (new `services/git.ts`): shell out via `node:child_process` `exec` (pattern already used for verify commands; no `simple-git` dep). Operations: `clone`, `createBranch`, `commitAll`, `push`, `currentBranch`. Serialize git ops per ticket dir; clone failure → ticket `error` with stderr in `state.json` `errorMessage`.
- **Engine integration** (`services/workflow.ts`): introduce `resolveTicketCwd(workspaceId, ticket)` → clone dir when `clonePerTicket` && no `repoPath`, else `repoPath`/`ws.path`. All `ws.path` consumers (LLM cwd in `LlmService.chat/chatStream`, verify command cwd, context scanner root) route through it. Artifact dirs (`.lemon/tickets/<id>/`) stay in workspace data root, NOT clone — decouple artifact root from code cwd.
- **Ticket metadata**: store `branch`, `prUrl`, `clonePath` in ticket `state.json` (file-based, matches `.lemon/tickets/` file-first approach; no new DB columns needed). Surface via `GET /tickets/:id/details`.
- **Action schema**: extend `actionMessageSchema` usage — new discriminated union in `packages/shared/src/schemas.ts`; `actions.yaml` files (global/workspace/repo levels) accept both legacy message arrays and typed action objects. `ActionRunQueue.schedule()` branches per type: `llm` → existing path; `shell` → `exec` with env injection; `notification` → `NotificationService`; `git` → `GitService`; `ticket-control` → `WorkflowEngine.moveTicket()`.
- **Event hooks**: reuse existing `dispatchStepEvent()` call sites (`preRun/postRun/preApprove/postApprove` per step). Add firing of `preApprove{Step}` at `awaiting_review` transition if not already dispatched there. Multi-action stages: existing `triggers: Record<event, actionName[]>` ordering preserved; ticket `awaiting_actions` pause/resume machinery unchanged.
- **Ticket-control move**: `WorkflowEngine.moveTicket(ticketId, targetStep, prompt)` — validate target step earlier in workflow def; append prompt to ticket thread as user-role steering message; set status to target step; if ticket was `awaiting_actions`, complete linkage then re-queue target step. Security-verify pattern: `shell` or `llm` action exits non-zero / returns `{move:'back', step:'plan', prompt:...}` → engine rewinds; AI regen of `plan.md` uses injected prompt as additional context.
- **NotificationService** (new `services/notifications.ts`): providers as small modules — `teams` (POST Adaptive Card to webhook), `email` (SMTP via `nodemailer`, config from env/global config), `webhook` (generic JSON POST). Delivery failure logged in `action_runs` row; per-action failure policy applies.
- **PR action**: `git` action subtype `create-pr` — runs `gh pr create --base <baseBranch> --head <branch> --title <ticket.title> --body <implement.md summary>` in clone dir; parses PR URL from stdout; writes to ticket `state.json`; broadcast new WS event `ticket:pr_created { workspaceId, ticketId, prUrl }`.
- **Post-implement flow (clone mode)**: after implement step passes verify → enqueue configured `postRunImplement` actions, e.g. `[commit-push, create-pr, notify-teams]`. Auto-approve + no actions configured → branch still committed/pushed if `clonePerTicket` on; PR/notification opt-in via triggers.
- **Concurrency**: per-ticket clone dirs eliminate cross-ticket working-tree clashes; `parallelConcurrency` setting unchanged. Clone root `<dataDir>/clones/` excluded from any context scan.

## File Structure

```
packages/
├── shared/src/
│   ├── schemas.ts                # settingsSchema new keys; typed action union; notification config schemas
│   ├── types.ts                  # Workspace.repoPath; TicketState.branch/prUrl/clonePath
│   └── integration-events.ts     # ticket:pr_created event name
├── server/src/
│   ├── config/
│   │   ├── workspace-registry.ts # repoPath on workspace record + migration
│   │   └── settings.ts           # resolve/merge/defaults for new keys
│   ├── services/
│   │   ├── git.ts                # NEW: clone, branch, commit, push, create-pr
│   │   ├── notifications.ts      # NEW: teams/email/webhook providers
│   │   ├── workflow.ts           # resolveTicketCwd; moveTicket; post-implement git flow
│   │   ├── action-trigger.ts     # typed-action dispatch; ticket-control handling
│   │   └── action-run-queue.ts   # per-type execution branch in schedule()
│   └── routes/
│       ├── workflow.ts           # expose branch/prUrl in ticket details
│       └── config.ts             # new settings keys
├── cli/src/commands/
│   ├── workspace.ts              # create --repo <path>
│   └── ticket.ts                 # details prints branch/PR
└── web/src/
    ├── pages/SettingsPage.tsx    # repoPath field, clonePerTicket toggle
    └── pages/TicketPage.tsx      # branch + PR link display
docs/
└── architecture/
    ├── server.md                 # GitService, NotificationService, typed actions
    └── overview.md               # workspace data dir vs repoPath model
```

## Acceptance Criteria

- [ ] Workspace can be created with data dir only (no repo path); tickets, settings, DB all live under data dir
- [ ] Workspace with `repoPath` set behaves as today: LLM cwd, verify commands, context scan use that repo
- [ ] With `clonePerTicket: true` and no `repoPath`, starting implement on a ticket clones repo into `<dataDir>/clones/<ticketId>` and creates branch `lemon/<ticketId>-<slug>` from `main`
- [ ] Two tickets running concurrently in clone mode produce isolated working trees; no cross-ticket file clashes
- [ ] Implement step LLM calls and verify commands execute with clone dir as cwd
- [ ] After implement passes verify, branch is committed and pushed to remote
- [ ] `create-pr` action opens GitHub PR via `gh`, stores `prUrl` on ticket, broadcasts `ticket:pr_created`
- [ ] Actions support types `llm | shell | notification | git | ticket-control`; legacy LLM-message actions in existing `actions.yaml` files run unchanged
- [ ] A single event stage (e.g. `postRunImplement`) can trigger multiple actions executed in declared order
- [ ] Shell actions receive `LEMON_TICKET_ID`, `LEMON_STEP`, `LEMON_REPO_DIR`, `LEMON_BRANCH` env vars and run in active repo dir
- [ ] Notification action delivers Teams webhook message; email and generic webhook providers also functional; templates substitute `{{ticket.title}}`, `{{pr.url}}`, `{{step}}`
- [ ] Ticket entering `awaiting_review` fires configured `preApprove{Step}` notification actions
- [ ] `ticket-control` action can move ticket back to an earlier step with an injected prompt; target step re-runs with prompt in context (e.g. plan regenerated citing "security is lacking XXX compliance coverage")
- [ ] Action failure respects per-action policy (`fail | continue | stop`); `stop` sets ticket `error` with message in `state.json`
- [ ] `GET /tickets/:id/details` returns `branch`, `prUrl`, `clonePath` when present; CLI `ticket details` and web ticket page display them
- [ ] Existing workspaces (no `repoPath` field) continue working without config changes
- [ ] Docs updated: `docs/architecture/server.md`, `docs/architecture/overview.md` reflect data-dir/repoPath split, GitService, NotificationService, typed actions