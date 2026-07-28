import { Hono } from "hono";
import { z } from "zod";
import { LoopSpecSchema } from "@xinhuo/contracts";
import type { CoreFacade } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const ValidateBody = z.object({ spec: LoopSpecSchema });
const DiffBody = z.object({ a: LoopSpecSchema, b: LoopSpecSchema });
const SaveMainBody = z.object({ spec: LoopSpecSchema });
const PublishBody = z.object({
  package_id: z.string().min(1),
  spec: LoopSpecSchema,
  purpose: z.string().optional(),
  display_name: z.string().optional(),
});

export function loopspecRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/main", (c) =>
    handleRoute(c, async () => c.json({ spec: core.getMainLoop() })),
  );

  app.get("/main/template", (c) =>
    handleRoute(c, async () => c.json({ spec: core.getMainLoopTemplate() })),
  );

  app.put("/main", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = SaveMainBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      core.saveMainLoop(parsed.data.spec);
      return c.json({ ok: true });
    }),
  );

  app.post("/main/reset", (c) =>
    handleRoute(c, async () => {
      core.resetMainLoop();
      return c.json({ spec: core.getMainLoop() });
    }),
  );

  app.post("/publish", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = PublishBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(core.publishAgentPackage(parsed.data));
    }),
  );

  app.post("/validate", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = ValidateBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json({ issues: core.validateLoopSpec(parsed.data.spec) });
    }),
  );

  app.post("/diff", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = DiffBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(core.diffLoopSpec(parsed.data.a, parsed.data.b));
    }),
  );

  return app;
}
