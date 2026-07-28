import { Hono } from "hono";
import { z } from "zod";
import type { CoreFacade } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const DecideBody = z.object({
  decision: z.enum(["approved", "denied"]),
});

export function approvalsRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/pending", (c) =>
    handleRoute(c, async () => {
      // ?all=1 keeps full list (default already all); always enrich task fields
      void c.req.query("all");
      return c.json(core.listPendingApprovalsEnriched());
    }),
  );

  app.post("/:id/decide", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = DecideBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const result = core.decideApproval(id, parsed.data.decision);
      if (!result.ok) {
        return c.json(
          errorBody({
            code: "APPROVAL_ALREADY_DECIDED",
            category: "conflict",
            retryable: false,
            message: "approval not pending",
            evidence: [],
          }),
          409,
        );
      }
      // approve/deny both resume (deny → is_error fill in core)
      await core.resume(result.run_id);
      return c.json({ ok: true, run_id: result.run_id });
    }),
  );

  return app;
}
