import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { CapabilityEnvelope } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { contentHash } from "../../src/kernel/canonical.js";
import { PrincipalIssuer } from "../../src/child-run/principal.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function setup() {
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  return { db, issuer: new PrincipalIssuer(db) };
}

const parent: CapabilityEnvelope = {
  version: 1,
  allow_tools: ["read", "write", "bash"],
  deny_tools: ["bash"],
  fs_read: ["**/*"],
  fs_write: ["**/*"],
  shell: "ask",
  network: "deny",
  secrets_access: "deny",
};

describe("PrincipalIssuer", () => {
  it("issues trusted_local with isolation_hint (R-13)", () => {
    const { issuer } = setup();
    const p = issuer.issueIdempotent({
      child_run_id: "cr1",
      capability_hash: contentHash(parent),
      parent_envelope: parent,
      delegated_scope: { allow_tools: ["read", "bash"], shell: "allow" },
      mode: "trusted_local",
      fencing_token: "ft",
      child_effect_fence_epoch: 0,
    });
    expect(p.mode).toBe("trusted_local");
    expect(p.isolation_hint).toContain("trusted_local");
    expect(p.capability_envelope.allow_tools).toEqual(["read"]);
    expect(p.capability_envelope.shell).toBe("ask");
    expect(p.capability_envelope.deny_tools).toContain("bash");
  });

  it("sandboxed returns sandbox_unavailable", () => {
    const { issuer } = setup();
    try {
      issuer.issueIdempotent({
        child_run_id: "cr1",
        capability_hash: "h",
        parent_envelope: parent,
        delegated_scope: {},
        mode: "sandboxed",
        fencing_token: "ft",
        child_effect_fence_epoch: 0,
      });
      expect.fail("expected throw");
    } catch (e) {
      expect((e as { code: string }).code).toBe("sandbox_unavailable");
    }
  });

  it("idempotent reuse of receipt (R-32)", () => {
    const { issuer } = setup();
    const input = {
      child_run_id: "cr1",
      capability_hash: contentHash(parent),
      parent_envelope: parent,
      delegated_scope: {},
      mode: "trusted_local" as const,
      fencing_token: "ft",
      child_effect_fence_epoch: 0,
    };
    const a = issuer.issueIdempotent(input);
    const b = issuer.issueIdempotent(input);
    expect(a.principal_id).toBe(b.principal_id);
    expect(a.resource_tokens[0]?.token_id).toBe(b.resource_tokens[0]?.token_id);
  });

  it("revoke invalidates issued credentials", () => {
    const { issuer } = setup();
    issuer.issueIdempotent({
      child_run_id: "cr1",
      capability_hash: contentHash(parent),
      parent_envelope: parent,
      delegated_scope: {},
      mode: "trusted_local",
      fencing_token: "ft",
      child_effect_fence_epoch: 0,
    });
    issuer.revoke("cr1");
    expect(issuer.getByChild("cr1")).toBeNull();
  });
});
