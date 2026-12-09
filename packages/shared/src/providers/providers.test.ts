import { describe, it, expect } from "vitest";
import {
  providers,
  providerIds,
  cliProviderIds,
  isCliProvider,
  geminiCliProvider,
  grokCliProvider,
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

describe("CLI Providers Registration", () => {
  it("includes gemini-cli and grok-cli in providers and providerIds", () => {
    expect(providerIds).toContain("gemini-cli");
    expect(providerIds).toContain("grok-cli");
    expect(cliProviderIds).toContain("gemini-cli");
    expect(cliProviderIds).toContain("grok-cli");
    expect(isCliProvider("gemini-cli")).toBe(true);
    expect(isCliProvider("grok-cli")).toBe(true);
    expect(isCliProvider("gemini")).toBe(false);
  });

  it("geminiCliProvider has correct defaults", () => {
    expect(geminiCliProvider.id).toBe("gemini-cli");
    expect(geminiCliProvider.name).toBe("Gemini CLI");
    expect(geminiCliProvider.category).toBe("cli");
    expect(geminiCliProvider.defaultCommand).toBe("gemini");
    expect(geminiCliProvider.icon).toContain("data:image/svg+xml;base64");
  });

  it("grokCliProvider has correct defaults", () => {
    expect(grokCliProvider.id).toBe("grok-cli");
    expect(grokCliProvider.name).toBe("Grok CLI");
    expect(grokCliProvider.category).toBe("cli");
    expect(grokCliProvider.defaultCommand).toBe("grok");
    expect(grokCliProvider.icon).toContain("data:image/svg+xml;base64");
  });

  it("getCliHandler loads gemini-cli and grok-cli dynamically", async () => {
    const geminiHandler = await getCliHandler("gemini-cli");
    expect(geminiHandler).toBeDefined();
    expect(typeof geminiHandler?.getCommand).toBe("function");

    const grokHandler = await getCliHandler("grok-cli");
    expect(grokHandler).toBeDefined();
    expect(typeof grokHandler?.getCommand).toBe("function");
  });
});

describe("geminiCliHandler", () => {
  it("resolves command and model arguments appropriately", () => {
    expect(resolveGeminiCmdAndArgs("gemini")).toEqual(["gemini", []]);
    expect(resolveGeminiCmdAndArgs("auto")).toEqual(["gemini", []]);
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
