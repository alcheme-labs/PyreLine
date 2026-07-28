import { Hono } from "hono";
import { z } from "zod";
import type { CoreFacade } from "@xinhuo/core";
import { EndpointConfigSchema } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const SaveBody = z.object({
  endpoints: z.array(EndpointConfigSchema),
  secrets: z.record(z.string(), z.string()).optional(),
});

const ProbeDraft = z
  .object({
    kind: z.enum(["anthropic", "openai", "google", "openai_compat"]).optional(),
    base_url: z.string().optional(),
    api_key_env: z.string().optional(),
    default_model: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    api_key: z.string().optional(),
  })
  .strict();

const ProbeBody = z.object({
  endpoint_id: z.string().min(1),
  model_id: z.string().min(1).optional(),
  draft: ProbeDraft.optional(),
});

export function endpointsRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/", (c) =>
    handleRoute(c, async () =>
      c.json({ endpoints: await core.listEndpoints() }),
    ),
  );

  app.get("/config", (c) =>
    handleRoute(c, async () =>
      c.json({ endpoints: core.getEndpointsConfig() }),
    ),
  );

  app.get("/catalog", (c) =>
    handleRoute(c, async () => {
      const q = c.req.query("q") ?? undefined;
      const force = c.req.query("force") === "1";
      return c.json({
        providers: await core.listProviderCatalog({ q, force }),
      });
    }),
  );

  app.get("/catalog/:id/draft", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      try {
        return c.json({ draft: await core.draftEndpointFromCatalog(id) });
      } catch (err) {
        return c.json(
          errorBody({
            code: "PROVIDER_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: err instanceof Error ? err.message : String(err),
            evidence: [],
          }),
          404,
        );
      }
    }),
  );

  app.put("/config", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = SaveBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      try {
        const endpoints = core.saveEndpointsConfig(
          parsed.data.endpoints,
          parsed.data.secrets,
        );
        return c.json({
          endpoints,
          listed: await core.listEndpoints(),
        });
      } catch (err) {
        if (
          err &&
          typeof err === "object" &&
          "code" in err &&
          typeof (err as { code: unknown }).code === "string"
        ) {
          const code = (err as { code: string }).code;
          if (
            code === "DUPLICATE_ENDPOINT" ||
            code === "INVALID_ENV_NAME" ||
            code === "INVALID_BASE_URL"
          ) {
            return c.json(
              errorBody({
                code,
                category: "validation",
                retryable: false,
                message: err instanceof Error ? err.message : String(err),
                evidence: [],
              }),
              400,
            );
          }
        }
        throw err;
      }
    }),
  );

  app.post("/probe", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = ProbeBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(await core.probeEndpoint(parsed.data));
    }),
  );

  return app;
}
