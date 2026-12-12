import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { providerIds, providers } from "@lemon/shared";
import type { ModelRegistry } from "../config/model-registry.js";
import type { LlmService } from "../services/llm.js";
import { listCliModels, subscriptionCliProviders } from "../services/cli-model-catalog.js";

const createSchema = z.object({
  name: z.string().min(1),
  provider: z.enum(providerIds),
  baseUrl: z.string().optional(),
  apiKey: z.string().optional(),
  modelId: z.string().min(1),
  temperature: z.number().optional(),
});

export async function modelRoutes(
  fastify: FastifyInstance,
  { registry, llm }: { registry: ModelRegistry; llm: LlmService }
) {
  fastify.get("/models", async () => {
    return registry.list();
  });

  fastify.get("/models/catalog/:provider", async (request, reply) => {
    const params = z.object({ provider: z.enum(subscriptionCliProviders) }).safeParse(request.params);
    if (!params.success) {
      return reply.status(404).send({ error: "Model discovery is not supported for this provider." });
    }
    try {
      return await listCliModels(params.data.provider);
    } catch (err) {
      const code = err instanceof Error && "code" in err ? err.code : undefined;
      request.log.warn({ provider: params.data.provider, code }, "CLI model discovery failed");
      const cli = providers.find((provider) => provider.id === params.data.provider)?.name ?? params.data.provider;
      return reply.status(503).send({
        error: `Could not load ${cli} models. Check that an up-to-date CLI is on Lemon server's PATH and signed in.`,
      });
    }
  });

  fastify.post("/models/:id/test", async (request, reply) => {
    const { id } = request.params as { id: string };
    const m = registry.get(id);
    if (!m) return reply.status(404).send({ error: "Model not found" });
    return llm.testConnection(m);
  });

  fastify.get("/models/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const m = registry.get(id);
    if (!m) return reply.status(404).send({ error: "Model not found" });
    return m;
  });

  fastify.post("/models", async (request, reply) => {
    const body = createSchema.parse(request.body);
    const m = registry.add(body);
    return m;
  });

  fastify.patch("/models/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = createSchema.partial().parse(request.body);
    const updated = registry.update(id, body);
    if (!updated) return reply.status(404).send({ error: "Model not found" });
    return updated;
  });

  fastify.delete("/models/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const ok = registry.remove(id);
    if (!ok) return reply.status(404).send({ error: "Model not found" });
    return { success: true };
  });

  fastify.patch("/models/reorder", async (request) => {
    const { ids } = z.object({ ids: z.array(z.string()) }).parse(request.body);
    registry.reorder(ids);
    return { success: true };
  });
}
