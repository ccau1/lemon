# Workflow Steps

Workflows are configurable, named step sequences. The builtin `default` workflow consists of five steps:

## 1. Spec

Define what needs to be built. The AI acts as a product manager to help refine and structure the spec.

## 2. Plan

Given the spec, the AI produces a high-level implementation plan.

## 3. Tasks

The plan is broken into concrete, checkable tasks.

## 4. Implement

The AI describes the code changes, file names, and approach needed to complete the tasks.

## 5. Done

The ticket is complete.

## Custom Workflows

Workflows are defined in YAML and merged across levels (higher levels replace workflows with the same id):

- `~/.lemon/workflows.yaml` — app-level defaults
- `~/.lemon/workspaces/<id>/workflows.yaml` — workspace overrides
- `<repo>/.lemon/workflows.yaml` — repo overrides

```yaml
defaultWorkflow: default
workflows:
  quick-fix:
    name: Quick Fix
    steps:
      - id: spec
      - id: implement
        type: implement
      - id: done
        type: terminal
```

The step array order defines the sequence — add, remove, or reorder steps freely. Step `type` is one of `artifact` (markdown document), `tasklist` (markdown parsed into tasks), `implement` (runs tasks), `terminal` (end state). Builtin ids infer their type; custom ids default to `artifact` and write `<id>.md`.

Tickets can override the workflow at creation time (workflow dropdown) or via `PATCH /tickets/:id` with `workflowId`. See `docs/future_implementations/dynamic-workflows.md` for the full schema.

## Verification Loops

Artifact steps can declare review concerns that run in parallel after each draft. Failed concerns trigger a single consolidation rewrite; the loop repeats until all concerns pass or `maxIterations` is reached:

```yaml
workflows:
  default:
    steps:
      - id: plan
        verify:
          maxIterations: 3
          concerns:
            - id: security
            - id: scalability
            - id: design-consistency
            - id: enterprise
```

Each concern runs in its own thread (`<step>:verify:<concern>`), is read-only, and returns a structured verdict. Only the consolidator writes the artifact.

## Auto-Approve

Each step can be configured to auto-approve in `config.yaml`:

```yaml
autoApprove:
  spec: true
  plan: true
  tasks: false
  implement: false
  done: false
```

When enabled, the workflow engine automatically generates the artifact and advances the ticket. A step-level `autoApprove: true` in the workflow definition takes precedence over this setting.
