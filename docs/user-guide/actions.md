# Actions

Actions are the modular automation units of Lemon. An **action** is a named sequence of LLM messages (prompt) that runs when a workflow **event** fires. **Triggers** bind actions to events at global, workspace, or ticket level.

## Concepts

| Term | Meaning |
|------|---------|
| Action | Named list of messages (`system` / `user` / `assistant`) executed as one LLM call. Defined in `actions` config. |
| Event | A named moment in the workflow lifecycle, e.g. `postRunPlan`, `ticketQuestion`. |
| Trigger | Binding `event → [action names]`. Defined in `triggers` config. |
| Action run | One execution of an action. Stored in `action_runs` with status and response. |
| Linkage | `event_action_linkages` row connecting an event on a ticket to an action run. Drives pause/resume. |

## Where actions and triggers live

Same level-merging as all Lemon config — higher level wins per key:

```
~/.lemon/config.yaml                     # app level: actions + triggers
~/.lemon/workspaces/<id>/actions.yaml    # workspace: actions
~/.lemon/workspaces/<id>/config.yaml     # workspace: triggers
<repo>/.lemon/actions.yaml               # repo overrides: actions
<repo>/.lemon/workspace.yaml             # repo overrides: triggers
```

### Defining an action

```yaml
# ~/.lemon/config.yaml
actions:
  security-checklist:
    - role: system
      content: You are a security auditor. Review the ticket context and output a concise checklist.
    - role: user
      content: Produce the security checklist for this ticket.
  notify-manager:
    - role: system
      content: You draft short stakeholder updates. One paragraph, plain language, no jargon.
    - role: user
      content: Summarize the current ticket state for the engineering manager.
```

An action with the same name at a higher level **replaces** the lower-level definition (same merge semantics as workflows). Define once at app level, specialize per workspace or repo.

### Binding a trigger

```yaml
# ~/.lemon/workspaces/<id>/config.yaml
triggers:
  postRunPlan:
    - security-checklist
  ticketQuestion:
    - notify-manager
```

Ticket-level overrides live in the ticket's `.conf` file and are editable via `PATCH /tickets/:id` (`triggers` field) or the ticket's **workflow** tab in the UI. Ticket triggers are additive on top of settings triggers for the same event.

## Lifecycle

```
workflow event fires
  │
  ├─ EventDispatcher → external integrations (Jira, Shortcut), async, never blocks
  │
  └─ ActionTriggerService
        resolves triggers (settings + ticket conf)
        │
        ├─ no actions bound → pipeline continues
        │
        └─ for each bound action:
              create action_run (pending) + linkage (pending)
              ticket pauses → state: awaiting_actions, resumeTarget recorded
                    │
                    ▼
              ActionRunQueue (concurrency = parallelConcurrency)
              runs the action's messages through the resolved LLM
              stores response text on the run
                    │
                    ▼
              linkage marked done | error
              all linkages done → resumeTicket (continues at resumeTarget)
              any linkage error → ticket status: error
```

Notes:

- `ticketQuestion` and `ticketVerifyIncomplete` are **fire-and-forget**: actions run, but the ticket's `awaiting_input` pause is independent and the action outcome does not resume it. Use them for notifications.
- On server restart, pending/running action runs are retried automatically; tickets stuck at `awaiting_actions` resume once linkages settle.
- Action responses are stored and visible via the API — actions are how you attach generated artifacts (checklists, summaries, release notes) to pipeline stages.

## Event reference

Per-step events fire for every builtin step (`Spec`, `Plan`, `Tasks`, `Implement`, `Done`) and computed names for custom workflow steps (`preRunReview`, etc.):

| Event | Fires | Payload extras |
|-------|-------|----------------|
| `preRun<Step>` | Before generation (even if artifact will be skipped) | — |
| `postRun<Step>` | After successful generation | — |
| `preApprove<Step>` | Before advancing (auto or manual approve) | — |
| `postApprove<Step>` | After advancing | `newStep` |
| `taskPreRun` / `taskPostRun` | Around each implement task | `taskId`, `result` |
| `taskError` | Task failed | `taskId`, `error` |
| `ticketCreated` / `ticketQueued` / `ticketRunning` | State transitions | — |
| `ticketAdvanced` / `ticketApproved` | Step advanced / approved | `newStep` |
| `ticketAwaitingReview` | Hit review gate | — |
| `ticketRejected` / `ticketBacked` / `ticketUpdated` | Manual ops | — |
| `ticketError` | Any pipeline error | `error` |
| `ticketBatchStarted` | Batch run queued | `count` |
| `ticketQuestion` | Agent needs human input | `count` (fire-and-forget) |
| `ticketVerifyIncomplete` | Verify loop exhausted budget | `failedConcerns` (fire-and-forget) |

Payload always includes `workspaceId`, `ticketId`, `step`. `taskUpdated` is broadcast to UI but not dispatched to actions today; `preApproveDone`/`postApproveDone` exist in the enum but never fire (use `postApproveImplement` with `newStep: done` or `postRunDone` instead).

## API

- `GET /actions` — merged actions across all levels.
- `POST /actions/run` — run an action ad hoc: `{ workspaceId, actionName, ticketId?, modelId? }`. Returns the run id; poll `GET /actions/runs`.
- `GET /actions/runs` — recent runs (status, response).
- `GET /tickets/:id/action-linkages` — linkages + their runs for a ticket.
- Write actions/triggers via the config files above or the Settings UI.

## Creating and sharing modularized actions

Actions are deliberately plain YAML — a "module" is just a named block:

1. **Author once at app level** (`~/.lemon/config.yaml` → `actions`), so every workspace inherits it.
2. **Override per workspace/repo** by redefining the same name in `workspaces/<id>/actions.yaml` or `<repo>/.lemon/actions.yaml`.
3. **Share between machines/teams**: copy the action block (and matching trigger binding) between config files — no packaging system involved. Committing `<repo>/.lemon/actions.yaml` to the repo shares it with everyone who opens that workspace.

Guidelines:

- Keep one action = one responsibility (checklist, summary, notification text) and compose via multiple triggers on the same event; runs execute concurrently.
- Actions run through an LLM, not arbitrary code. For side effects (posting to Slack, calling webhooks), have the action produce the payload text and use an integration (`EventDispatcher`) or an external watcher on `GET /actions/runs` to deliver it.
- Name actions by intent (`release-notes`, `qa-checklist`) so overrides read naturally.

## Worked example: notify on questions, gate plan on security

```yaml
# ~/.lemon/config.yaml
actions:
  ping-me:
    - role: user
      content: Write one sentence alerting me that a Lemon ticket needs my input.
  security-checklist:
    - role: system
      content: You are a security auditor.
    - role: user
      content: List security concerns for the plan that was just generated.
triggers:
  ticketQuestion:
    - ping-me
  postRunPlan:
    - security-checklist
```

- A ticket that hits `awaiting_input` runs `ping-me` in the background; its response is the notification text (deliver it via your channel of choice).
- After every plan generation, the ticket pauses at `awaiting_actions` until `security-checklist` completes, then auto-continues. The checklist response is stored on the run and inspectable via `/tickets/:id/action-linkages`.
