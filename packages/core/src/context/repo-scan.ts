import { createReadStream, statSync } from "node:fs";
import { extname, join } from "node:path";
import { simpleGit } from "simple-git";
import { SUPPORTED_LANGS } from "./symbols.js";

const MAX_BYTES = 1_000_000;

async function looksBinary(absPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const stream = createReadStream(absPath, { start: 0, end: 8191 });
    let decided = false;
    stream.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      if (buf.includes(0)) {
        decided = true;
        stream.destroy();
        resolve(true);
      }
    });
    stream.on("close", () => {
      if (!decided) resolve(false);
    });
    stream.on("error", () => {
      if (!decided) resolve(true);
    });
  });
}

export async function scanRepo(root: string): Promise<string[]> {
  const gitEnv = { ...process.env };
  delete gitEnv.PAGER;
  delete gitEnv.GIT_PAGER;
  const git = simpleGit(root).env(gitEnv);
  const raw = await git.raw(["ls-files", "-z"]);
  const files = raw.split("\0").filter(Boolean);
  const out: string[] = [];

  for (const rel of files) {
    const ext = extname(rel).toLowerCase();
    if (!(ext in SUPPORTED_LANGS)) continue;
    const abs = join(root, rel);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    if (await looksBinary(abs)) continue;
    out.push(rel);
  }
  return out;
}
