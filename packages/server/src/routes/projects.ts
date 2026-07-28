import { Hono } from "hono";
import { z } from "zod";
import type { CoreFacade } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const Body = z.object({
  root_path: z
    .string()
    .trim()
    .min(1, "root_path required"),
  name: z.string().optional().default(""),
});

export function projectsRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/", (c) =>
    handleRoute(c, async () => {
      return c.json(core.listProjects());
    }),
  );

  app.post("/", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = Body.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const project = core.createProject(parsed.data);
      return c.json(project);
    }),
  );

  app.get("/:id/tasks", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const tasks = core.listTasks(id);
      return c.json(tasks);
    }),
  );

  app.get("/:id/edges", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(core.listTaskEdges(id));
    }),
  );

  app.get("/:id/timeline", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const lanes = c.req.query("lane_task_ids");
      const types = c.req.query("types");
      const fromRaw = c.req.query("from");
      const toRaw = c.req.query("to");
      const from = fromRaw != null && fromRaw !== "" ? Number(fromRaw) : undefined;
      const to = toRaw != null && toRaw !== "" ? Number(toRaw) : undefined;
      if (
        (fromRaw != null && fromRaw !== "" && !Number.isFinite(from)) ||
        (toRaw != null && toRaw !== "" && !Number.isFinite(to))
      ) {
        return c.json(
          errorBody(
            validationError("from/to must be finite numbers", "INVALID_QUERY"),
          ),
          400,
        );
      }
      return c.json(
        core.getProjectTimeline(id, {
          lane_task_ids: lanes
            ? lanes.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined,
          types: types
            ? types.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined,
          from,
          to,
        }),
      );
    }),
  );

  return app;
}
