# Dynamic Workflows

Status: implemented (v1). This doc is the design contract.

## Goals

1. **Dynamic sequence** — workflow steps are data, not code. Add, remove, reorder steps by editing YAML. No engine changes.
2. **Named workflow registry** — multiple workflows coexist; tickets pick one. Registry defined at app level and workspace level, merged with workspace precedence.
3. **Per-step verification loops** — a step can declare concerns (security, scalability, design consistency, enterprise competency, ...). Each concern gets its own parallel review thread that loops until the artifact passes.
4. **Parallelism without merge conflicts** — many reviewers, one writer.

## Workflow definition schema

Defined in `packages/shared/src/workflows.ts` (`workflowDefSchema`).

```yaml
defaultWorkflow: sdd-default
workflows:
  sdd-default:
    name: SDD Default
    steps:
      - id: spec
        type: artifact        # artifact | tasklist | implement | terminal
      - id: plan
        type: artifact
        verify:
          maxIterations: 3
          concerns:
            - id: security
            - id: scalability
            - id: design-consistency
            - id: enterprise
      - id: tasks
        type: tasklist
      - id: implement
        type: implement
      - id: done
        type: terminal
  quick-fix:
    name: Quick Fix
    steps:
      - id: spec
      - id: implement
        type: implement
      - id: done
        type: terminal
```

Step fields:

| Field | Meaning |
|-------|---------|
| `id` | Step identifier. Artifact steps write `<id>.md` in the ticket dir. Builtin ids (`spec`, `plan`, `tasks`, `implement`, `done`) keep legacy filenames and behavior. |
| `type` | Execution semantics. Inferred for builtin ids; defaults to `artifact` for custom ids. |
| `prompt` | System prompt override for generation. Falls back to `settings.prompts[id]` then builtin default. |
| `model` | Model id override for this step. Falls back to `stepModelOverrides` → `defaultModels` → any registered model. |
| `autoApprove` | Skip review gate. Falls back to `settings.autoApprove[id]` then false. |
| `contextGlobs` | Workspace context globs for this step. Falls back to `settings.contextGlobs`. |
| `verify` | Verification loop config (below). |

The sequence is the array order. v1 is linear; DAG branching (`next` edges, conditional routing) is future work — the schema leaves room for it.

## Registry levels and merge

Three levels, mirroring existing config resolution (`ConfigManager`):

```
~/.lemon/workflows.yaml                     # app default
~/.lemon/workspaces/<id>/workflows.yaml     # workspace
<repo>/.lemon/workflows.yaml                # repo (optional)
```

Merge rules:

- Workflows keyed by id. Higher level **fully replaces** a workflow with the same id — no deep merge of step lists (order-dependent deep merges are confusing).
- Precedence: repo > workspace > app > builtin.
- `defaultWorkflow` resolves independently: repo ?? workspace ?? app ?? `"default"` (the builtin 5-step SDD workflow, hardcoded as fallback so existing installs are unaffected).

## Resolution for a ticket

```
ticket.workflowId (explicit override, stored on tickets row)
  → resolved defaultWorkflow (repo > workspace > app)
  → builtin "default"
```

`workflowId` is set at ticket creation (UI dropdown) or via PATCH. Changing it mid-flight marks downstream artifacts outdated from the current step; upstream artifacts are kept.

## Verification loop

Runs inside an artifact step after the draft is generated, before the approval gate.

```
draft artifact
  └─ iteration 1..maxIterations:
       ├─ fan-out: each unpassed concern reviews the artifact in PARALLEL
       │    (own thread: "<step>:verify:<concern>" in thread.jsonl)
       │    reviewer is READ-ONLY, returns JSON verdict:
       │    { "pass": bool, "issues": [{ "section", "problem", "fix" }] }
       ├─ all pass → step done
       ├─ any fail → ONE consolidator call rewrites the artifact
       │    addressing all issues, then loop
       └─ maxIterations hit → broadcast "ticket:verify_incomplete",
          proceed with best draft (never block forever)
```

### Why read-only reviewers + single writer

Concern reviews are cross-cutting (security touches every section), so section ownership does not work. Parallel writers on one markdown file produce incoherent merges. Instead:

- Reviewers never write. They emit structured verdicts. Parallelism is safe by construction.
- Only the consolidator writes, once per iteration, with full context of all issues. Output stays a coherent document.
- Wall time per iteration = max(concern latencies) + one consolidation, vs sum(concerns) for serial review.

### No-redo guarantees

- A concern that passes stays passed within the loop; only failed concerns re-review after consolidation. (Section-hash invalidation is future refinement.)
- `maxIterations` caps spend. Empty consolidations (no diff) count as convergence.
- Concern threads are isolated sub-threads — reviewer history does not bloat the main step thread.
- Concerns can pin a cheaper/faster `model`; the consolidator uses the step model.

## Engine changes

- Hardcoded `stepOrder` in `workflow.ts` is replaced by the resolved workflow's step list.
- Step handlers dispatch on step **type**, not id: `artifact` (markdown generation + optional verify), `tasklist` (markdown → tasks.json), `implement` (task runner), `terminal` (no-op end state).
- Settings maps (`prompts`, `autoApprove`, `defaultModels`) remain keyed by builtin step ids and act as fallbacks; workflow step fields take precedence. This keeps existing configs valid.

## API

- `GET /workflows?workspaceId=` — merged registry with per-workflow source (`app` | `workspace` | `repo` | `builtin`).
- `GET /workflows/resolved?workspaceId=&ticketId=` — effective workflow for a ticket.
- `PUT /workflows/:id?level=app|workspace&workspaceId=` — create/replace a workflow at a level.
- `DELETE /workflows/:id?level=app|workspace&workspaceId=` — remove from a level.
- `POST /tickets` and `PATCH /tickets/:id` accept `workflowId`.

## Known limits (v1)

- Web board columns still assume the builtin 5 steps; custom step ids execute correctly but render generically.
- Linear sequences only; no DAG branching.
- Verify loop runs inside the step's LLM call budget; large concern counts multiply latency by iterations.

## Agent team, HITL, and steering (implemented)

### Agents

Each step is executed by a small team: a generator (drafts the artifact), parallel reviewers (per concern), and a consolidator (single writer). Agents are addressed by thread key — `<step>`, `<step>:verify:<concern>`, `<step>:consolidate` — and can each pin their own `model`.

### Test concerns

A concern with `kind: "test"` runs a shell `command` in the workspace instead of an LLM review. Pass = exit code 0; failure output tail becomes the issue fed to the consolidator. Works on the `implement` step too (runs after all tasks complete), e.g.:

```yaml
- id: implement
  type: implement
  verify:
    concerns:
      - id: unit-tests
        kind: test
        command: pnpm test
```

### Human-in-the-loop questions

Any agent can emit `QUESTION: ...`. Step config decides handling:

```yaml
hitl:
  onQuestion: pause        # pause (default) → awaiting_input | coordinator → LLM tries to answer first | never → auto-answer "proceed with assumptions", never blocks
  steering: checkpoint     # checkpoint (default) | immediate → abort in-flight call
```

- `pause`: ticket enters `awaiting_input`, question stored in ticket state, broadcast as `ticket:question`. User answers via `POST /tickets/:id/answer` → answer appended to the asking agent's thread → run resumes. The pause also fires the `ticketQuestion` integration event (fire-and-forget) so bound actions — notifications, webhooks — can alert the human.
- `coordinator`: the coordinator (`CoordinatorService`) tries to answer from ticket context; `ANSWER:` → regeneration continues with the answer in-thread (max 2 question rounds per generation); `ESCALATE:` → falls through to `pause`.
- `never`: the question is auto-answered with "proceed with reasonable assumptions" and generation retries; after the retry budget the step lands in `awaiting_review` for later inspection — the pipeline never blocks on input.
- A verify loop that exhausts `maxIterations` fires `ticketVerifyIncomplete` (same fire-and-forget action path).

### Steering mid-run

`POST /tickets/:id/steer { message }` pushes a note into the ticket's steering queue. The engine drains notes at checkpoints — step transitions, between tasks, each verify-loop iteration — appending them as `STEERING:` user messages to the active agent's thread. With `hitl.steering: immediate`, the in-flight LLM call is aborted so the current unit restarts with the note in context.

### UI

- Web: `TeamControlBar` on the ticket view — amber question card with answer box when `awaiting_input`, indigo steering box while running/queued.
- Mobile: same cards on the ticket detail screen.
- Status: new `awaiting_input` ticket state with badge/labels (en/fr/zh-TW).

