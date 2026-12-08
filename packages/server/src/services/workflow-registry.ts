import fs from "fs";
import path from "path";
import yaml from "js-yaml";
import {
  workflowRegistryFileSchema,
  workflowDefSchema,
  validateWorkflowDef,
  builtinWorkflowDef,
  BUILTIN_WORKFLOW_ID,
  type WorkflowDef,
  type WorkflowRegistryFile,
} from "@lemon/shared";

export type WorkflowSource = "builtin" | "app" | "workspace" | "repo";

export type RegistryEntry = {
  id: string;
  def: WorkflowDef;
  source: WorkflowSource;
};

export type MergedRegistry = {
  defaultWorkflow: string;
  workflows: RegistryEntry[];
};

export type ResolvedWorkflow = {
  id: string;
  def: WorkflowDef;
  source: WorkflowSource;
};

export class WorkflowRegistry {
  constructor(
    private dataDir: string,
    private getWorkspacePath?: (workspaceId: string) => string | undefined
  ) {}

  private appFilePath(): string {
    return path.join(this.dataDir, "workflows.yaml");
  }

  private workspaceFilePath(workspaceId: string): string {
    return path.join(this.dataDir, "workspaces", workspaceId, "workflows.yaml");
  }

  private repoFilePath(workspaceId: string): string | undefined {
    const wsPath = this.getWorkspacePath?.(workspaceId);
    if (!wsPath) return undefined;
    return path.join(wsPath, ".lemon", "workflows.yaml");
  }

  private filePathForLevel(level: "app" | "workspace", workspaceId?: string): string {
    if (level === "app") return this.appFilePath();
    if (!workspaceId) throw new Error("workspaceId required for workspace level");
    return this.workspaceFilePath(workspaceId);
  }

  private readFile(p: string | undefined): WorkflowRegistryFile {
    if (!p || !fs.existsSync(p)) return { workflows: {} };
    try {
      const raw = yaml.load(fs.readFileSync(p, "utf-8")) as Record<string, unknown>;
      if (!raw) return { workflows: {} };
      return workflowRegistryFileSchema.parse(raw);
    } catch (e) {
      console.error(`[WorkflowRegistry] failed to parse ${p}:`, e);
      return { workflows: {} };
    }
  }

  private writeFile(p: string, data: WorkflowRegistryFile): void {
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(p, yaml.dump(data), "utf-8");
  }

  getRegistry(workspaceId: string): MergedRegistry {
    const app = this.readFile(this.appFilePath());
    const workspace = this.readFile(this.workspaceFilePath(workspaceId));
    const repo = this.readFile(this.repoFilePath(workspaceId));

    const merged = new Map<string, RegistryEntry>();
    merged.set(BUILTIN_WORKFLOW_ID, { id: BUILTIN_WORKFLOW_ID, def: builtinWorkflowDef, source: "builtin" });
    const apply = (file: WorkflowRegistryFile, source: WorkflowSource) => {
      for (const [id, def] of Object.entries(file.workflows)) {
        if (id === BUILTIN_WORKFLOW_ID) {
          // Allow overriding the builtin under the same id
          merged.set(id, { id, def, source });
        } else {
          merged.set(id, { id, def, source });
        }
      }
    };
    apply(app, "app");
    apply(workspace, "workspace");
    apply(repo, "repo");

    const defaultWorkflow =
      repo.defaultWorkflow ?? workspace.defaultWorkflow ?? app.defaultWorkflow ?? BUILTIN_WORKFLOW_ID;

    return { defaultWorkflow, workflows: Array.from(merged.values()) };
  }

  resolveWorkflow(workspaceId: string, workflowId?: string | null): ResolvedWorkflow {
    const registry = this.getRegistry(workspaceId);
    const byId = new Map(registry.workflows.map((w) => [w.id, w]));
    const wanted = workflowId ?? registry.defaultWorkflow;
    const entry = byId.get(wanted) ?? byId.get(BUILTIN_WORKFLOW_ID)!;
    return { id: entry.id, def: entry.def, source: entry.source };
  }

  saveWorkflow(level: "app" | "workspace", workspaceId: string | undefined, id: string, def: WorkflowDef): void {
    const errors = validateWorkflowDef(def);
    if (errors.length > 0) throw new Error(`Invalid workflow: ${errors.join("; ")}`);
    const p = this.filePathForLevel(level, workspaceId);
    const file = this.readFile(p);
    file.workflows[id] = workflowDefSchema.parse(def);
    this.writeFile(p, file);
  }

  deleteWorkflow(level: "app" | "workspace", workspaceId: string | undefined, id: string): boolean {
    const p = this.filePathForLevel(level, workspaceId);
    const file = this.readFile(p);
    if (!(id in file.workflows)) return false;
    delete file.workflows[id];
    if (file.defaultWorkflow === id) delete file.defaultWorkflow;
    this.writeFile(p, file);
    return true;
  }

  setDefaultWorkflow(level: "app" | "workspace", workspaceId: string | undefined, id: string): void {
    const p = this.filePathForLevel(level, workspaceId);
    const file = this.readFile(p);
    file.defaultWorkflow = id;
    this.writeFile(p, file);
  }
}
