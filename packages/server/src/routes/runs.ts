import { Hono } from "hono";
import { z } from "zod";
import type { CoreFacade } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const MessageBody = z.object({ message: z.string().min(1) });
const FollowUpBody = z.object({
  message: z.string().min(1),
  endpoint_id: z.string().min(1).optional(),
  model_id: z.string().min(1).optional(),
});
const CancelBody = z.object({ reason: z.string().min(1) });
const SwitchEndpointBody = z.object({
  endpoint_id: z.string().min(1),
  model_id: z.string().min(1),
});

export function runsRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/:id", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(core.getRun(id));
    }),
  );

  app.get("/:id/events", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const after = c.req.query("after") ?? undefined;
      return c.json(core.listEvents(id, after));
    }),
  );

  app.post("/:id/steer", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = MessageBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      core.steer(id, parsed.data.message);
      return c.body(null, 202);
    }),
  );

  app.post("/:id/followup", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = FollowUpBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const model =
        parsed.data.endpoint_id && parsed.data.model_id
          ? {
              endpoint_id: parsed.data.endpoint_id,
              model_id: parsed.data.model_id,
            }
          : undefined;
      const result = await core.followUp(id, parsed.data.message, model);
      return c.json(result, 202);
    }),
  );

  app.post("/:id/cancel", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = CancelBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      await core.cancel(id, parsed.data.reason);
      return c.body(null, 202);
    }),
  );

  app.post("/:id/resume", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      await core.resume(id);
      return c.body(null, 202);
    }),
  );

  app.post("/:id/switch-endpoint", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = SwitchEndpointBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      await core.switchEndpoint(id, parsed.data);
      return c.body(null, 202);
    }),
  );

  app.get("/:id/diff", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(await core.diff(id));
    }),
  );

  app.get("/:id/inspector", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const node_id = c.req.query("node_id") ?? undefined;
      return c.json(core.getRunInspector(id, node_id));
    }),
  );

  const InvokeAgent = z.object({
    child_agent_package_ref: z.object({
      package_id: z.string().min(1),
      exact_version: z.string().min(1),
      content_hash: z.string().min(1),
    }),
    goal: z.object({
      goal_id: z.string().min(1),
      task_id: z.string().min(1),
      goal_spine_version: z.number().int(),
      objective: z.string().min(1),
      constraints: z.array(z.string()),
      definition_of_done: z.array(z.string()),
    }),
    parent_node_id: z.string().optional(),
    source_key: z.string().optional(),
  });

  app.post("/:id/invoke-agent", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = InvokeAgent.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const result = await core.invokeAgentDebug(id, parsed.data);
      return c.json(result);
    }),
  );

  return app;
}
