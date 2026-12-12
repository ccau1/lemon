# Model Configuration

Lemon supports multiple LLM models. You can define which model to use per workflow step and per project.

## Add a Model

```bash
lemon model add "gpt-4o" --provider openai --model-id gpt-4o --api-key $OPENAI_API_KEY
lemon model add "claude-3-7" --provider anthropic --api-key $ANTHROPIC_API_KEY --model-id claude-3-7-sonnet-20250219
lemon model add "local-llama" --provider openai --base-url http://localhost:11434/v1 --model-id llama3
lemon model add "claude-code" --provider claude-code-cli --model-id claude
lemon model add "claude-sonnet" --provider claude-code-cli --model-id sonnet
lemon model add "kimi-code" --provider kimi-code-cli --model-id kimi
lemon model add "kimi-k3" --provider kimi-code-cli --model-id kimi:kimi-code/k3
lemon model add "grok-model" --provider grok-cli --model-id grok:grok-4
lemon model add "gemini-2.5-pro" --provider gemini-cli --model-id gemini-2.5-pro
lemon model add "copilot-haiku" --provider copilot-cli --model-id claude-haiku-4.5
```

### Subscription models

Install an up-to-date `claude`, `copilot`, `gemini`, `grok`, or `kimi` CLI on the machine running Lemon server. Sign in using the same account that runs the server, and make sure the CLI is on the server's `PATH`. Lemon uses the CLI's own authentication.

In **Settings > Models > Add Model**, choose a CLI provider. Lemon queries the installed CLI for its model choices; **CLI default** leaves selection to the CLI's settings. Claude Code uses the Agent SDK, Copilot and Gemini use their model-list interfaces, and Grok and Kimi use ACP. Grok requires the official Grok Build CLI with `grok agent stdio` support.

Kimi's ACP list reflects models in its current configuration, not a fresh provider query. Run `/model` inside Kimi to refresh its provider list, then reopen the Lemon picker. Kimi's thinking variants are listed separately.

If discovery fails, choose **Enter manually** and use `claude:<model-id>`, `copilot:<model-id>`, `gemini:<model-id>`, `grok:<model-id>`, or `kimi:<model-id>`. Append `,thinking` to a Kimi model ID to enable thinking; other Kimi model IDs disable it. Replace the command before the colon with an absolute executable path when needed.

## Set Default Step Model

Global default:
```bash
lemon model default --step spec --model "claude-3-7"
```

Workspace override:
```bash
lemon model default --step plan --model "gpt-4o" --workspace "my-app"
```

## Per-Project Override

```bash
lemon model override --project "mobile-app" --step implement --model "local-llama"
```

## Per-Ticket Step Override

Override a specific step's model on a single ticket:
```bash
lemon ticket model <ticketId> --step implement --model "gemini-cli"
```

## Per-Task Override

Override the model used for an individual task during implementation:
```bash
lemon ticket task-model <ticketId> <taskId> --model "grok-cli"
```
Or set `"model": "gemini-cli"` directly on the task in `tasks.json`.

## Model Resolution Order

1. Task-level override (`task.model`) during task execution
2. Per-ticket step override (`ticket.conf` `models[step]`)
3. Pinned step model (if defined in workflow definition)
4. Per-project/per-step override
5. Workspace default for step
6. Global default for step
7. First available model (fallback)
