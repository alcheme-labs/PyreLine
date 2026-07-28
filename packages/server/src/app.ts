import { Hono } from "hono";
import { timingSafeEqual } from "node:crypto";
import type { CoreFacade } from "@xinhuo/core";
import { projectsRoutes } from "./routes/projects.js";
import { tasksRoutes } from "./routes/tasks.js";
import { runsRoutes } from "./routes/runs.js";
import { approvalsRoutes } from "./routes/approvals.js";
import { memoryRoutes } from "./routes/memory.js";
import { packagesRoutes } from "./routes/packages.js";
import { loopspecRoutes } from "./routes/loopspec.js";
import { draftRunRoutes } from "./routes/draft-run.js";
import { endpointsRoutes } from "./routes/endpoints.js";

export interface AppDeps {
  core: CoreFacade;
  controlToken?: string;
}

function tokenMatches(actual: string | undefined, expected: string): boolean {
  if (!actual?.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(actual.slice("Bearer ".length), "utf8");
  const wanted = Buffer.from(expected, "utf8");
  return supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  if (deps.controlToken) {
    app.use("/api/*", async (c, next) => {
      if (!tokenMatches(c.req.header("authorization"), deps.controlToken!)) {
        return c.json(
          {
            error: {
              code: "LOCAL_CONTROL_TOKEN_REQUIRED",
              category: "authorization",
              retryable: false,
              message: "缺少或无效的本机控制令牌",
              evidence: [],
            },
          },
          401,
        );
      }
      await next();
    });
  }
  app.route("/api/projects", projectsRoutes(deps.core));
  app.route("/api/tasks", tasksRoutes(deps.core));
  app.route("/api/runs", runsRoutes(deps.core));
  app.route("/api/approvals", approvalsRoutes(deps.core));
  app.route("/api/packages", packagesRoutes(deps.core));
  app.route("/api/loopspec", loopspecRoutes(deps.core));
  app.route("/api/draft-run", draftRunRoutes(deps.core));
  app.route("/api/endpoints", endpointsRoutes(deps.core));
  app.route("/api", memoryRoutes(deps.core));
  return app;
}
