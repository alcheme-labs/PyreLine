import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";

function safeGitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env.PAGER;
  delete env.GIT_PAGER;
  return env;
}

export class GitSnapshot {
  private readonly git: SimpleGit;

  constructor(private readonly projectRoot: string) {
    this.git = simpleGit(projectRoot).env(safeGitEnv());
  }

  async isGitRepo(): Promise<boolean> {
    try {
      return await this.git.checkIsRepo();
    } catch {
      return false;
    }
  }

  private tempIndexPath(label: string): string {
    const safe = label.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
    const h = createHash("sha1").update(`${label}:${Date.now()}`).digest("hex").slice(0, 8);
    return join(this.projectRoot, ".git", `xinhuo-idx-${safe}-${h}`);
  }

  private withIndex(indexFile: string): SimpleGit {
    return simpleGit(this.projectRoot).env(
      safeGitEnv({ GIT_INDEX_FILE: indexFile }),
    );
  }

  /**
   * run 首次写操作前调用：把当前工作区（含未跟踪文件）存为 stash-like 快照。
   * 实现：git add -A 到临时 index + git write-tree（不动用户暂存区/HEAD）。
   */
  async capture(label: string): Promise<string> {
    const indexFile = this.tempIndexPath(label);
    try {
      const g = this.withIndex(indexFile);
      // seed from HEAD if present so tracked baseline is included
      try {
        await g.raw(["read-tree", "HEAD"]);
      } catch {
        // empty repo / no HEAD — start empty index
      }
      await g.raw(["add", "-A"]);
      const tree = (await g.raw(["write-tree"])).trim();
      return tree;
    } finally {
      if (existsSync(indexFile)) rmSync(indexFile, { force: true });
    }
  }

  async restore(ref: string): Promise<void> {
    const indexFile = this.tempIndexPath(`restore-${ref.slice(0, 8)}`);
    try {
      const g = this.withIndex(indexFile);
      await g.raw(["read-tree", ref]);
      // write all blob paths from tree into worktree
      await g.raw(["checkout-index", "-a", "-f"]);

      // remove worktree files not in snapshot tree (except .git)
      const listed = (await g.raw(["ls-tree", "-r", "--name-only", ref]))
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const keep = new Set(listed);
      this.removeExtras(this.projectRoot, keep);
    } finally {
      if (existsSync(indexFile)) rmSync(indexFile, { force: true });
    }
  }

  private removeExtras(dir: string, keep: Set<string>, base = this.projectRoot): void {
    for (const name of readdirSync(dir)) {
      if (name === ".git") continue;
      const abs = join(dir, name);
      const rel = relative(base, abs).split("\\").join("/");
      const st = statSync(abs);
      if (st.isDirectory()) {
        this.removeExtras(abs, keep, base);
        // remove empty dirs? skip if still has keep children
        try {
          if (readdirSync(abs).length === 0) rmSync(abs, { recursive: true });
        } catch {
          /* ignore */
        }
      } else if (!keep.has(rel)) {
        rmSync(abs, { force: true });
      }
    }
  }

  async diffSince(ref: string): Promise<string> {
    const indexFile = this.tempIndexPath(`diff-${ref.slice(0, 8)}`);
    try {
      const g = this.withIndex(indexFile);
      try {
        await g.raw(["read-tree", "HEAD"]);
      } catch {
        /* empty */
      }
      await g.raw(["add", "-A"]);
      // unified diff from snapshot tree to current temp index
      try {
        return await g.raw(["diff", "--no-ext-diff", ref]);
      } catch (err) {
        // git diff exits 1 when differences exist
        const msg = err instanceof Error ? err.message : String(err);
        if (typeof err === "object" && err && "stdout" in err) {
          return String((err as { stdout: string }).stdout);
        }
        // simple-git may throw with stdout on the error
        const anyErr = err as { stdout?: string };
        if (anyErr.stdout) return anyErr.stdout;
        return msg;
      }
    } finally {
      if (existsSync(indexFile)) rmSync(indexFile, { force: true });
    }
  }
}
