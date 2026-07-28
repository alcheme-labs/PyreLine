import { describe, expect, it } from "vitest";
import type { CapabilityEnvelope } from "@xinhuo/contracts";
import { contentHash } from "../../src/kernel/canonical.js";
import {
  evaluateToolCall,
  intersectEnvelopes,
} from "../../src/agent/permission.js";
import type { XhTool } from "../../src/agent/tools/index.js";

function env(partial: Partial<CapabilityEnvelope>): CapabilityEnvelope {
  return {
    version: 1,
    allow_tools: ["read", "write", "edit", "ls", "glob", "grep", "bash", "git"],
    deny_tools: [],
    fs_read: ["**/*"],
    fs_write: ["**/*"],
    shell: "allow",
    network: "deny",
    secrets_access: "deny",
    ...partial,
  };
}

function tool(name: string): XhTool {
  return {
    name,
    description: name,
    params_schema: {} as XhTool["params_schema"],
    effect_profile: "read_only",
    execute: async () => ({ content: "" }),
  };
}

describe("intersectEnvelopes", () => {
  it("parent deny + child allow keeps deny (AC-009)", () => {
    const parent = env({ shell: "deny", deny_tools: ["bash"], allow_tools: ["read"] });
    const child = env({
      shell: "allow",
      allow_tools: ["read", "bash"],
      deny_tools: [],
    });
    const out = intersectEnvelopes([parent, child]);
    expect(out.shell).toBe("deny");
    expect(out.deny_tools).toContain("bash");
    expect(out.allow_tools).toEqual(["read"]);
    expect(out.allow_tools).not.toContain("bash");
  });

  it("takes strictest of shell/network/secrets", () => {
    const out = intersectEnvelopes([
      env({ shell: "ask", network: "allow", secrets_access: "ask" }),
      env({ shell: "allow", network: "ask", secrets_access: "deny" }),
    ]);
    expect(out.shell).toBe("ask");
    expect(out.network).toBe("ask");
    expect(out.secrets_access).toBe("deny");
  });

  it("intersects fs globs by coverage", () => {
    const out = intersectEnvelopes([
      env({ fs_read: ["**/*"], fs_write: ["**/*"] }),
      env({ fs_read: ["src/**"], fs_write: ["src/**"] }),
    ]);
    expect(out.fs_read).toEqual(["src/**"]);
    expect(out.fs_write).toEqual(["src/**"]);
  });
});

describe("evaluateToolCall", () => {
  const root = "/tmp/xinhuo-project";

  it("denies tool in deny_tools or not in allow_tools", () => {
    const envelope = env({ allow_tools: ["read"], deny_tools: ["bash"] });
    expect(
      evaluateToolCall({
        envelope,
        tool: tool("bash"),
        params: { command: "echo" },
        project_root: root,
      }).decision,
    ).toBe("deny");
    expect(
      evaluateToolCall({
        envelope,
        tool: tool("write"),
        params: { path: "a.txt", content: "x" },
        project_root: root,
      }).decision,
    ).toBe("deny");
  });

  it("denies write outside project", () => {
    const v = evaluateToolCall({
      envelope: env(),
      tool: tool("write"),
      params: { path: "/etc/passwd", content: "x" },
      project_root: root,
    });
    expect(v.decision).toBe("deny");
  });

  it("asks for read outside project", () => {
    const v = evaluateToolCall({
      envelope: env(),
      tool: tool("read"),
      params: { path: "/etc/hosts" },
      project_root: root,
    });
    expect(v.decision).toBe("ask");
  });

  it("denies .env read when secrets_access=deny (default)", () => {
    const v = evaluateToolCall({
      envelope: env({ secrets_access: "deny" }),
      tool: tool("read"),
      params: { path: ".env" },
      project_root: root,
    });
    expect(v.decision).toBe("deny");
  });

  it("asks for .env read when secrets_access=ask", () => {
    const v = evaluateToolCall({
      envelope: env({ secrets_access: "ask" }),
      tool: tool("read"),
      params: { path: ".env" },
      project_root: root,
    });
    expect(v.decision).toBe("ask");
  });

  it("asks for dangerous rm -rf even when shell=allow", () => {
    const v = evaluateToolCall({
      envelope: env({ shell: "allow" }),
      tool: tool("bash"),
      params: { command: "rm -rf /" },
      project_root: root,
    });
    expect(v.decision).toBe("ask");
  });

  it("ask verdict exact_parameters_hash matches contentHash(params) (R-10)", () => {
    const params = { command: "rm -rf /tmp/x" };
    const v = evaluateToolCall({
      envelope: env({ shell: "ask" }),
      tool: tool("bash"),
      params,
      project_root: root,
    });
    expect(v.decision).toBe("ask");
    if (v.decision !== "ask") throw new Error("expected ask");
    expect(v.approval_draft.exact_parameters_hash).toBe(contentHash(params));
    const changed = evaluateToolCall({
      envelope: env({ shell: "ask" }),
      tool: tool("bash"),
      params: { command: "rm -rf /tmp/y" },
      project_root: root,
    });
    expect(changed.decision).toBe("ask");
    if (changed.decision !== "ask") throw new Error("expected ask");
    expect(changed.approval_draft.exact_parameters_hash).not.toBe(
      v.approval_draft.exact_parameters_hash,
    );
  });

  it("allows safe read inside project", () => {
    const v = evaluateToolCall({
      envelope: env(),
      tool: tool("read"),
      params: { path: "src/a.ts" },
      project_root: root,
    });
    expect(v.decision).toBe("allow");
  });
});
