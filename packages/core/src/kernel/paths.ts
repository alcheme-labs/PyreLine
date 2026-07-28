import { mkdirSync } from "node:fs";
import { join } from "node:path";

export interface WorkspacePaths {
  root: string;
  dbFile: string;
  artifacts: string;
  logs: string;
}

export function workspacePaths(projectRoot: string): WorkspacePaths {
  const root = join(projectRoot, ".xinhuo");
  return {
    root,
    dbFile: join(root, "xinhuo.db"),
    artifacts: join(root, "artifacts"),
    logs: join(root, "logs"),
  };
}

export function ensureWorkspaceDirs(p: WorkspacePaths): void {
  mkdirSync(p.root, { recursive: true });
  mkdirSync(p.artifacts, { recursive: true });
  mkdirSync(p.logs, { recursive: true });
}
