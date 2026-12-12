import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import Fastify from "fastify";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { homedir } from "node:os";
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from "vscode-jsonrpc/node.js";
import { ModelRegistry } from "../config/model-registry.js";
import { LlmService } from "../services/llm.js";
import { modelRoutes } from "./models.js";

const { execFile, spawn, query } = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn(), query: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile, spawn }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query }));

const app = Fastify();
await app.register(modelRoutes, { registry: new ModelRegistry(homedir()), llm: new LlmService() });
afterEach(() => vi.resetAllMocks());
afterAll(() => app.close());

describe("subscription model catalogs", () => {
  it("uses Claude SDK model info and closes the session without sending a prompt", async () => {
    const close = vi.fn();
    query.mockReturnValue({
      supportedModels: async () => [
        { value: "sonnet[1m]", displayName: "Sonnet (1M context)" },
      ],
      close,
    });
    const reply = await app.inject("/models/catalog/claude-code-cli");
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toEqual([{ id: "sonnet[1m]", name: "Sonnet (1M context)" }]);
    expect(query).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({ pathToClaudeCodeExecutable: "claude" }),
    }));
    expect(close).toHaveBeenCalledOnce();
  });

  it("returns model IDs and display names reported by Gemini CLI", async () => {
    execFile.mockImplementation((_file, _args, _options, callback) => callback(null, JSON.stringify([
      { id: "auto", name: "Auto" },
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", description: "ignored" },
    ])));
    const reply = await app.inject("/models/catalog/gemini-cli");
    expect(reply.statusCode).toBe(200);
    expect(reply.json()).toEqual([
      { id: "auto", name: "Auto" },
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
    ]);
    expect(execFile).toHaveBeenCalledWith(
      "gemini", ["models", "list", "--output-format", "json"], expect.anything(), expect.any(Function),
    );
  });

  it("queries Copilot over stdio and stops the subprocess", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const connection = createMessageConnection(new StreamMessageReader(stdin), new StreamMessageWriter(stdout));
    connection.onRequest("models.list", () => ({
      models: [{ id: "claude-haiku-4.5", name: "Claude Haiku 4.5" }],
    }));
    connection.listen();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: vi.fn() });
    spawn.mockReturnValue(child);
    try {
      const reply = await app.inject("/models/catalog/copilot-cli");
      expect(reply.statusCode).toBe(200);
      expect(reply.json()).toEqual([{ id: "claude-haiku-4.5", name: "Claude Haiku 4.5" }]);
      expect(child.kill).toHaveBeenCalled();
    } finally {
      connection.dispose();
      stdin.destroy();
      stdout.destroy();
    }
  });

  it("returns a useful error when discovery cannot run", async () => {
    execFile.mockImplementation((_file, _args, _options, callback) =>
      callback(Object.assign(new Error("spawn failed"), { code: "ENOENT" })),
    );
    const reply = await app.inject("/models/catalog/gemini-cli");
    expect(reply.statusCode).toBe(503);
    expect(reply.json().error).toContain("PATH");
  });

  it.each([
    ["kimi-code-cli", "kimi", ["acp"]],
    ["grok-cli", "grok", ["agent", "stdio"]],
  ])("gets %s models from the CLI ACP session", async (provider, command, args) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: vi.fn() });
    spawn.mockReturnValue(child);
    const methods: string[] = [];
    let input = "";
    stdin.on("data", (chunk: Buffer) => {
      input += chunk.toString();
      let end: number;
      while ((end = input.indexOf("\n")) !== -1) {
        const request = JSON.parse(input.slice(0, end));
        input = input.slice(end + 1);
        methods.push(request.method);
        const result = request.method === "initialize"
          ? { authMethods: [{ id: "cached_token" }] }
          : request.method === "authenticate"
            ? {}
            : provider === "kimi-code-cli"
              ? { models: { availableModels: [
                { modelId: "kimi-code/k3,thinking", name: "K3 (thinking)" },
              ] } }
              : { configOptions: [{ id: "model", category: "model", type: "select", options: [
                { group: "other", name: "Other", options: [
                  { value: "claude-sonnet", name: "Claude Sonnet" },
                ] },
              ] }] };
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
      }
    });
    try {
      const reply = await app.inject(`/models/catalog/${provider}`);
      expect(reply.statusCode).toBe(200);
      expect(reply.json()).toEqual(provider === "kimi-code-cli"
        ? [{ id: "kimi-code/k3,thinking", name: "K3 (thinking)" }]
        : [{ id: "claude-sonnet", name: "Claude Sonnet" }]);
      expect(methods).toEqual(provider === "kimi-code-cli"
        ? ["initialize", "session/new"]
        : ["initialize", "authenticate", "session/new"]);
      expect(spawn).toHaveBeenCalledWith(command, args, expect.anything());
      expect(child.kill).toHaveBeenCalledWith("SIGKILL");
    } finally {
      stdin.destroy();
      stdout.destroy();
    }
  });

  it("reports ACP failures instead of returning a guessed catalog", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: vi.fn() });
    spawn.mockReturnValue(child);
    stdin.once("data", (chunk: Buffer) => {
      const request = JSON.parse(chunk.toString());
      stdout.write(`${JSON.stringify({
        jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "Not authenticated" },
      })}\n`);
    });
    try {
      const reply = await app.inject("/models/catalog/kimi-code-cli");
      expect(reply.statusCode).toBe(503);
      expect(reply.json().error).toContain("Kimi Code");
      expect(child.kill).toHaveBeenCalled();
    } finally {
      stdin.destroy();
      stdout.destroy();
    }
  });
});
