import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { WebSocketServer } from "ws";
import {
  createCoreFacade,
  endpointsTemplatePath,
  ensureWorkspaceDirs,
  loadEndpoints,
  workspacePaths,
  type CoreFacade,
  type EndpointConfig,
} from "@xinhuo/core";
import { createApp } from "./app.js";
import { attachEventStream } from "./event-stream.js";

const ENDPOINTS_TEMPLATE = `[
  {
    "endpoint_id": "openrouter",
    "kind": "openai_compat",
    "base_url": "https://openrouter.ai/api/v1",
    "api_key_env": "OPENROUTER_API_KEY",
    "models": ["qwen/qwen3.6-flash"],
    "default_model": "qwen/qwen3.6-flash"
  }
]
`;

function ensureEndpoints(projectRoot: string): void {
  const paths = workspacePaths(projectRoot);
  ensureWorkspaceDirs(paths);
  const file = endpointsTemplatePath(projectRoot);
  if (!existsSync(file)) writeFileSync(file, ENDPOINTS_TEMPLATE, "utf8");
}

function loadLocalEnv(projectRoot: string): void {
  const file = join(workspacePaths(projectRoot).root, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    const separator = text.indexOf("=");
    if (separator <= 0) continue;
    const key = text.slice(0, separator).trim();
    let value = text.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function loadEndpointRegistry(projectRoot: string): EndpointConfig[] {
  try {
    return loadEndpoints(endpointsTemplatePath(projectRoot));
  } catch (error) {
    console.warn(
      "Failed to load endpoints.json, continuing with empty registry:",
      error instanceof Error ? error.message : error,
    );
    return [];
  }
}

export type StartedXinHuoServer = {
  core: CoreFacade;
  host: "127.0.0.1";
  port: number;
  controlToken: string;
  url: string;
  close(): Promise<void>;
};

export async function startXinHuoServer(options: {
  projectRoot: string;
  uiDist: string;
  port?: number;
  controlToken?: string;
}): Promise<StartedXinHuoServer> {
  const host = "127.0.0.1" as const;
  const requestedPort = options.port ?? 0;
  const controlToken = options.controlToken ?? randomBytes(32).toString("hex");

  ensureEndpoints(options.projectRoot);
  loadLocalEnv(options.projectRoot);
  const core = createCoreFacade({
    projectRoot: options.projectRoot,
    endpoints: loadEndpointRegistry(options.projectRoot),
  });
  core.recover();
  core.warmEmbedder();
  if (core.listProjects().length === 0) {
    const name =
      options.projectRoot.split(/[/\\]/).filter(Boolean).pop() ?? "PYRELINE";
    core.createProject({ root_path: options.projectRoot, name });
  }

  const app = createApp({ core, controlToken });
  app.use(
    "/*",
    serveStatic({
      root: options.uiDist,
      rewriteRequestPath: (path) => (path === "/" ? "/index.html" : path),
    }),
  );

  let server!: Server;
  await new Promise<void>((resolve, reject) => {
    server = serve(
      { fetch: app.fetch, port: requestedPort, hostname: host, createServer },
      () => resolve(),
    ) as Server;
    server.once("error", reject);
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("PYRELINE local server did not expose a TCP address");
  }
  const port = address.port;
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      const url = new URL(req.url ?? "/ws", `http://${host}:${port}`);
      return url.searchParams.get("token") === controlToken;
    },
  });
  wss.on("connection", (socket) => {
    attachEventStream({
      socket,
      events: core.events,
      listEvents: (runId, after) => core.listEvents(runId, after),
    });
  });

  const evalTimer = setInterval(() => {
    try {
      if (core.getMemoryEvalSettings().enabled) {
        core.runMemoryEvalTick({ max_ms: 1500 });
      }
    } catch (error) {
      console.warn(
        "[memory-eval] tick failed:",
        error instanceof Error ? error.message : error,
      );
    }
  }, 60_000);
  evalTimer.unref?.();

  return {
    core,
    host,
    port,
    controlToken,
    url: `http://${host}:${port}/?token=${encodeURIComponent(controlToken)}`,
    async close() {
      clearInterval(evalTimer);
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await core.close();
    },
  };
}
