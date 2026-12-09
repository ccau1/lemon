import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import { z } from "zod";
import { settingsSchema, actionMessageSchema, stepActionSchema, type Settings, type WorkflowStep, type ActionMessage, type StepAction } from "@lemon/shared";

// actions.yaml values: legacy LLM message arrays or typed step-action arrays
const actionsSchema = z.record(
  z.string(),
  z.union([z.array(actionMessageSchema), z.array(stepActionSchema)])
);

// Normalize legacy message arrays to typed llm actions so downstream
// consumers only ever see StepAction[]
export function normalizeActions(
  raw: Record<string, ActionMessage[] | StepAction[]>
): Record<string, StepAction[]> {
  const result: Record<string, StepAction[]> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value.length > 0 && "role" in value[0]) {
      result[name] = [{ type: "llm", messages: value as ActionMessage[] }];
    } else {
      result[name] = value as StepAction[];
    }
  }
  return result;
}

export class ConfigManager {
  constructor(
    private dataDir: string,
    private getWorkspacePath?: (workspaceId: string) => string | undefined
  ) {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
  }

  private globalPath(): string {
    return path.join(this.dataDir, "config.yaml");
  }

  private workspacePath(workspaceId: string): string {
    return path.join(this.dataDir, "workspaces", workspaceId, "config.yaml");
  }

  private workspaceActionsPath(workspaceId: string): string {
    return path.join(this.dataDir, "workspaces", workspaceId, "actions.yaml");
  }

  private repoWorkspacePath(workspaceId: string): string | undefined {
    const wsPath = this.getWorkspacePath?.(workspaceId);
    if (!wsPath) return undefined;
    return path.join(wsPath, ".lemon", "workspace.yaml");
  }

  private repoActionsPath(workspaceId: string): string | undefined {
    const wsPath = this.getWorkspacePath?.(workspaceId);
    if (!wsPath) return undefined;
    return path.join(wsPath, ".lemon", "actions.yaml");
  }

  private readYamlFile(p: string | undefined): Record<string, unknown> | undefined {
    if (!p || !fs.existsSync(p)) return undefined;
    return yaml.load(fs.readFileSync(p, "utf-8")) as Record<string, unknown>;
  }

  readGlobal(): Settings {
    const raw = this.readYamlFile(this.globalPath());
    if (!raw) return this.defaults();
    const settings = this.parse(raw);
    settings.actions = normalizeActions(settings.actions);
    return settings;
  }

  readWorkspace(workspaceId: string): Partial<Settings> {
    const dataConfigRaw = this.readYamlFile(this.workspacePath(workspaceId));
    const dataActionsRaw = this.readYamlFile(this.workspaceActionsPath(workspaceId));
    const repoWorkspaceRaw = this.readYamlFile(this.repoWorkspacePath(workspaceId));
    const repoActionsRaw = this.readYamlFile(this.repoActionsPath(workspaceId));

    const dataConfig = dataConfigRaw ? this.parsePartial(dataConfigRaw) : {};
    const dataActions = dataActionsRaw
      ? { actions: normalizeActions(actionsSchema.parse(dataActionsRaw)) }
      : {};
    const repoConfig = repoWorkspaceRaw ? this.parsePartial(repoWorkspaceRaw) : {};
    const repoActions = repoActionsRaw
      ? { actions: normalizeActions(actionsSchema.parse(repoActionsRaw)) }
      : {};

    return this.mergeSettingsPartials(dataConfig, dataActions, repoConfig, repoActions);
  }

  resolveContextGlobs(workspaceId: string, step: string): string[] {
    const settings = this.resolve(workspaceId);
    const globs = settings.contextGlobs;
    if (Array.isArray(globs)) {
      return globs;
    }
    return globs[step] ?? globs["default"] ?? [];
  }

  resolve(workspaceId: string): Settings {
    const global = this.readGlobal();
    const workspace = this.readWorkspace(workspaceId);
    return {
      actions: { ...global.actions, ...workspace.actions },
      autoApprove: { ...global.autoApprove, ...workspace.autoApprove },
      defaultModels: { ...global.defaultModels, ...workspace.defaultModels },
      prompts: { ...global.prompts, ...workspace.prompts },
      parallelConcurrency:
        workspace.parallelConcurrency ?? global.parallelConcurrency,
      contextGlobs: this.mergeContextGlobs(global.contextGlobs, workspace.contextGlobs),
      theme: workspace.theme ?? global.theme,
      stepModelOverrides: this.mergeStepModelOverrides(global.stepModelOverrides, workspace.stepModelOverrides),
      triggers: { ...global.triggers, ...workspace.triggers },
      externalUrl: workspace.externalUrl ?? global.externalUrl,
      repoPath: workspace.repoPath ?? global.repoPath,
      clonePerTicket: workspace.clonePerTicket ?? global.clonePerTicket,
      cloneDir: workspace.cloneDir ?? global.cloneDir,
      baseBranch: workspace.baseBranch ?? global.baseBranch,
      remote: workspace.remote ?? global.remote,
      isolationMode: workspace.isolationMode ?? global.isolationMode,
      shallowClone: workspace.shallowClone ?? global.shallowClone,
      cloneCacheDir: workspace.cloneCacheDir ?? global.cloneCacheDir,
      maxConcurrentClones: workspace.maxConcurrentClones ?? global.maxConcurrentClones,
      cloneRetentionDays: workspace.cloneRetentionDays ?? global.cloneRetentionDays,
      autoCleanClone: workspace.autoCleanClone ?? global.autoCleanClone,
      ide: workspace.ide ?? global.ide,
    };
  }

  private mergeContextGlobs(
    global: Settings["contextGlobs"],
    workspace: Settings["contextGlobs"] | undefined
  ): Settings["contextGlobs"] {
    if (!workspace) return global;
    if (Array.isArray(workspace)) return workspace;
    if (Array.isArray(global)) {
      return { default: global, ...workspace };
    }
    return { ...global, ...workspace };
  }

  private mergeSettingsPartials(...partials: Partial<Settings>[]): Partial<Settings> {
    const result: Partial<Settings> = {};
    for (const partial of partials) {
      if (partial.actions !== undefined) {
        result.actions = { ...result.actions, ...partial.actions };
      }
      if (partial.autoApprove !== undefined) {
        result.autoApprove = { ...result.autoApprove, ...partial.autoApprove };
      }
      if (partial.defaultModels !== undefined) {
        result.defaultModels = { ...result.defaultModels, ...partial.defaultModels };
      }
      if (partial.prompts !== undefined) {
        result.prompts = { ...result.prompts, ...partial.prompts };
      }
      if (partial.parallelConcurrency !== undefined) {
        result.parallelConcurrency = partial.parallelConcurrency;
      }
      if (partial.contextGlobs !== undefined) {
        result.contextGlobs = partial.contextGlobs;
      }
      if (partial.theme !== undefined) {
        result.theme = partial.theme;
      }
      if (partial.stepModelOverrides !== undefined) {
        result.stepModelOverrides = this.mergeStepModelOverrides(result.stepModelOverrides ?? {}, partial.stepModelOverrides);
      }
      if (partial.triggers !== undefined) {
        result.triggers = { ...result.triggers, ...partial.triggers };
      }
      if (partial.externalUrl !== undefined) {
        result.externalUrl = partial.externalUrl;
      }
      if (partial.repoPath !== undefined) {
        result.repoPath = partial.repoPath;
      }
      if (partial.clonePerTicket !== undefined) {
        result.clonePerTicket = partial.clonePerTicket;
      }
      if (partial.cloneDir !== undefined) {
        result.cloneDir = partial.cloneDir;
      }
      if (partial.baseBranch !== undefined) {
        result.baseBranch = partial.baseBranch;
      }
      if (partial.remote !== undefined) {
        result.remote = partial.remote;
      }
      if (partial.isolationMode !== undefined) {
        result.isolationMode = partial.isolationMode;
      }
      if (partial.shallowClone !== undefined) {
        result.shallowClone = partial.shallowClone;
      }
      if (partial.cloneCacheDir !== undefined) {
        result.cloneCacheDir = partial.cloneCacheDir;
      }
      if (partial.maxConcurrentClones !== undefined) {
        result.maxConcurrentClones = partial.maxConcurrentClones;
      }
      if (partial.cloneRetentionDays !== undefined) {
        result.cloneRetentionDays = partial.cloneRetentionDays;
      }
      if (partial.autoCleanClone !== undefined) {
        result.autoCleanClone = partial.autoCleanClone;
      }
      if (partial.ide !== undefined) {
        result.ide = partial.ide;
      }
    }
    return result;
  }

  private mergeStepModelOverrides(
    global: Settings["stepModelOverrides"],
    workspace: Settings["stepModelOverrides"] | undefined
  ): Settings["stepModelOverrides"] {
    if (!workspace) return global;
    const result: Settings["stepModelOverrides"] = { ...global };
    for (const [projectId, overrides] of Object.entries(workspace)) {
      result[projectId] = { ...result[projectId], ...overrides };
    }
    return result;
  }

  writeGlobal(settings: Settings): void {
    const p = this.globalPath();
    fs.writeFileSync(p, yaml.dump(settings), "utf-8");
  }

  writeWorkspace(workspaceId: string, settings: Partial<Settings>): void {
    const { actions, ...rest } = settings;

    const configPath = this.workspacePath(workspaceId);
    const configDir = path.dirname(configPath);
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    fs.writeFileSync(configPath, yaml.dump(rest), "utf-8");

    if (actions !== undefined) {
      const actionsPath = this.workspaceActionsPath(workspaceId);
      fs.writeFileSync(actionsPath, yaml.dump(actions), "utf-8");
    }
  }

  private defaults(): Settings {
    return {
      actions: {},
      autoApprove: {
        spec: false,
        plan: false,
        tasks: false,
        implement: false,
        done: false,
      },
      defaultModels: {},
      stepModelOverrides: {},
      prompts: {
        spec: "You are an expert product manager. Write a clear, concise product spec in markdown. Use the following sections with ATX headings: # Title, ## Overview, ## In Scope, ## Out of Scope, ## Technical Requirements, ## File Structure, ## Acceptance Criteria. Use bullet lists under each section. Wrap file trees in triple backticks. Use the provided workspace context (README, docs, config files) to keep the spec realistic for the existing codebase. Do not include preamble like 'Here is the final spec:'; output only the markdown.",
        plan: "You are a senior software architect. Given a spec, write a high-level implementation plan in markdown. Use the following sections with ATX headings: # Title, ## Overview, ## Key Files / Changes, ## Step-by-step Implementation, ## Testing Strategy, ## Risks and Considerations. Use bullet lists and numbered lists where appropriate. Wrap file trees or code snippets in triple backticks. Do not include preamble like 'Here is the plan:'; output only the markdown.",
        tasks: 'You are a project manager. Given a plan, break it into a list of implementation tasks. Return ONLY a JSON array like [{"description":"...","done":false}, ...].',
        implement: "You are a senior engineer. Given the tasks, describe the implementation approach, key code changes, and file names in markdown. Do not include preamble like 'Here is the implementation:'; output only the markdown.",
      },
      parallelConcurrency: 3,
      contextGlobs: {
        default: [
          "README.md",
          "docs/**/*.md",
          "package.json",
          "Cargo.toml",
          "pyproject.toml",
          "*.config.*",
        ],
      },
      theme: "dark",
      triggers: {},
      clonePerTicket: false,
      baseBranch: "main",
      remote: "origin",
      isolationMode: "clone",
      shallowClone: false,
      maxConcurrentClones: 2,
      cloneRetentionDays: 7,
      autoCleanClone: false,
    };
  }

  private parse(raw: Record<string, unknown>): Settings {
    if (raw.theme === "default") raw.theme = "dark";
    // Strip null values so optional fields don't fail validation on stale configs
    for (const key of Object.keys(raw)) {
      if (raw[key] === null) delete raw[key];
    }
    // Layer raw config over defaults so partial global configs (e.g. missing
    // autoApprove) still parse; user-set keys always win.
    const parsed = settingsSchema.parse({ ...this.defaults(), ...raw });
    parsed.actions = normalizeActions(parsed.actions);
    return parsed;
  }

  resolveAllActions(): Settings["actions"] {
    const global = this.readGlobal();
    const result: Settings["actions"] = { ...global.actions };
    const workspacesDir = path.join(this.dataDir, "workspaces");
    if (fs.existsSync(workspacesDir)) {
      for (const id of fs.readdirSync(workspacesDir)) {
        const wsPath = path.join(workspacesDir, id);
        if (fs.statSync(wsPath).isDirectory()) {
          const ws = this.readWorkspace(id);
          if (ws.actions) {
            Object.assign(result, ws.actions);
          }
        }
      }
    }
    return result;
  }

  private parsePartial(raw: Record<string, unknown>): Partial<Settings> {
    const parsed = settingsSchema.partial().parse(raw);
    if (parsed.actions) parsed.actions = normalizeActions(parsed.actions);
    return parsed;
  }
}
