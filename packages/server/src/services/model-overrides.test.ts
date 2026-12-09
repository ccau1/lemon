import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { ModelRegistry } from "../config/model-registry.js";
import { ConfigManager } from "../config/settings.js";
import { LlmService } from "./llm.js";
import { WorkflowEngine } from "./workflow.js";
import {
  readTicketConf,
  writeTicketConf,
  ensureTicketConfDir,
} from "./file-sync.js";

let tmpDir: string;
let workspaceDir: string;
let modelRegistry: ModelRegistry;
let configManager: ConfigManager;
let llmService: LlmService;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lemon-test-models-"));
  workspaceDir = path.join(tmpDir, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });

  modelRegistry = new ModelRegistry(tmpDir);
  configManager = new ConfigManager(tmpDir);

  // Add sample models
  modelRegistry.add({
    name: "default-model",
    provider: "openai",
    modelId: "gpt-4o-mini",
  });
  modelRegistry.add({
    name: "project-model",
    provider: "openai",
    modelId: "gpt-4o",
  });
  modelRegistry.add({
    name: "ticket-override-model",
    provider: "gemini-cli",
    modelId: "gemini-2.5-pro",
  });
  modelRegistry.add({
    name: "task-override-model",
    provider: "grok-cli",
    modelId: "grok",
  });

  llmService = new LlmService(modelRegistry, configManager);
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("Ticket and Task Model Overrides", () => {
  it("persists and reads step model overrides in ticket.conf", () => {
    const ticketId = "test-ticket-1";
    ensureTicketConfDir(workspaceDir, ticketId);

    writeTicketConf(workspaceDir, ticketId, {
      models: {
        implement: "ticket-override-model",
        spec: "default-model",
      },
    });

    const conf = readTicketConf(workspaceDir, ticketId);
    expect(conf.models?.implement).toBe("ticket-override-model");
    expect(conf.models?.spec).toBe("default-model");
  });

  it("WorkflowEngine resolves ticket-level step model override over project/workspace defaults", async () => {
    const ticketId = "test-ticket-2";
    ensureTicketConfDir(workspaceDir, ticketId);

    // Set workspace default
    const globalConf = configManager.readGlobal();
    globalConf.defaultModels = { implement: "default-model" };
    configManager.writeGlobal(globalConf);

    // Set project override
    globalConf.stepModelOverrides = {
      "proj-1": { implement: "project-model" },
    };
    configManager.writeGlobal(globalConf);

    // Setup mock workspace registry
    const mockWorkspaces = {
      get: (id: string) => (id === "ws-1" ? { id: "ws-1", name: "ws", path: workspaceDir } : undefined),
      list: () => [{ id: "ws-1", name: "ws", path: workspaceDir }],
    } as any;

    const engine = new WorkflowEngine(
      (() => {}) as any,
      llmService,
      configManager,
      (() => {}) as any,
      mockWorkspaces
    );

    // Without ticket override, should resolve project model
    const resolvedProject = await (engine as any).resolveStepModel(
      "ws-1",
      "proj-1",
      { id: "implement" },
      ticketId
    );
    expect(resolvedProject?.name).toBe("project-model");

    // Now write ticket-level override
    writeTicketConf(workspaceDir, ticketId, {
      models: { implement: "ticket-override-model" },
    });

    // With ticket override, should resolve ticket override model
    const resolvedTicket = await (engine as any).resolveStepModel(
      "ws-1",
      "proj-1",
      { id: "implement" },
      ticketId
    );
    expect(resolvedTicket?.name).toBe("ticket-override-model");
  });

  it("task-level model can be retrieved by id for specific task execution", () => {
    const taskModel = llmService.getModelById("task-override-model");
    expect(taskModel).toBeDefined();
    expect(taskModel?.provider).toBe("grok-cli");
    expect(taskModel?.modelId).toBe("grok");
  });
});
