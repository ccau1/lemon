# Clone Per Ticket & Pluggable Step Actions

## Overview

Split workspace identity into two concerns: workspace = Lemon data root (tickets, settings, DB, artifacts) and repo = optional working tree. With `repoPath` set, behavior matches today (shared checkout). Without it, each ticket gets isolated temp clone + branch `lemon/<ticketId>-<slug>`, committed and pushed after implement passes verify, then PR + notification via chained post-step actions.

Deliver isolation via new typed action system. Today actions = LLM prompt-message arrays (`actions.yaml` → `ActionRunQueue.schedule()` → `llm.chat`). Extend to discriminated union: `llm | shell | notification | git | ticket-control`. Actions bind to existing lifecycle events (`preRun*/postRun*/preApprove*/postApprove*`) through existing `triggers` map; multi-action stages run sequentially with per-action persisted state so crash recovery resumes mid-stage. Ticket-control actions rewind ticket to earlier step with injected steering prompt (e.g. security gate → back to `plan`).

Key seam: `WorkflowEngine` resolves `ws.path` as cwd at ~50 sites (LLM calls, verify `exec`, context scan, action queue). Introduce single `resolveTicketCwd()` and route all code-cwd consumers through it; artifact root (`.lemon/tickets/<id>/`) stays on workspace data dir.

Scale built in from start: isolation abstracted behind `isolationMode: 'clone' | 'worktree'` (clone ships first; worktree = near-zero disk cost upgrade path via config flip), clone concurrency cap + clone cache/shallow-clone to keep large-monorepo clone cost bounded, TTL-based clone janitor + `action_runs` retention to prevent unbounded disk/DB growth, notification retry with backoff, and action lifecycle WS events for observability.

New code organized into domain folders rather than flat service files: `services/actions/` (dispatcher + per-type executors), `services/notifications/` (core + provider modules), `services/git/` (service + isolation strategies + PR wrapper), `services/maintenance/` (janitor). Action schemas live in dedicated `schemas/actions.ts`, re-exported from `schemas.ts`. Keeps per-type modules small and single-responsibility — new action types or providers = one new file, no god-files.

UX treated as first-class: action chains rendered as live steppers on ticket page, PR creation surfaced via toast + one-click open + branch copy, ticket-control rewinds explained via timeline entries, error states get inline message + Retry CTA, isolation mode visible as badge, settings guarded against misconfiguration, notification templates previewable before first real send.

## Key Files / Changes

```
packages/
├── shared/src/
│   ├── schemas/
│   │   └── actions.ts            # NEW: stepActionSchema discriminated union (llm|shell|notification|git|
│   │                             #      ticket-control), trigger stage-object schema, action ctx types
│   ├── schemas.ts                # MOD: settingsSchema + repoPath/clonePerTicket/cloneDir/baseBranch/remote/
│   │                             #      isolationMode/cloneCacheDir/maxConcurrentClones/cloneRetentionDays/
│   │                             #      autoCleanClone/shallowClone; re-export schemas/actions.ts
│   ├── types.ts                  # MOD: Workspace.repoPath?; Ticket.branch/prUrl/clonePath?
│   └── integration-events.ts     # MOD: ticket:pr_created, action:started, action:completed, action:failed,
│                                 #      ticket:moved_back (payload includes prompt for timeline display)
├── server/src/
│   ├── config/
│   │   ├── workspace-registry.ts # MOD: repoPath on record; create(name, dataPath, repoPath?); legacy migration
│   │   └── settings.ts           # MOD: resolve/merge/defaults for new keys; parse typed actions from actions.yaml
│   ├── services/
│   │   ├── actions/              # NEW: typed action domain
│   │   │   ├── index.ts          #      dispatcher — type → executor registry; used by ActionRunQueue
│   │   │   ├── types.ts          #      ActionExecutor interface, ActionContext, ActionResult
│   │   │   ├── llm.ts            #      llm executor (extracted existing path)
│   │   │   ├── shell.ts          #      shell executor — exec + LEMON_* env injection
│   │   │   ├── notification.ts   #      notification executor — template render → NotificationService
│   │   │   ├── git.ts            #      git executor — commit-push / create-pr ops
│   │   │   └── ticket-control.ts #      ticket-control executor — WorkflowEngine.moveTicket; emits
│   │   │                         #      ticket:moved_back with prompt for timeline
│   │   ├── notifications/        # NEW: notification domain
│   │   │   ├── index.ts          #      NotificationService — retry w/ backoff, {{key}} templating
│   │   │   └── providers/
│   │   │       ├── teams.ts      #      Teams Adaptive Card webhook
│   │   │       ├── email.ts      #      SMTP via nodemailer (lazy-imported)
│   │   │       └── webhook.ts    #      generic JSON POST
│   │   ├── git/                  # NEW: git domain
│   │   │   ├── service.ts        #      GitService public API — ensureIsolation, removeIsolation,
│   │   │   │                     #      commitAll, push, currentBranch; concurrency cap; per-dir serialization
│   │   │   ├── isolation/
│   │   │   │   ├── types.ts      #      IsolationStrategy interface
│   │   │   │   ├── clone.ts      #      clone strategy — plain/reference-cache/shallow variants
│   │   │   │   └── worktree.ts   #      worktree strategy stub (schema-valid, throws until follow-up)
│   │   │   └── pr.ts             #      gh CLI wrapper — createPr, existing-PR detection
│   │   ├── maintenance/          # NEW: periodic jobs domain
│   │   │   └── janitor.ts        #      TTL clone sweep + action_runs pruning
│   │   ├── workflow.ts           # MOD: resolveTicketCwd(); isolation bootstrap before implement; post-verify
│   │   │                         #      commit/push; moveTicket() + ticket:moved_back broadcast;
│   │   │                         #      preApprove dispatch at awaiting_review
│   │   ├── action-trigger.ts     # MOD: typed-action ctx (branch, prUrl, repoDir) into linkage/run rows
│   │   ├── action-run-queue.ts   # MOD: delegate execution to actions/ dispatcher; failure policy; per-action
│   │   │                         #      persisted stage state; stage timeoutMs; action lifecycle WS broadcasts
│   │   └── file-sync.ts          # MOD: TicketState gains branch/prUrl/clonePath in .lmstate
│   ├── db/schema.ts              # MOD: action_runs gains actionType, errorMessage, stageIndex, stageTotal
│   │                             #      columns (migration)
│   └── routes/
│       ├── workflow.ts           # MOD: details endpoint returns branch/prUrl/clonePath + action run history
│       └── config.ts             # MOD: new settings keys accepted; POST /config/validate-notification
│                                 #      (template preview/test-send)
├── cli/src/commands/
│   ├── workspace.ts              # MOD: create --repo <path>
│   └── ticket.ts                 # MOD: details prints branch/PR
└── web/src/
    ├── pages/SettingsPage.tsx    # MOD: repoPath field, clonePerTicket toggle, isolationMode selector,
    │                             #      scalability settings; clone-source guard warning; notification
    │                             #      template live preview; typed action editor (minimal)
    ├── containers/TicketContainer.tsx  # MOD: action-chain stepper (live states); PR toast + open button +
    │                             #      branch copy; timeline rewind entries; inline errorMessage + Retry CTA;
    │                             #      isolation-mode badge; expandable action-run history
    └── components/
        ├── ActionChainStepper.tsx      # NEW: ordered action list per stage with live pending/running/done/failed
        └── NotificationTemplatePreview.tsx # NEW: renders {{...}} template against sample data
docs/architecture/
├── actions.md                    # NEW: typed action system — schema, executors, triggers, failure policies, recovery
├── server.md                     # MOD: GitService, NotificationService, janitor, isolation modes, folder layout
└── overview.md                   # MOD: data-dir vs repoPath model
```

## Step-by-step Implementation

### 1. Shared schemas & types
1. `types.ts`: `Workspace` += `repoPath?: string`; `Ticket` += `branch?: string`, `prUrl?: string`, `clonePath?: string`.
2. `schemas/actions.ts` (NEW): all action-related schemas in one module:
   - `stepActionSchema` discriminated union on `type`:
     - `llm`: `{ messages: ActionMessage[] }` (legacy message arrays parse as this).
     - `shell`: `{ command: string, timeoutMs?, onFailure?: 'stop'|'continue'|'fail' }`.
     - `notification`: `{ provider: 'teams'|'email'|'webhook', target: string, template: string, retries?: number, onFailure? }`.
     - `git`: `{ op: 'commit-push'|'create-pr', onFailure? }`.
     - `ticket-control`: `{ move: 'back'|'step', step?: string, prompt?: string, onFailure? }`.
   - Stage-level: `triggerStageSchema` — `triggers` values accept `{ actions: string[], timeoutMs?: number }` object alongside legacy bare arrays.
   - `ActionContext` / `ActionResult` shared types (reused by server executors).
3. `schemas.ts`:
   - `settingsSchema` += `repoPath` (string, optional), `clonePerTicket` (bool, default false), `cloneDir` (string, optional), `baseBranch` (string, default `"main"`), `remote` (string, default `"origin"`).
   - Scalability keys: `isolationMode` (`'clone' | 'worktree'`, default `'clone'`; worktree reserved — schema now, implementation later), `shallowClone` (bool, default false), `cloneCacheDir` (string, optional), `maxConcurrentClones` (number, default 2), `cloneRetentionDays` (number, default 7), `autoCleanClone` (bool, default false).
   - `actions` record value becomes `z.union([z.array(actionMessageSchema), z.array(stepActionSchema)])`; loader normalizes legacy arrays → `type:'llm'`.
   - Re-export everything from `schemas/actions.ts` so existing import paths keep working.
4. `integration-events.ts`: add `ticket:pr_created`, `action:started`, `action:completed`, `action:failed` (payloads: `{ workspaceId, ticketId, actionName, actionType, stage, error? }`), and `ticket:moved_back` (payload: `{ workspaceId, ticketId, fromStep, toStep, prompt }` — prompt drives timeline entry text).

### 2. Config layer
- `workspace-registry.ts`: record schema += `repoPath?`; `create(name, dataPath, repoPath?)`. Migration on read: record without `repoPath` field and whose `path` contains `.git` → treat as legacy, set `repoPath = path` in-memory (no file rewrite until next `update`).
- `settings.ts`: add all new keys (isolation + scalability) to `resolve()` (key-by-key build — must add explicitly or dropped), `mergeSettingsPartials()`, `defaults()`. `readWorkspace`/repo-level actions.yaml parsing: accept typed objects + stage-object trigger values; normalize legacy.

### 3. GitService (`services/git/`, NEW)
- Shell out via `node:child_process` `exec` promisified (matches verify-command pattern; no `simple-git`).
- **Structure:**
  - `service.ts`: public `GitService` — `ensureIsolation(ticket) → { dir, branch }`, `removeIsolation(dir)`, `commitAll`, `push`, `currentBranch`; delegates isolation to strategy module per `settings.isolationMode`; owns concurrency cap (`p-queue`, `concurrency: maxConcurrentClones`) + per-dir serialization map (`dir → Promise` chain).
  - `isolation/types.ts`: `IsolationStrategy { create(ticket, settings) → { dir, branch }, remove(dir) }`.
  - `isolation/clone.ts`: clone strategy, variants by settings:
    - `cloneCacheDir` set → maintain one reference repo per remote (`git clone --bare <src> <cacheDir>/<hash>`); per-ticket clones use `git clone --reference <cache> <src> <dest>` (cheap object reuse, still independent working tree); reference failure → fall back to plain clone.
    - `shallowClone: true` → `git clone --depth 1 --branch <baseBranch>`; on push, lazily `git fetch --unshallow` first (push from shallow unsupported).
    - Neither → plain `git clone`.
    - Source resolution: `settings.repoPath ?? workspace.repoPath` treated as clone source URL/path when `clonePerTicket` on. Document: `clonePerTicket: true` + `repoPath` set → repoPath is clone source, not cwd.
    - Branch creation: `git fetch` then `git checkout -b lemon/<ticketId>-<slug> origin/<baseBranch>`.
  - `isolation/worktree.ts`: stub implementing `IsolationStrategy` via `git worktree add` against cached repo — schema-valid, throws "not yet implemented" until follow-up ticket; proves abstraction seam.
  - `pr.ts`: `createPr(dir, {base, head, title, body})` — `gh pr create ...`; parse PR URL from stdout; detect "already exists" → `gh pr view` to fetch existing URL (idempotent for crash recovery); throw with stderr otherwise.
- `commitAll(dir, message)` — `git add -A && git commit -m <msg>`; no-op if clean tree. `push(dir, remote, branch)` — unshallow if needed, then `git push -u <remote> <branch>`.
- `removeIsolation(dir)` — delegates to strategy (`rm -rf` clone / `git worktree remove`); safe only for dirs under `cloneDir` root (guard check).
- Errors: throw typed `GitError { op, stderr }`; caller writes `errorMessage` into `.lmstate` + ticket `state=error`.

### 4. NotificationService (`services/notifications/`, NEW)
- `index.ts`: `send(provider, target, renderedTemplate, ctx, retries)`:
  - Retry with backoff: default 3 attempts, exponential (500ms, 2s, 8s); retry only transient failures (network error, 5xx, 429); 4xx fails immediately. `retries` per-action override. Final failure → throw; ActionRunQueue records in `action_runs` and applies failure policy.
  - Templating: simple `{{path.to.value}}` regex substitution against ctx `{ ticket, step, pr, branch, workspace }`. No template engine.
  - Provider dispatch: lazy `import()` per provider module — teams/webhook work without nodemailer installed/configured.
- `providers/teams.ts`: POST Adaptive Card JSON to webhook URL via `fetch`. Card includes deep-link action button to ticket page (`<webBaseUrl>/workspaces/<wsId>/tickets/<ticketId>`) so `preApprove*` notifications land user directly on review CTA.
- `providers/email.ts`: `nodemailer` SMTP; config from global config keys (`smtp.host/port/user/pass`) — add nodemailer dep to server package. Email body includes same ticket deep-link.
- `providers/webhook.ts`: generic JSON POST `{ event, ticket, step, ticketUrl, ... }` — `ticketUrl` included for consumers that render links.

### 5. Engine integration (`workflow.ts`)
1. `resolveTicketCwd(workspaceId, ticket)` private helper:
   ```
   settings.clonePerTicket && !legacyRepoMode
     → state.clonePath ?? <dataDir>/clones/<ticketId>
     : workspace.repoPath ?? ws.path
   ```
   Artifact root stays `ws.path` (`.lemon/tickets/<id>/`) — untouched.
2. Route all cwd consumers through it: `llm.chat/chatStream` calls (lines ~644, 1329, 1406, 1446, 1723), verify `exec` cwd (~1170), `scanWorkspaceContext` root, and pass resolved dir into `ActionRunQueue.enqueue`.
3. Isolation bootstrap in `processImplement` (or step entry): if clone mode && no `clonePath` in `.lmstate` → `GitService.ensureIsolation(ticket)` (gated by clone concurrency queue) → persist `clonePath`/`branch` to `.lmstate`. Failure → `state=error`, `errorMessage=stderr`.
4. Post-verify: after implement verify passes, if clone mode → `commitAll` + `push` (built-in, not action — guarantees branch exists before any `create-pr` action runs). Then existing `dispatchStepEvent('postRunImplement')` fires configured actions (`create-pr`, `notify-teams`, …). If `autoCleanClone: true` and `create-pr` action succeeded → `GitService.removeIsolation(clonePath)`, clear `clonePath` from `.lmstate` (branch/PR persist remotely).
5. `moveTicket(workspaceId, ticketId, targetStep, prompt)`:
   - Validate target step earlier than current in workflow def.
   - Append prompt as user-role steering message to ticket thread (existing thread/steering machinery in `.lmstate`).
   - Set `status` to target step, `state=queued`; if `awaiting_actions`, complete linkage rows first, then re-queue.
   - Broadcast `ticket:moved_back { fromStep, toStep, prompt }` — web client renders persistent timeline entry ("Moved back to plan — security is lacking XXX compliance coverage") so rewind cause visible, not silent.
6. `preApprove{Step}`: verify `dispatchStepEvent` fires at `awaiting_review` transition (~line 419); add if missing so notification actions can trigger pre-approval.

### 6. Typed action execution (`services/actions/`, `action-run-queue.ts`, `action-trigger.ts`)
1. `action_runs` table += `actionType` (text), `errorMessage` (text), `stageIndex` (int), `stageTotal` (int) — additive migration in `db/schema.ts`. Composite stage = N rows sharing a stage group id; per-action persisted state enables mid-stage resume.
2. **Actions domain** (`services/actions/`):
   - `types.ts`: `ActionExecutor { execute(action, ctx: ActionContext) → Promise<ActionResult> }`; `ActionContext` = `{ workspaceId, ticket, step, repoDir, branch, services }`.
   - `index.ts`: registry `Map<actionType, ActionExecutor>` + `dispatch(action, ctx)`; ActionRunQueue calls dispatcher instead of branching internally.
   - `llm.ts`: existing LLM path extracted unchanged (message array → `llm.chat`).
   - `shell.ts`: `exec(command, { cwd: ctx.repoDir, timeout, env: { ...process.env, LEMON_TICKET_ID, LEMON_STEP, LEMON_REPO_DIR, LEMON_BRANCH } })`; non-zero exit = failure.
   - `notification.ts`: render template with ctx (ticket title, `pr.url`, step, branch) → `NotificationService.send` (with retry).
   - `git.ts`: `commit-push` / `create-pr` via GitService; `create-pr` writes `prUrl` to `.lmstate`, broadcasts `ticket:pr_created`.
   - `ticket-control.ts`: `WorkflowEngine.moveTicket(...)`; signals queue to skip `resumeTicket` for this run (moveTicket re-queues).
3. **Lifecycle events:** dispatcher broadcasts `action:started` before execution, `action:completed` / `action:failed` after — feeds live UI stepper on ticket page.
4. **Stage timeout:** stage-level `timeoutMs` (from trigger object) enforced around whole action chain; breach → current action aborted (kill child process), stage fails per first action's failure policy.
5. Failure policy per action: `stop` (default) → ticket `state=error`; `continue` → mark run error, proceed next action; `fail` → run error + ticket `status=error` but no state change. Linkage completion logic in `onActionRunComplete` respects policy.
6. **Ordering + crash recovery:** multi-action stages execute sequentially inside one scheduled stage group, each action's run row updated (`running` → `done`/`error`) as it completes. On server restart, `recover()` scans stage groups: rows `done` skipped, resumes from first non-done action — no full-stage re-run. Legacy `llm` stages recover via existing path.

### 7. Clone janitor + retention (`services/maintenance/janitor.ts`, NEW)
- Periodic sweep (interval timer, e.g. hourly, started with server):
  1. **Clone TTL:** scan `cloneDir`; for each `<ticketId>` dir, load ticket `.lmstate`; if ticket `status=done`/`closed` (or ticket deleted) and clone mtime older than `cloneRetentionDays` → `GitService.removeIsolation`. Never touch active-ticket clones. Also prune reference-cache entries unused beyond retention.
  2. **`action_runs` pruning:** delete rows older than `cloneRetentionDays` (reuse setting, or `actionRunRetentionDays` if separate key preferred — default reuse) per workspace DB.
- Manual trigger via `POST /workspaces/:id/clean` (small addition; gives CLI `lemon clean` a hook later).
- All removals logged; failures non-fatal (retry next sweep). Folder leaves room for future periodic jobs (e.g. token refresh, stats rollup).

### 8. Routes, CLI, Web
- `routes/workflow.ts`: `GET /tickets/:id/details` merges `.lmstate` `branch/prUrl/clonePath` into response, plus recent `action_runs` rows for the ticket (feeds expandable history + stepper initial state on page load).
- `routes/config.ts`: `POST /config/validate-notification` — accepts `{ provider, target, template }`, renders against sample ctx, optionally test-sends; returns rendered output or error. Powers settings live preview + test button.
- CLI `workspace.ts`: `create <name> --path <dataPath> [--repo <repoPath>]`.
- CLI `ticket.ts`: `details` prints `branch`, `prUrl` when present.

### 9. Web UX (`TicketContainer.tsx`, `SettingsPage.tsx`, new components)
1. **`ActionChainStepper.tsx` (NEW):** ordered action list per active stage; each row = action name + type icon + state (pending gray / running spinner / done check / failed cross with `errorMessage` inline). Live-updated from `action:started/completed/failed` WS events; initial state hydrated from `details` endpoint run history. User sees exactly where chain stuck without DB digging.
2. **PR moment:** `ticket:pr_created` → toast ("PR created for <ticket title>") + persistent "Open PR" button on ticket header (opens externally). Branch name rendered as badge with copy-to-clipboard affordance. Never buried in JSON details.
3. **Rewind timeline entries:** `ticket:moved_back` → persistent timeline entry on ticket: "Moved back to plan — <prompt>". Rewind cause explicit; plan regeneration not mistaken for bug.
4. **Error recovery CTA:** ticket `state=error` → inline `errorMessage` banner + "Retry" button (calls existing re-queue endpoint for current step). No dead-end error states.
5. **Isolation-mode badge:** ticket header + workspace card show "Shared repo" / "Isolated clone" / "Worktree" derived from resolved settings + `clonePath` presence. Parallel-ticket users see isolation at a glance.
6. **Awaiting-review CTA:** ticket card/page at `awaiting_review` shows prominent Approve / Send-back buttons (deep-link target from notification actions).
7. **Expandable action history:** past `action_runs` collapsed under ticket timeline — name, type, duration, status, errorMessage on expand. Auditability without clutter.
8. **`SettingsPage.tsx`:**
   - General tab: repo path input, clone-per-ticket toggle, isolation mode selector, baseBranch/remote, maxConcurrentClones, cloneRetentionDays, autoCleanClone.
   - **Clone-source guard:** when `clonePerTicket` enabled and no clone source resolvable (no repoPath at any level), show inline warning in Settings + banner on workspace page — fail-fast visibility instead of silent error at implement time.
   - Actions tab: minimal type selector (prompt editor for `llm`; textarea for shell command; provider/target/template for notification) + **`NotificationTemplatePreview.tsx`** — live-renders template against sample data (`{{ticket.title}}`, `{{pr.url}}`, `{{step}}`) with optional test-send via `POST /config/validate-notification`. Broken templates caught before first real notification.
9. `useWebSocket` handling: subscribe `ticket:pr_created`, `ticket:moved_back`, `action:started/completed/failed`; route to stepper state, timeline, toast.

### 10. Docs
- `docs/architecture/actions.md` (NEW): typed action system reference — discriminated union schema, per-type executors, trigger events, stage objects + timeout, failure policies, crash recovery, ticket-control semantics, how to add new action type (one executor file + registry entry).
- `docs/architecture/server.md`: services folder layout (actions/, notifications/, git/, maintenance/), GitService (isolation modes, cache, concurrency cap), NotificationService (retry), `resolveTicketCwd`, janitor.
- `docs/architecture/overview.md`: data-dir vs repoPath split, clone-per-ticket flow diagram, scalability settings.
- `docs/api/websocket.md`: `ticket:pr_created`, `ticket:moved_back`, `action:*` events.

## Testing Strategy

- **Unit (server, vitest):**
  - `settings.ts`: resolve/merge/defaults include all new keys (incl. scalability); legacy actions.yaml arrays normalize to `type:'llm'`; stage-object trigger values parse.
  - `schemas/actions.ts`: discriminated union accepts all five types; rejects unknown type; re-export from `schemas.ts` intact.
  - `workspace-registry.ts`: legacy record without `repoPath` reads as `repoPath=path`; round-trip create with repoPath.
  - Template substitution: `{{ticket.title}}`, `{{pr.url}}`, `{{step}}`; missing key → empty string, no throw.
  - Notification retry: mock fetch failing 2× then succeeding → delivered; 4xx → immediate fail, no retry; backoff timing verified with fake timers.
  - Actions dispatcher: registry routes each type to correct executor; unknown type → descriptive error.
  - `POST /config/validate-notification`: valid template → rendered output; malformed → descriptive error; test-send path mocked.
- **GitService integration (temp dirs, real git):**
  - Clone local bare repo fixture → branch created from `baseBranch`; commitAll no-op on clean tree; push to local bare remote; two clones in parallel → isolated trees, no clash.
  - Reference-cache mode: second clone completes and shares objects (`git count-objects` comparison); shallow mode: clone depth 1, push triggers unshallow then succeeds.
  - Concurrency cap: `maxConcurrentClones=1`, fire 3 clones → serialized (assert via mock exec call order).
  - `pr.ts`: mock `gh` via PATH stub script; verify arg construction + URL parse; "already exists" path returns existing PR URL.
  - Worktree stub: strategy selectable via settings, throws "not yet implemented".
- **Action queue:**
  - shell action receives `LEMON_*` env vars, correct cwd; non-zero exit + `stop` → ticket error; `continue` → next action runs.
  - Multi-action stage: kill server mid-stage (mark first action done, second running) → `recover()` resumes at second action, first not re-run.
  - Stage timeout: shell action sleeping past stage `timeoutMs` → aborted, failure policy applied.
  - ticket-control: ticket at `implement` moved back to `plan` with prompt; steering message present in thread; target step re-queued; `ticket:moved_back` broadcast carries prompt.
  - Lifecycle events: `action:started/completed/failed` broadcast with correct payloads.
- **Janitor:**
  - Fixture clones with old mtime + done ticket → removed; active ticket clone → kept; stale reference-cache entries pruned; old `action_runs` rows pruned, recent kept.
- **Web UX (component tests / manual):**
  - Stepper: replay WS event sequence → rows transition pending → running → done/failed; failed row shows errorMessage; page reload hydrates state from details endpoint.
  - PR toast + Open PR button render on `ticket:pr_created`; branch badge copy-to-clipboard works.
  - Rewind timeline entry appears with prompt text on `ticket:moved_back`.
  - Error state shows banner + Retry triggers re-queue call.
  - Settings guard warning appears when clonePerTicket on + no source; template preview renders substitutions.
- **End-to-end (manual/local):**
  - Workspace with data dir only + `clonePerTicket: true`; run two tickets concurrently; verify separate `<dataDir>/clones/<id>` dirs, branches pushed to test remote, PR URLs on tickets, Teams webhook received with working ticket deep-link (use webhook.site or local echo server).
  - Ticket at `awaiting_review` fires `preApprove*` notification; deep-link lands on ticket page with Approve CTA visible.
  - Security-gate shell action exits 1 with `ticket-control` back-to-plan; plan.md regenerated citing injected prompt; timeline shows rewind entry.
  - `autoCleanClone: true` → clone dir removed after PR created; branch + PR link intact on ticket.
- **Regression:** existing workspace (no repoPath, no clonePerTicket) — full spec→done flow unchanged; legacy actions.yaml runs unchanged.

## Risks and Considerations

- **cwd seam breadth:** `ws.path` referenced ~50 sites in `workflow.ts` + `action-run-queue.ts`. Miss one → cross-ticket clash persists. Mitigate: centralize via `resolveTicketCwd`, grep-audit all `workspaces.get(` / `.path` uses post-change.
- **Artifact vs code dir split:** `.lemon/tickets/` must never land in clone (would get committed). Keep artifact root on `ws.path`; add clone root `<dataDir>/clones/` to context-scanner exclude list.
- **Clone source ambiguity:** clone mode needs a source URL/path. Resolution order must be explicit and documented (`repoPath` doubles as clone source when `clonePerTicket` on); settings guard warning surfaces misconfiguration before implement-time failure.
- **Disk/IO blowup on monorepos:** mitigated by `maxConcurrentClones` cap + reference cache + shallow option, but default plain full clones still heavy. Document recommended settings for large repos; worktree mode (stubbed behind `IsolationStrategy`) is the long-term cheap-isolation answer.
- **Reference cache staleness/corruption:** shared object store means cache corruption affects all clones. Janitor prunes cache entries unused beyond retention; `git clone --reference` failure → fall back to plain clone.
- **Legacy migration:** existing workspaces have repo at `path`. In-memory `repoPath=path` shim avoids forced file rewrite; ensure `update()` writes new field so shim is one-shot.
- **settings resolve drops unknown keys:** resolve builds object key-by-key — forgetting to add new keys there silently discards user config. Covered by unit test.
- **SQLite migration:** `action_runs` new columns must be additive (`ALTER TABLE ... ADD COLUMN` with defaults) for existing per-workspace DBs; `recover()` must tolerate old rows with null `actionType` (treat as `llm`).
- **Stage recovery correctness:** per-action resume must be idempotent-safe — re-running a partially-failed `create-pr` after crash could double-create PR. `pr.ts` catches "already exists" and parses existing URL instead of failing.
- **Stepper state consistency:** WS events are fire-and-forget — client missing events (disconnect) shows stale stepper. Mitigate: hydrate from `details` endpoint on mount + resync on WS reconnect.
- **Ticket deep-links:** notification links assume reachable web URL; headless/CLI-only deployments have no web base — make `webBaseUrl` a settings key, omit link when unset.
- **`gh` CLI dependency:** `create-pr` requires `gh` installed + authed; check at action start, fail with actionable message. Out-of-scope providers (GitLab) documented.
- **Ordering guarantee:** sequential multi-action stages must not rely on PQueue fairness; chain execution explicitly so `commit-push` precedes `create-pr` precedes notify.
- **Ticket-control loops:** action moving ticket back could loop forever (verify keeps failing). Add rewind counter in `.lmstate`; cap (e.g. 3) → ticket `error` with message; rewind entries in timeline make loops diagnosable.
- **Email dep:** nodemailer adds dependency; provider modules lazy-imported via `notifications/index.ts` dispatcher so teams/webhook work without SMTP config.
- **Folder refactor churn:** new domain folders (`actions/`, `notifications/`, `git/`, `maintenance/`) vs existing flat `services/` convention — keep existing untouched files flat; only new domains get folders. Document layout in `server.md` so convention is discoverable.
- **Janitor safety:** deletion guarded to `cloneDir` root + ticket-terminal-state check only; never follows symlinks out of clone root; janitor interval + retention configurable so conservative defaults possible.
- **Destructive git safety:** GitService never runs `reset --hard`/`checkout` on user repo — only inside ticket-owned clone dirs; AGENTS.md destructive-git rule respected.