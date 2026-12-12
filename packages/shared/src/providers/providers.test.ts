import { describe, it, expect } from "vitest";
import {
  providers,
  providerIds,
  cliProviderIds,
  isCliProvider,
  geminiCliProvider,
  grokCliProvider,
  copilotCliProvider,
  claudeCodeCliProvider,
} from "./index.js";
import { getCliHandler } from "./cli-handlers.js";
import {
  geminiCliHandler,
  resolveGeminiCmdAndArgs,
} from "./gemini-cli/handler.js";
import {
  grokCliHandler,
  resolveGrokCmdAndArgs,
} from "./grok-cli/handler.js";
import {
  copilotCliHandler,
  resolveCopilotCmdAndArgs,
} from "./copilot-cli/handler.js";
import {
  claudeCodeCliHandler,
  resolveClaudeCmdAndArgs,
} from "./claude-code-cli/handler.js";
import { kimiCodeCliHandler, resolveKimiCmdAndArgs } from "./kimi-code-cli/handler.js";

describe("CLI Providers Registration", () => {
  it("includes gemini-cli, grok-cli, and copilot-cli in providers and providerIds", () => {
    expect(providerIds).toContain("gemini-cli");
    expect(providerIds).toContain("grok-cli");
    expect(providerIds).toContain("copilot-cli");
    expect(cliProviderIds).toContain("gemini-cli");
    expect(cliProviderIds).toContain("grok-cli");
    expect(cliProviderIds).toContain("copilot-cli");
    expect(isCliProvider("gemini-cli")).toBe(true);
    expect(isCliProvider("grok-cli")).toBe(true);
    expect(isCliProvider("copilot-cli")).toBe(true);
    expect(isCliProvider("gemini")).toBe(false);
  });

  it("geminiCliProvider has correct defaults", () => {
    expect(geminiCliProvider.id).toBe("gemini-cli");
    expect(geminiCliProvider.name).toBe("Gemini CLI");
    expect(geminiCliProvider.category).toBe("cli");
    expect(geminiCliProvider.defaultCommand).toBe("gemini");
    expect(geminiCliProvider.icon).toContain("data:image/svg+xml;base64");
  });

  it("claudeCodeCliProvider discovers models", () => {
    expect(claudeCodeCliProvider.id).toBe("claude-code-cli");
    expect(claudeCodeCliProvider.defaultCommand).toBe("claude");
    expect(claudeCodeCliProvider.discoversModels).toBe(true);
  });

  it("grokCliProvider has correct defaults", () => {
    expect(grokCliProvider.id).toBe("grok-cli");
    expect(grokCliProvider.name).toBe("Grok CLI");
    expect(grokCliProvider.category).toBe("cli");
    expect(grokCliProvider.defaultCommand).toBe("grok");
    expect(grokCliProvider.discoversModels).toBe(true);
    expect(grokCliProvider.icon).toContain("data:image/svg+xml;base64");
  });

  it("copilotCliProvider has correct defaults", () => {
    expect(copilotCliProvider.id).toBe("copilot-cli");
    expect(copilotCliProvider.name).toBe("GitHub Copilot CLI");
    expect(copilotCliProvider.category).toBe("cli");
    expect(copilotCliProvider.defaultCommand).toBe("copilot");
    expect(copilotCliProvider.icon).toContain("data:image/svg+xml;base64");
  });

  it("resolves subscription CLI handlers", async () => {
    const geminiHandler = await getCliHandler("gemini-cli");
    expect(geminiHandler).toBeDefined();
    expect(typeof geminiHandler?.getCommand).toBe("function");

    const grokHandler = await getCliHandler("grok-cli");
    expect(grokHandler).toBeDefined();
    expect(typeof grokHandler?.getCommand).toBe("function");
    expect(await getCliHandler("copilot-cli")).toBe(copilotCliHandler);
  });
});

describe("claudeCodeCliHandler", () => {
  it("uses the CLI default or passes selected model aliases to Claude Code", () => {
    expect(resolveClaudeCmdAndArgs("claude")).toEqual(["claude", []]);
    expect(resolveClaudeCmdAndArgs("default")).toEqual(["claude", []]);
    expect(resolveClaudeCmdAndArgs("sonnet")).toEqual(["claude", ["--model", "sonnet"]]);
    expect(resolveClaudeCmdAndArgs("claude-opus-5-5")).toEqual([
      "claude",
      ["--model", "claude-opus-5-5"],
    ]);
    expect(resolveClaudeCmdAndArgs("/opt/bin/claude")).toEqual(["/opt/bin/claude", []]);
    expect(resolveClaudeCmdAndArgs("claude-wrapper")).toEqual(["claude-wrapper", []]);
    expect(resolveClaudeCmdAndArgs("custom-claude")).toEqual(["custom-claude", []]);
    expect(resolveClaudeCmdAndArgs("/opt/bin/claude:opus")).toEqual([
      "/opt/bin/claude",
      ["--model", "opus"],
    ]);
    expect(resolveClaudeCmdAndArgs("claude:provider:model")).toEqual([
      "claude", ["--model", "provider:model"],
    ]);
  });

  describe("kimiCodeCliHandler model selection", () => {
    it("preserves default commands and executes discovered model and thinking variants", () => {
      expect(resolveKimiCmdAndArgs("kimi")).toEqual(["kimi", []]);
      expect(resolveKimiCmdAndArgs("/opt/bin/kimi")).toEqual(["/opt/bin/kimi", []]);
      expect(kimiCodeCliHandler.getCommand({ modelId: "kimi:kimi-code/k3,thinking" })).toEqual([
        "kimi", ["--quiet", "--yolo", "--model", "kimi-code/k3", "--thinking", "--prompt"],
      ]);
      expect(kimiCodeCliHandler.getStreamCommand!({ modelId: "/opt/bin/kimi:kimi-code/k3" })).toEqual([
        "/opt/bin/kimi", ["--print", "--output-format", "stream-json", "--yolo", "--model", "kimi-code/k3", "--no-thinking", "--prompt"],
      ]);
      expect(resolveKimiCmdAndArgs("C:\\bin\\kimi.exe:provider:model,thinking")).toEqual([
        "C:\\bin\\kimi.exe", ["--model", "provider:model", "--thinking"],
      ]);
    });
  });

  it("includes the selected model in both CLI invocation modes", () => {
    expect(claudeCodeCliHandler.getCommand({ modelId: "sonnet" })).toEqual([
      "claude",
      ["--dangerously-skip-permissions", "--model", "sonnet", "-p"],
    ]);
    expect(claudeCodeCliHandler.getStreamCommand!({ modelId: "opus" })).toEqual([
      "claude",
      [
        "--dangerously-skip-permissions",
        "--model",
        "opus",
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
      ],
    ]);
  });
});

describe("geminiCliHandler", () => {
  it("resolves command and model arguments appropriately", () => {
    expect(resolveGeminiCmdAndArgs("gemini")).toEqual(["gemini", []]);
    expect(resolveGeminiCmdAndArgs("auto")).toEqual(["gemini", []]);
    expect(resolveGeminiCmdAndArgs("gemini:auto")).toEqual(["gemini", ["-m", "auto"]]);
    expect(resolveGeminiCmdAndArgs("gemini:pro")).toEqual(["gemini", ["-m", "pro"]]);
    expect(resolveGeminiCmdAndArgs()).toEqual(["gemini", []]);
    expect(resolveGeminiCmdAndArgs("gemini-2.5-pro")).toEqual([
      "gemini",
      ["-m", "gemini-2.5-pro"],
    ]);
    expect(resolveGeminiCmdAndArgs("gemini-3.1-pro-preview")).toEqual([
      "gemini",
      ["-m", "gemini-3.1-pro-preview"],
    ]);
    expect(resolveGeminiCmdAndArgs("/usr/local/bin/gemini:gemini-3.8-flash")).toEqual([
      "/usr/local/bin/gemini",
      ["-m", "gemini-3.8-flash"],
    ]);
    expect(resolveGeminiCmdAndArgs("/opt/bin/gemini")).toEqual([
      "/opt/bin/gemini",
      [],
    ]);
  });

  it("builds non-streaming getCommand with -y and -p", () => {
    const [cmd, args] = geminiCliHandler.getCommand({ modelId: "gemini" });
    expect(cmd).toBe("gemini");
    expect(args).toEqual(["-y", "-p"]);

    const [cmdModel, argsModel] = geminiCliHandler.getCommand({
      modelId: "gemini-2.5-pro",
    });
    expect(cmdModel).toBe("gemini");
    expect(argsModel).toEqual(["-y", "-m", "gemini-2.5-pro", "-p"]);
  });

  it("builds streaming getStreamCommand with -y, -o stream-json, and -p", () => {
    const [cmd, args] = geminiCliHandler.getStreamCommand!({ modelId: "gemini" });
    expect(cmd).toBe("gemini");
    expect(args).toEqual(["-y", "-o", "stream-json", "-p"]);

    const [cmdModel, argsModel] = geminiCliHandler.getStreamCommand!({
      modelId: "gemini-3.1-flash-lite",
    });
    expect(cmdModel).toBe("gemini");
    expect(argsModel).toEqual([
      "-y",
      "-o",
      "stream-json",
      "-m",
      "gemini-3.1-flash-lite",
      "-p",
    ]);
  });

  it("parses assistant stream-json events", () => {
    expect(geminiCliHandler.parseStreamLine!("not a json line")).toBeNull();
    expect(
      geminiCliHandler.parseStreamLine!(
        JSON.stringify({ type: "init", model: "auto" })
      )
    ).toBeNull();
    expect(
      geminiCliHandler.parseStreamLine!(
        JSON.stringify({ type: "message", role: "user", content: "hi" })
      )
    ).toBeNull();

    const assistantLine = JSON.stringify({
      type: "message",
      role: "assistant",
      content: "Hello from Gemini!",
      delta: true,
    });
    const parsed = geminiCliHandler.parseStreamLine!(assistantLine);
    expect(parsed).toEqual([{ type: "content", text: "Hello from Gemini!" }]);
  });

  it("parses thought/reasoning stream-json events", () => {
    const thoughtLine = JSON.stringify({
      type: "thought",
      content: "Thinking about the user query...",
    });
    const parsed = geminiCliHandler.parseStreamLine!(thoughtLine);
    expect(parsed).toEqual([
      { type: "reasoning", text: "Thinking about the user query..." },
    ]);
  });
});

describe("grokCliHandler", () => {
  it("resolves command and model arguments appropriately", () => {
    expect(resolveGrokCmdAndArgs("grok")).toEqual(["grok", []]);
    expect(resolveGrokCmdAndArgs()).toEqual(["grok", []]);
    expect(resolveGrokCmdAndArgs("grok-2")).toEqual(["grok", ["-m", "grok-2"]]);
    expect(resolveGrokCmdAndArgs("/usr/local/bin/grok:grok-beta")).toEqual([
      "/usr/local/bin/grok",
      ["-m", "grok-beta"],
    ]);
    expect(resolveGrokCmdAndArgs("grok:claude-sonnet")).toEqual(["grok", ["-m", "claude-sonnet"]]);
    expect(resolveGrokCmdAndArgs("C:\\bin\\grok.exe:grok-4")).toEqual([
      "C:\\bin\\grok.exe", ["-m", "grok-4"],
    ]);
    expect(resolveGrokCmdAndArgs("grok:provider:model")).toEqual(["grok", ["-m", "provider:model"]]);
  });

  it("builds getCommand with --always-approve, --no-auto-update, and -p", () => {
    const [cmd, args] = grokCliHandler.getCommand({ modelId: "grok" });
    expect(cmd).toBe("grok");
    expect(args).toEqual(["--always-approve", "--no-auto-update", "-p"]);

    const [cmdModel, argsModel] = grokCliHandler.getCommand({ modelId: "grok-2" });
    expect(cmdModel).toBe("grok");
    expect(argsModel).toEqual(["--always-approve", "--no-auto-update", "-m", "grok-2", "-p"]);
  });

  it("builds getStreamCommand with streaming-json output format", () => {
    const [cmd, args] = grokCliHandler.getStreamCommand!({ modelId: "grok" });
    expect(cmd).toBe("grok");
    expect(args).toEqual([
      "--always-approve",
      "--no-auto-update",
      "--output-format",
      "streaming-json",
      "-p",
    ]);
  });

  it("parses assistant and reasoning events", () => {
    const msg = JSON.stringify({
      type: "message",
      role: "assistant",
      content: "Grok response chunk",
    });
    expect(grokCliHandler.parseStreamLine!(msg)).toEqual([
      { type: "content", text: "Grok response chunk" },
    ]);

    const thinkMsg = JSON.stringify({
      type: "thinking",
      content: "Analyzing problem...",
    });
    expect(grokCliHandler.parseStreamLine!(thinkMsg)).toEqual([
      { type: "reasoning", text: "Analyzing problem..." },
    ]);
  });
});

describe("copilotCliHandler", () => {
  it("resolves command and model arguments appropriately", () => {
    expect(resolveCopilotCmdAndArgs("copilot")).toEqual(["copilot", []]);
    expect(resolveCopilotCmdAndArgs("auto")).toEqual(["copilot", ["--model", "auto"]]);
    expect(resolveCopilotCmdAndArgs()).toEqual(["copilot", []]);
    expect(resolveCopilotCmdAndArgs("claude-3.7-sonnet")).toEqual([
      "copilot",
      ["--model", "claude-3.7-sonnet"],
    ]);
    expect(resolveCopilotCmdAndArgs("gpt-4o")).toEqual([
      "copilot",
      ["--model", "gpt-4o"],
    ]);
    expect(resolveCopilotCmdAndArgs("/usr/local/bin/copilot:o1")).toEqual([
      "/usr/local/bin/copilot",
      ["--model", "o1"],
    ]);
    expect(resolveCopilotCmdAndArgs("gemini-3-pro-preview")).toEqual([
      "copilot",
      ["--model", "gemini-3-pro-preview"],
    ]);
    expect(resolveCopilotCmdAndArgs("C:\\bin\\copilot.exe:gpt-5.3-codex")).toEqual([
      "C:\\bin\\copilot.exe",
      ["--model", "gpt-5.3-codex"],
    ]);
  });

  it("builds getCommand with --allow-all-tools, -s, and -p", () => {
    const [cmd, args] = copilotCliHandler.getCommand({ modelId: "copilot" });
    expect(cmd).toBe("copilot");
    expect(args).toEqual(["--allow-all-tools", "-s", "-p"]);

    const [cmdModel, argsModel] = copilotCliHandler.getCommand({
      modelId: "claude-3.7-sonnet",
    });
    expect(cmdModel).toBe("copilot");
    expect(argsModel).toEqual([
      "--allow-all-tools",
      "-s",
      "--model",
      "claude-3.7-sonnet",
      "-p",
    ]);
  });

  it("builds getStreamCommand with --output-format json", () => {
    const [cmd, args] = copilotCliHandler.getStreamCommand!({ modelId: "copilot" });
    expect(cmd).toBe("copilot");
    expect(args).toEqual([
      "--allow-all-tools",
      "-s",
      "--output-format",
      "json",
      "-p",
    ]);
  });

  it("parses message and content events", () => {
    expect(copilotCliHandler.parseStreamLine!(JSON.stringify({
      type: "assistant.message",
      data: { content: "Hello from Copilot", reasoningText: "Planning" },
    }))).toEqual([
      { type: "reasoning", text: "Planning" },
      { type: "content", text: "Hello from Copilot" },
    ]);
    expect(copilotCliHandler.parseStreamLine!(JSON.stringify({
      type: "user.message",
      data: { content: "Prompt" },
    }))).toBeNull();
    const assistantMsg = JSON.stringify({
      type: "message",
      role: "assistant",
      content: "Hello from Copilot",
    });
    expect(copilotCliHandler.parseStreamLine!(assistantMsg)).toEqual([
      { type: "content", text: "Hello from Copilot" },
    ]);

    const thoughtMsg = JSON.stringify({
      type: "thought",
      content: "Planning implementation...",
    });
    expect(copilotCliHandler.parseStreamLine!(thoughtMsg)).toEqual([
      { type: "reasoning", text: "Planning implementation..." },
    ]);
  });
});
