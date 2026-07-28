import { Hono } from "hono";
import { z } from "zod";
import { LoopSpecSchema } from "@xinhuo/contracts";
import type { CoreFacade } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const Model = z.object({
  endpoint_id: z.string().min(1),
  model_id: z.string().min(1),
});

const DraftRunBody = z.object({
  spec: LoopSpecSchema,
  model: Model,
  input_fixture: z.record(z.string(), z.unknown()).optional(),
});

const SingleNodeBody = z.object({
  spec: LoopSpecSchema,
  node_id: z.string().min(1),
  mock_inputs: z.record(z.string(), z.unknown()),
  model: Model,
});

export function draftRunRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.post("/", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = DraftRunBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(await core.startDraftRun(parsed.data));
    }),
  );

  app.post("/single-node", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = SingleNodeBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(await core.runSingleNode(parsed.data));
    }),
  );

  return app;
}
