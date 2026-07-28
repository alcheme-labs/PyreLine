import { resolve, sep, relative, isAbsolute } from "node:path";
import type {
  ApprovalEnvelope,
  CapabilityEnvelope,
} from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import type { ApprovalPolicyMode } from "./approval-policy.js";
import type { XhTool } from "./tools/index.js";

export type PermissionVerdict =
  | { decision: "allow" }
  | { decision: "deny"; reason: string }
  | {
      decision: "ask";
      approval_draft: Omit<
        ApprovalEnvelope,
        "approval_id" | "decision" | "decided_by" | "decided_at"
      >;
    };

type Tri = "deny" | "ask" | "allow";

const TRI_RANK: Record<Tri, number> = { deny: 0, ask: 1, allow: 2 };

function strictestTri(a: Tri, b: Tri): Tri {
  return TRI_RANK[a] <= TRI_RANK[b] ? a : b;
}

function strictestSecrets(
  a: "deny" | "ask",
  b: "deny" | "ask",
): "deny" | "ask" {
  return a === "deny" || b === "deny" ? "deny" : "ask";
}

/** Convert simple glob to RegExp (**, *, ?). */
function globToRegExp(glob: string): RegExp {
  let i = 0;
  let out = "^";
  while (i < glob.length) {
    if (glob.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 3;
    } else if (glob[i] === "*" && glob[i + 1] === "*") {
      out += ".*";
      i += 2;
    } else if (glob[i] === "*") {
      out += "[^/]*";
      i += 1;
    } else if (glob[i] === "?") {
      out += "[^/]";
      i += 1;
    } else {
      const ch = glob[i]!;
      if (/[.+^${}()|[\]\\]/.test(ch)) out += "\\" + ch;
      else out += ch;
      i += 1;
    }
  }
  out += "$";
  return new RegExp(out);
}

function globCovers(pattern: string, target: string): boolean {
  if (pattern === target) return true;
  if (pattern === "**/*" || pattern === "**") return true;
  const re = globToRegExp(pattern);
  if (re.test(target)) return true;
  // pattern covers a more-specific glob if every concrete path matching target would match pattern
  // Approximate: strip trailing /** and check prefix, or match target as path-like
  const stripped = target.replace(/\/\*\*$/, "/").replace(/\*$/, "");
  if (stripped !== target && re.test(stripped + "x")) return true;
  // If target is a glob, check whether pattern matches a representative path under target
  const sample = target
    .replace(/\*\*/g, "a/b")
    .replace(/\*/g, "x")
    .replace(/\?/g, "y");
  return re.test(sample) && sample.includes("/") === target.includes("/");
}

function intersectGlobs(sets: string[][]): string[] {
  if (sets.length === 0) return [];
  const candidates = [...new Set(sets.flat())];
  return candidates.filter((p) =>
    sets.every((layer) => layer.some((q) => globCovers(q, p))),
  );
}

function intersectStrings(sets: string[][]): string[] {
  if (sets.length === 0) return [];
  return sets.reduce((acc, cur) => acc.filter((x) => cur.includes(x)));
}

export function intersectEnvelopes(
  envs: CapabilityEnvelope[],
): CapabilityEnvelope {
  if (envs.length === 0) {
    throw new Error("intersectEnvelopes requires at least one envelope");
  }
  const first = envs[0]!;
  let shell: Tri = first.shell;
  let network: Tri = first.network;
  let secrets: "deny" | "ask" = first.secrets_access;
  const deny = new Set<string>();
  for (const e of envs) {
    shell = strictestTri(shell, e.shell);
    network = strictestTri(network, e.network);
    secrets = strictestSecrets(secrets, e.secrets_access);
    for (const t of e.deny_tools) deny.add(t);
  }
  return {
    version: Math.max(...envs.map((e) => e.version)),
    allow_tools: intersectStrings(envs.map((e) => e.allow_tools)),
    deny_tools: [...deny],
    fs_read: intersectGlobs(envs.map((e) => e.fs_read)),
    fs_write: intersectGlobs(envs.map((e) => e.fs_write)),
    shell,
    network,
    secrets_access: secrets,
  };
}

const SECRET_PATTERNS = [".env*", "**/*.pem", "**/id_rsa*", "**/credentials*"];

function matchesSecret(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/");
  const base = norm.split("/").pop() ?? norm;
  return SECRET_PATTERNS.some((p) => {
    const re = globToRegExp(p);
    return re.test(norm) || re.test(base);
  });
}

function extractPath(params: unknown): string | undefined {
  if (!params || typeof params !== "object") return undefined;
  const o = params as Record<string, unknown>;
  if (typeof o.path === "string") return o.path;
  return undefined;
}

function resolveAgainstRoot(projectRoot: string, p: string): string {
  return isAbsolute(p) ? resolve(p) : resolve(projectRoot, p);
}

function isOutsideProject(projectRoot: string, abs: string): boolean {
  const root = resolve(projectRoot);
  return abs !== root && !abs.startsWith(root + sep);
}

function toProjectRelative(projectRoot: string, abs: string): string {
  const root = resolve(projectRoot);
  if (abs === root) return ".";
  if (abs.startsWith(root + sep)) return relative(root, abs);
  return abs;
}

const DANGEROUS: RegExp[] = [
  /\brm\s+(-[a-zA-Z]*f[a-zA-Z]*\s+|.*\s--force\b)/,
  /\brm\s+-rf\b/,
  /\brm\s+-fr\b/,
  /\bsudo\b/,
  /\bcurl\b.*\|\s*(ba)?sh\b/,
  />\s*\/dev\//,
];

function isDangerousCommand(text: string): boolean {
  return DANGEROUS.some((re) => re.test(text));
}

function looksLikeNetwork(text: string): boolean {
  return /\b(curl|wget|nc|ncat|ssh|scp|sftp|ftp|http:\/\/|https:\/\/|npm\s+publish|pip\s+install|git\s+(push|pull|fetch|clone))\b/i.test(
    text,
  );
}

function isNetworkGit(toolName: string, params: unknown): boolean {
  if (toolName !== "git" || !params || typeof params !== "object") return false;
  const args = (params as { args?: unknown }).args;
  if (!Array.isArray(args) || args.length === 0) return false;
  const sub = String(args[0] ?? "").toLowerCase();
  return [
    "push",
    "pull",
    "fetch",
    "clone",
    "ls-remote",
    "submodule",
  ].includes(sub);
}

function shellCommandText(toolName: string, params: unknown): string {
  if (!params || typeof params !== "object") return "";
  const o = params as Record<string, unknown>;
  if (toolName === "bash" && typeof o.command === "string") return o.command;
  if (toolName === "git" && Array.isArray(o.args)) {
    return ["git", ...o.args.map(String)].join(" ");
  }
  return "";
}

function makeAskDraft(params: unknown): Omit<
  ApprovalEnvelope,
  "approval_id" | "decision" | "decided_by" | "decided_at"
> {
  return {
    proposal_hash: "",
    run_id: "",
    node_id: "",
    execution_id: "",
    execution_plan_hash: "",
    run_contract_version: "",
    lineage_epoch: 0,
    fencing_token: "",
    state_version: 0,
    capability_envelope_hash: "",
    exact_parameters_hash: contentHash(params),
    expires_at: 0,
    single_use: true,
  };
}

const WRITE_TOOLS = new Set(["write", "edit"]);
const READ_PATH_TOOLS = new Set(["read", "ls", "edit", "write"]);

export function evaluateToolCall(input: {
  envelope: CapabilityEnvelope;
  tool: XhTool;
  params: unknown;
  project_root: string;
  /** Workbench rule: request | assist (default) | full */
  approval_policy?: ApprovalPolicyMode;
}): PermissionVerdict {
  const { envelope, tool, params, project_root } = input;
  const policy: ApprovalPolicyMode = input.approval_policy ?? "assist";
  const name = tool.name;
  const ask = (): PermissionVerdict => ({
    decision: "ask",
    approval_draft: makeAskDraft(params),
  });

  // 1. deny_tools / allow_tools
  if (envelope.deny_tools.includes(name)) {
    return { decision: "deny", reason: `tool denied: ${name}` };
  }
  if (!envelope.allow_tools.includes(name)) {
    return { decision: "deny", reason: `tool not allowed: ${name}` };
  }

  // 2. path checks
  const pathParam = extractPath(params);
  if (pathParam !== undefined && READ_PATH_TOOLS.has(name)) {
    const abs = resolveAgainstRoot(project_root, pathParam);
    const outside = isOutsideProject(project_root, abs);
    if (outside) {
      if (policy === "full") return { decision: "allow" };
      if (WRITE_TOOLS.has(name)) {
        if (policy === "request") return ask();
        return { decision: "deny", reason: "write outside project" };
      }
      return ask();
    }

    // 3. secrets
    const rel = toProjectRelative(project_root, abs);
    if (matchesSecret(rel) || matchesSecret(pathParam)) {
      if (envelope.secrets_access === "deny") {
        return { decision: "deny", reason: "secrets access denied" };
      }
      if (policy === "full") return { decision: "allow" };
      return ask();
    }
  }

  // 4. bash/git shell policy
  if (name === "bash" || name === "git") {
    if (envelope.shell === "deny") {
      return { decision: "deny", reason: "shell denied" };
    }
    const cmd = shellCommandText(name, params);
    if (policy === "full") {
      return { decision: "allow" };
    }
    if (envelope.shell === "ask") {
      return ask();
    }
    if (isDangerousCommand(cmd)) {
      return ask();
    }
    // request: ask whenever shell can reach the network (envelope not fully allow,
    // or command/git subcommand looks networked)
    if (
      policy === "request" &&
      (envelope.network !== "allow" ||
        looksLikeNetwork(cmd) ||
        isNetworkGit(name, params))
    ) {
      return ask();
    }
  }

  // 5. allow
  return { decision: "allow" };
}
