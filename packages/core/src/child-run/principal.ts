import type Database from "better-sqlite3";
import type { CapabilityEnvelope, ErrorEnvelope } from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";
import { crashPoint } from "../kernel/crash-point.js";
import { now } from "../kernel/ids.js";

export type SandboxMode = "trusted_local" | "sandboxed";

export interface ExecutionPrincipal {
  principal_id: string;
  child_run_id: string;
  mode: SandboxMode;
  capability_envelope: CapabilityEnvelope;
  /** R-13: queryable isolation hint */
  isolation_hint: string;
  resource_tokens: Array<{
    token_id: string;
    audience: string;
    scope: string[];
    fencing_token: string;
    child_effect_fence_epoch: number;
    expires_at: number;
  }>;
}

function throwEnvelope(env: ErrorEnvelope): never {
  throw Object.assign(new Error(env.message), env);
}

function intersectCapabilities(
  parent: CapabilityEnvelope,
  delegated: Record<string, unknown>,
): CapabilityEnvelope {
  const allowTools = Array.isArray(delegated.allow_tools)
    ? (delegated.allow_tools as string[]).filter((t) =>
        parent.allow_tools.includes(t),
      )
    : [...parent.allow_tools];
  const denyExtra = Array.isArray(delegated.deny_tools)
    ? (delegated.deny_tools as string[])
    : [];
  const deny = [...new Set([...parent.deny_tools, ...denyExtra])];
  // deny cannot be lifted (R-12)
  const shellRank = { deny: 0, ask: 1, allow: 2 } as const;
  const reqShell =
    typeof delegated.shell === "string" &&
    (delegated.shell === "deny" ||
      delegated.shell === "ask" ||
      delegated.shell === "allow")
      ? delegated.shell
      : parent.shell;
  const shell =
    shellRank[reqShell] <= shellRank[parent.shell] ? reqShell : parent.shell;
  const reqNet =
    typeof delegated.network === "string" &&
    (delegated.network === "deny" ||
      delegated.network === "ask" ||
      delegated.network === "allow")
      ? delegated.network
      : parent.network;
  const network =
    shellRank[reqNet] <= shellRank[parent.network] ? reqNet : parent.network;

  return {
    version: parent.version,
    allow_tools: allowTools.filter((t) => !deny.includes(t)),
    deny_tools: deny,
    fs_read: parent.fs_read,
    fs_write: parent.fs_write,
    shell,
    network,
    secrets_access:
      parent.secrets_access === "deny"
        ? "deny"
        : ((delegated.secrets_access as "deny" | "ask" | undefined) ??
          parent.secrets_access),
  };
}

export class PrincipalIssuer {
  constructor(private readonly db: Database.Database) {}

  issueIdempotent(input: {
    child_run_id: string;
    capability_hash: string;
    parent_envelope: CapabilityEnvelope;
    delegated_scope: Record<string, unknown>;
    mode: SandboxMode;
    fencing_token: string;
    child_effect_fence_epoch: number;
  }): ExecutionPrincipal {
    if (input.mode === "sandboxed") {
      throwEnvelope({
        code: "sandbox_unavailable",
        category: "permission",
        retryable: false,
        message:
          "M1 only implements trusted_local; sandboxed OS isolation unavailable",
        evidence: [input.child_run_id],
        recovery_hint: "use trusted_local or wait for M2",
      });
    }

    const issuance_id = contentHash({
      child_run_id: input.child_run_id,
      capability_hash: input.capability_hash,
    });

    const existing = this.db
      .prepare(
        `SELECT issuance_id, receipt_json, status FROM child_credential_issuance
         WHERE issuance_id = ?`,
      )
      .get(issuance_id) as
      | { issuance_id: string; receipt_json: string | null; status: string }
      | undefined;

    if (existing?.status === "issued" && existing.receipt_json) {
      return JSON.parse(existing.receipt_json) as ExecutionPrincipal;
    }

    const capability_envelope = intersectCapabilities(
      input.parent_envelope,
      input.delegated_scope,
    );
    const token_id = contentHash({
      issuance_id,
      fencing_token: input.fencing_token,
      epoch: input.child_effect_fence_epoch,
    });

    const principal: ExecutionPrincipal = {
      principal_id: issuance_id,
      child_run_id: input.child_run_id,
      mode: "trusted_local",
      capability_envelope,
      isolation_hint: "trusted_local:logical_isolation",
      resource_tokens: [
        {
          token_id,
          audience: input.child_run_id,
          scope: Object.keys(input.delegated_scope),
          fencing_token: input.fencing_token,
          child_effect_fence_epoch: input.child_effect_fence_epoch,
          expires_at: now() + 24 * 60 * 60 * 1000,
        },
      ],
    };

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO child_credential_issuance
           (issuance_id, child_run_id, intent_json, receipt_json, status, created_at)
           VALUES (?, ?, ?, NULL, 'pending', ?)`,
        )
        .run(
          issuance_id,
          input.child_run_id,
          JSON.stringify({
            capability_hash: input.capability_hash,
            mode: input.mode,
          }),
          now(),
        );
    }

    crashPoint("after_credential_issue_before_receipt");

    this.db
      .prepare(
        `UPDATE child_credential_issuance
         SET receipt_json = ?, status = 'issued'
         WHERE issuance_id = ?`,
      )
      .run(JSON.stringify(principal), issuance_id);

    return principal;
  }

  revoke(child_run_id: string): void {
    this.db
      .prepare(
        `UPDATE child_credential_issuance SET status = 'revoked'
         WHERE child_run_id = ? AND status = 'issued'`,
      )
      .run(child_run_id);
  }

  getByChild(child_run_id: string): ExecutionPrincipal | null {
    const row = this.db
      .prepare(
        `SELECT receipt_json FROM child_credential_issuance
         WHERE child_run_id = ? AND status = 'issued'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(child_run_id) as { receipt_json: string | null } | undefined;
    if (!row?.receipt_json) return null;
    return JSON.parse(row.receipt_json) as ExecutionPrincipal;
  }
}
