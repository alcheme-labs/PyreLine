import { spawn } from "node:child_process";
import {
  mkdir,
  readdir,
  readFile,
  writeFile,
  access,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export interface FsOperations {
  read(path: string, opts?: { offset?: number; limit?: number }): Promise<string>;
  write(path: string, content: string): Promise<void>;
  replace(
    path: string,
    oldStr: string,
    newStr: string,
    all?: boolean,
  ): Promise<{ replaced: number }>;
  list(dir: string): Promise<string[]>;
  glob(pattern: string, cwd: string): Promise<string[]>;
  grep(
    pattern: string,
    cwd: string,
    glob?: string,
  ): Promise<Array<{ file: string; line: number; text: string }>>;
}

export interface ShellOperations {
  exec(
    cmd: string,
    opts: { cwd: string; timeoutMs: number; signal?: AbortSignal },
  ): Promise<{
    exit_code: number;
    stdout: string;
    stderr: string;
    truncated: boolean;
  }>;
}

const HEAD = 30_000;
const TAIL = 10_000;

function truncate(s: string): { text: string; truncated: boolean } {
  if (s.length <= HEAD + TAIL) return { text: s, truncated: false };
  return {
    text: `${s.slice(0, HEAD)}\n...[truncated]...\n${s.slice(-TAIL)}`,
    truncated: true,
  };
}

function resolveInRoot(projectRoot: string, p: string): string {
  const root = resolve(projectRoot);
  const full = resolve(root, p);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error(`path escapes project root: ${p}`);
  }
  return full;
}

export function localFsOperations(projectRoot: string): FsOperations {
  return {
    async read(path, opts) {
      const full = resolveInRoot(projectRoot, path);
      const content = await readFile(full, "utf8");
      if (opts?.offset !== undefined || opts?.limit !== undefined) {
        const start = opts.offset ?? 0;
        const end =
          opts.limit !== undefined ? start + opts.limit : undefined;
        return content.slice(start, end);
      }
      return content;
    },
    async write(path, content) {
      const full = resolveInRoot(projectRoot, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
    },
    async replace(path, oldStr, newStr, all = false) {
      const full = resolveInRoot(projectRoot, path);
      const content = await readFile(full, "utf8");
      if (!content.includes(oldStr)) return { replaced: 0 };
      let replaced = 0;
      let next: string;
      if (all) {
        const parts = content.split(oldStr);
        replaced = parts.length - 1;
        next = parts.join(newStr);
      } else {
        replaced = 1;
        next = content.replace(oldStr, newStr);
      }
      await writeFile(full, next, "utf8");
      return { replaced };
    },
    async list(dir) {
      const full = resolveInRoot(projectRoot, dir);
      return readdir(full);
    },
    async glob(pattern, cwd) {
      const base = resolveInRoot(projectRoot, cwd);
      const out: string[] = [];
      for await (const entry of (await import("node:fs/promises")).glob(
        pattern,
        { cwd: base },
      )) {
        out.push(entry);
      }
      return out;
    },
    async grep(pattern, cwd, fileGlob) {
      const base = resolveInRoot(projectRoot, cwd);
      const re = new RegExp(pattern);
      const files: string[] = [];
      for await (const entry of (await import("node:fs/promises")).glob(
        fileGlob ?? "**/*",
        { cwd: base },
      )) {
        files.push(entry);
      }
      const hits: Array<{ file: string; line: number; text: string }> = [];
      for (const file of files) {
        const full = join(base, file);
        try {
          await access(full, fsConstants.R_OK);
        } catch {
          continue;
        }
        let text: string;
        try {
          text = await readFile(full, "utf8");
        } catch {
          continue;
        }
        const lines = text.split(/\r?\n/);
        lines.forEach((line, i) => {
          if (re.test(line)) {
            hits.push({ file, line: i + 1, text: line });
          }
        });
      }
      return hits;
    },
  };
}

export function localShellOperations(): ShellOperations {
  return {
    exec(cmd, opts) {
      return new Promise((resolvePromise) => {
        const detached = process.platform !== "win32";
        const child = spawn(cmd, {
          cwd: opts.cwd,
          shell: true,
          signal: opts.signal,
          detached,
        });
        let stdout = "";
        let stderr = "";
        let settled = false;
        const killProcessTree = () => {
          if (detached && child.pid !== undefined) {
            try {
              process.kill(-child.pid, "SIGKILL");
              return;
            } catch {
              // The process group may already have exited; fall back to the child.
            }
          }
          child.kill("SIGKILL");
        };
        const timer = setTimeout(() => {
          killProcessTree();
        }, opts.timeoutMs);
        child.stdout?.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        child.on("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolvePromise({
            exit_code: 1,
            stdout,
            stderr: err.message,
            truncated: false,
          });
        });
        child.on("close", (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const out = truncate(stdout);
          const err = truncate(stderr);
          resolvePromise({
            exit_code: code ?? 1,
            stdout: out.text,
            stderr: err.text,
            truncated: out.truncated || err.truncated,
          });
        });
      });
    },
  };
}
