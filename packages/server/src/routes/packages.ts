import { Hono } from "hono";
import type { CoreFacade } from "@xinhuo/core";
import { handleRoute } from "../errors.js";

export function packagesRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/", (c) =>
    handleRoute(c, async () => {
      return c.json(core.listPackages());
    }),
  );

  app.get("/:id/versions", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(core.listPackageVersions(id));
    }),
  );

  return app;
}
