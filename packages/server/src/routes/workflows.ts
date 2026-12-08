import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { workflowDefSchema } from "@lemon/shared";
import { tickets } from "../db/schema.js";
import type { DB } from "../db/index.js";
import type { WorkflowRegistry } from "../services/workflow-registry.js";

export async function workflowRegistryRoutes(
  fastify: FastifyInstance,
  { getDb, workflowRegistry }: { getDb: (workspaceId: string) => DB; workflowRegistry: WorkflowRegistry }
) {
  fastify.get("/workflows", async (request, reply) => {
    const { workspaceId } = request.query as { workspaceId?: string };
    if (!workspaceId) return reply.status(400).send({ error: "workspaceId required" });
    return workflowRegistry.getRegistry(workspaceId);
  });

  fastify.get("/workflows/resolved", async (request, reply) => {
    const { workspaceId, ticketId } = request.query as { workspaceId?: string; ticketId?: string };
    if (!workspaceId) return reply.status(400).send({ error: "workspaceId required" });
    let workflowId: string | null | undefined;
    if (ticketId) {
      const db = getDb(workspaceId);
      const ticket = await db.query.tickets.findFirst({ where: eq(tickets.id, ticketId) });
      if (!ticket) return reply.status(404).send({ error: "Ticket not found" });
      workflowId = (ticket as any).workflowId;
    }
    return workflowRegistry.resolveWorkflow(workspaceId, workflowId);
  });

  fastify.put("/workflows/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { workspaceId, level } = request.query as { workspaceId?: string; level?: string };
    if (level !== "app" && level !== "workspace") {
      return reply.status(400).send({ error: "level must be app or workspace" });
    }
    if (level === "workspace" && !workspaceId) {
      return reply.status(400).send({ error: "workspaceId required for workspace level" });
    }
    const body = z.object({ def: workflowDefSchema }).parse(request.body);
    try {
      workflowRegistry.saveWorkflow(level, workspaceId, id, body.def);
    } catch (e: any) {
      return reply.status(400).send({ error: e.message });
    }
    return { success: true };
  });

  fastify.delete("/workflows/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { workspaceId, level } = request.query as { workspaceId?: string; level?: string };
    if (level !== "app" && level !== "workspace") {
      return reply.status(400).send({ error: "level must be app or workspace" });
    }
    if (level === "workspace" && !workspaceId) {
      return reply.status(400).send({ error: "workspaceId required for workspace level" });
    }
    const deleted = workflowRegistry.deleteWorkflow(level, workspaceId, id);
    if (!deleted) return reply.status(404).send({ error: "Workflow not found at this level" });
    return { success: true };
  });

  fastify.post("/workflows/default", async (request, reply) => {
    const { workspaceId, level } = request.query as { workspaceId?: string; level?: string };
    if (level !== "app" && level !== "workspace") {
      return reply.status(400).send({ error: "level must be app or workspace" });
    }
    if (level === "workspace" && !workspaceId) {
      return reply.status(400).send({ error: "workspaceId required for workspace level" });
    }
    const body = z.object({ id: z.string().min(1) }).parse(request.body);
    workflowRegistry.setDefaultWorkflow(level, workspaceId, body.id);
    return { success: true };
  });
}
