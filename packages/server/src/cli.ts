#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startXinHuoServer } from "./runtime-server.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]): { cmd: string; port: number; project: string } {
  const args = argv.slice(2);
  const cmd = args[0] ?? "help";
  let port = 7420;
  let project = process.cwd();
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--port") port = Number(args[++i]);
    else if (arg === "--project") project = resolve(args[++i]!);
  }
  return { cmd, port, project };
}

function resolveUiDist(): string {
  const candidates = [
    join(__dirname, "../../ui/dist"),
    join(__dirname, "../../../ui/dist"),
    join(process.cwd(), "packages/ui/dist"),
  ];
  const found = candidates.find((path) => existsSync(join(path, "index.html")));
  if (!found) throw new Error("UI dist not found. Run: pnpm --filter @xinhuo/ui build");
  return found;
}

async function main(): Promise<void> {
  const { cmd, port, project } = parseArgs(process.argv);
  if (cmd !== "serve") {
    console.log("Usage: xinhuo serve [--port 7420] [--project <path>]");
    process.exit(cmd === "help" ? 0 : 1);
  }

  const server = await startXinHuoServer({
    projectRoot: project,
    uiDist: resolveUiDist(),
    port,
  });
  console.log(`PYRELINE serving on ${server.host}:${server.port}`);
  console.log(`Open: ${server.url}`);
  console.log(`Project: ${project}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
