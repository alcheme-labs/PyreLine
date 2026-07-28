import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type WorkspaceFileInfo = {
  relativePath: string;
  absolutePath: string;
};

export function resolveWorkspaceFile(
  workspace: string,
  requestedPath: string,
): WorkspaceFileInfo | null {
  if (!requestedPath.trim() || isAbsolute(requestedPath)) return null;
  const root = realpathSync(workspace);
  const candidate = resolve(root, requestedPath);
  if (!existsSync(candidate)) return null;
  const target = realpathSync(candidate);
  const relativePath = relative(root, target);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    return null;
  }
  return {
    relativePath,
    absolutePath: target,
  };
}
