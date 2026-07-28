import { describe, expect, it } from "vitest";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { CapabilityEnvelope, DataEnvelope } from "@xinhuo/contracts";
import { openDb } from "../../src/kernel/db.js";
import { migrate } from "../../src/kernel/migrate.js";
import { EventStore } from "../../src/kernel/event-store.js";
import { EffectJournal } from "../../src/kernel/effect-journal.js";
import { ApprovalStore } from "../../src/kernel/approval-store.js";
import { contentHash } from "../../src/kernel/canonical.js";
import { newId, now } from "../../src/kernel/ids.js";
import {
  localFsOperations,
  localShellOperations,
} from "../../src/agent/operations.js";
import { buildToolset } from "../../src/agent/tools/index.js";
import { evaluateToolCall } from "../../src/agent/permission.js";
import { HookPipeline } from "../../src/agent/hooks.js";
import { deviationGuardHook } from "../../src/agent/deviation-guard.js";
import {
  createModelNode,
  type ModelNodeAdapter,
  type NodeExecutionContext,
} from "../../src/agent/model-node.js";
import { ProviderRegistry } from "../../src/agent/pi/provider-registry.js";
import {
  createFakeModel,
  createFakeStreamFn,
  type FakeTurn,
} from "./fake-model.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(__dirname, "../../migrations");

function envelope(): CapabilityEnvelope {
  return {
    version: 1,
    allow_tools: ["read", "write", "edit", "ls", "glob", "grep", "bash", "git"],
    deny_tools: [],
    fs_read: ["**/*"],
    fs_write: ["**/*"],
    shell: "allow",
    network: "deny",
    secrets_access: "deny",
  };
}

function loopCfg() {
  return {
    mode: "tool_loop" as const,
    model: { endpoint_id: "fake", model_id: "fake-model" },
    system_prompt: "sys",
  };
}

function setup(scriptTurns: FakeTurn[]) {
  const script = createFakeStreamFn(scriptTurns);
  const db = openDb({ path: ":memory:" });
  migrate(db, MIGRATIONS);
  db.prepare(
    `INSERT INTO run_meta (run_id, lineage_id, status, run_contract, execution_plan, state_version, created_at, updated_at)
     VALUES ('r1', 'l1', 'running', '{}', '{}', 1, 1, 1)`,
  ).run();
  const root = mkdtempSync(join(tmpdir(), "xinhuo-mn-"));
  const fs = localFsOperations(root);
  const shell = localShellOperations();
  const tools = buildToolset({ fs, shell, projectRoot: root });
  const events = new EventStore(db);
  const effects = new EffectJournal(db);
  const approvals = new ApprovalStore(db);
  const hooks = new HookPipeline([deviationGuardHook({ db })], events);
  const providers = new ProviderRegistry([]);
  const node = createModelNode({
    providers,
    tools,
    hooks,
    permission: evaluateToolCall,
    effects,
    approvals,
    events,
    db,
  });
  const cap = envelope();
  const ctx: NodeExecutionContext = {
    run_id: "r1",
    node_id: "model",
    execution_id: "exec1",
    execution_plan_hash: "sha256:plan",
    run_contract_version: "1",
    state_version: 1,
    lineage_epoch: 1,
    fencing_token: "ft1",
    capability_envelope: cap,
    capability_envelope_hash: contentHash(cap),
    budget: { max_tool_calls: 20 },
    project_root: root,
    abort_signal: new AbortController().signal,
    goal_spine_version: 1,
    fs,
    shell,
    stream_fn: script,
    model: createFakeModel(),
    model_config: loopCfg(),
  };
  return { db, root, fs, tools, events, effects, approvals, hooks, node, ctx, providers };
}

function userInput(text: string): DataEnvelope {
  return {
    envelope_id: newId(),
    schema_ref: "user_message",
    schema_version: "1",
    payload: { text },
    producer: { run_id: "r1", node_id: "start", execution_id: "e0" },
    target_binding_ref: "model.in",
    sequence: 0,
    content_hash: contentHash({ text }),
    provenance: [],
    goal_spine_version: 1,
    created_at: now(),
    sensitivity: "internal",
  };
}

describe("ModelNode completion (R-2)", () => {
  it("single call, no tools, validates output_schema", async () => {
    const { node, ctx } = setup([
      { kind: "assistant", text: '{"ok":true}', stopReason: "stop" },
    ]);
    ctx.model_config = {
      mode: "completion",
      model: { endpoint_id: "fake", model_id: "fake-model" },
      system_prompt: "sys",
      output_schema: z.object({ ok: z.boolean() }),
    };
    const result = await node.execute(ctx, [userInput("hi")]);
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(result.outputs[0]?.schema_ref).toBe("completion_proposal");
  });

  it("completion mode does not expose tools", async () => {
    const { node, ctx, effects } = setup([
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo x" } }],
        stopReason: "toolUse",
      },
    ]);
    ctx.model_config = {
      mode: "completion",
      model: { endpoint_id: "fake", model_id: "fake" },
      system_prompt: "sys",
    };
    const result = await node.execute(ctx, [userInput("hi")]);
    expect(result.status).toBe("completed");
    expect(effects.findUnsettled()).toHaveLength(0);
  });
});

describe("ModelNode tool_loop", () => {
  it("1-2: deny returns error observation without effect", async () => {
    const { node, ctx, effects } = setup([
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo hi" } }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "done", stopReason: "stop" },
    ]);
    ctx.capability_envelope = {
      ...ctx.capability_envelope,
      deny_tools: ["bash"],
      allow_tools: ["read"],
    };
    const result = await node.execute(ctx, [userInput("run")]);
    expect(result.status).toBe("completed");
    expect(effects.findUnsettled()).toHaveLength(0);
  });

  it("2: ask suspends with resume_token", async () => {
    const { node, ctx, approvals } = setup([
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo hi" } }],
        stopReason: "toolUse",
      },
    ]);
    ctx.capability_envelope = { ...ctx.capability_envelope, shell: "ask" };
    const result = await node.execute(ctx, [userInput("run")]);
    expect(result.status).toBe("suspended");
    if (result.status !== "suspended") return;
    expect(result.resume_token.length).toBeGreaterThan(0);
    expect(approvals.listPending()).toHaveLength(1);
  });

  it("3: non-read_only tools go through EffectJournal", async () => {
    const { node, ctx, db } = setup([
      {
        kind: "assistant",
        toolCalls: [
          { name: "write", arguments: { path: "a.txt", content: "x" } },
        ],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "ok", stopReason: "stop" },
    ]);
    await node.execute(ctx, [userInput("w")]);
    const row = db
      .prepare(`SELECT idempotency_key, status FROM effect_journal LIMIT 1`)
      .get() as { idempotency_key: string; status: string } | undefined;
    expect(row?.status).toBe("settled");
    expect(row?.idempotency_key).toBe("r1:exec1:0");
  });

  it("4: before_tool block fails tool (R-16)", async () => {
    const turns: FakeTurn[] = [
      {
        kind: "assistant",
        toolCalls: [{ name: "read", arguments: { path: "missing.txt" } }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "stopped", stopReason: "stop" },
    ];
    const { db, events, tools, effects, approvals, providers } = setup(turns);
    for (let i = 0; i < 3; i++) {
      events.append({
        run_id: "r1",
        type: "tool_settled",
        payload: {
          tool_name: "read",
          request_hash: contentHash({ path: "missing.txt" }),
          ok: false,
        },
      });
    }
    const hooks = new HookPipeline([deviationGuardHook({ db })], events);
    const node = createModelNode({
      providers,
      tools,
      hooks,
      permission: evaluateToolCall,
      effects,
      approvals,
      events,
      db,
    });
    const { ctx } = setup(turns);
    ctx.stream_fn = createFakeStreamFn(turns);
    const result = await node.execute(ctx, [userInput("r")]);
    expect(result.status).toBe("completed");
  });

  it("5: length stop does not execute tools (CORE-006)", async () => {
    const { node, ctx, fs, db } = setup([
      {
        kind: "assistant",
        toolCalls: [
          { name: "write", arguments: { path: "b.txt", content: "nope" } },
        ],
        stopReason: "length",
      },
      { kind: "assistant", text: "retry done", stopReason: "stop" },
    ]);
    await node.execute(ctx, [userInput("x")]);
    const n = (
      db.prepare(`SELECT COUNT(*) AS c FROM effect_journal`).get() as {
        c: number;
      }
    ).c;
    expect(n).toBe(0);
    await expect(fs.read("b.txt")).rejects.toThrow();
  });

  it("6-7: usage + completion_proposal; no ledger write (R-14)", async () => {
    const { node, ctx, db } = setup([
      {
        kind: "assistant",
        text: "hello",
        stopReason: "stop",
        usage: { input: 11, output: 7 },
      },
    ]);
    const result = await node.execute(ctx, [userInput("hi")]);
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(
      result.outputs.some((o) => o.schema_ref === "completion_proposal"),
    ).toBe(true);
    expect(result.state_patch["control.usage"]).toMatchObject({
      tokens: expect.any(Number),
      tool_calls: expect.any(Number),
    });
    const ledger = db
      .prepare(`SELECT COUNT(*) AS c FROM outbox WHERE kind LIKE '%ledger%'`)
      .get() as { c: number };
    expect(ledger.c).toBe(0);
  });

  it("8: resume after approval executes tool", async () => {
    const { node, ctx, approvals } = setup([
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo resumed" } }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "finished", stopReason: "stop" },
    ]);
    ctx.capability_envelope = { ...ctx.capability_envelope, shell: "ask" };
    const sus = await node.execute(ctx, [userInput("x")]);
    expect(sus.status).toBe("suspended");
    if (sus.status !== "suspended") return;
    const pending = approvals.listPending()[0]!;
    approvals.decide(pending.approval_id, "approved", "tester");
    ctx.capability_envelope = { ...ctx.capability_envelope, shell: "allow" };
    // fresh stream for continue after resume tool
    ctx.stream_fn = createFakeStreamFn([
      { kind: "assistant", text: "finished", stopReason: "stop" },
    ]);
    const resumed = await node.resume(ctx, sus.resume_token);
    expect(resumed.status).toBe("completed");
  });

  it("8b: resume consumeCas failure re-asks", async () => {
    const { node, ctx, approvals } = setup([
      {
        kind: "assistant",
        toolCalls: [{ name: "bash", arguments: { command: "echo x" } }],
        stopReason: "toolUse",
      },
    ]);
    ctx.capability_envelope = { ...ctx.capability_envelope, shell: "ask" };
    const sus = await node.execute(ctx, [userInput("x")]);
    expect(sus.status).toBe("suspended");
    if (sus.status !== "suspended") return;
    const pending = approvals.listPending()[0]!;
    approvals.decide(pending.approval_id, "approved", "tester");
    const badCtx = { ...ctx, state_version: 999 };
    const again = await node.resume(badCtx, sus.resume_token);
    expect(again.status).toBe("suspended");
  });

  it("9: steer injects at turn boundary (AC-005)", async () => {
    let sawSteer = false;
    const { node, ctx, events } = setup([
      {
        kind: "assistant",
        toolCalls: [{ name: "ls", arguments: { path: "." } }],
        stopReason: "toolUse",
      },
      {
        kind: "factory",
        create: (c) => {
          const texts = c.messages
            .filter((m) => m.role === "user")
            .flatMap((m) =>
              typeof m.content === "string"
                ? [m.content]
                : m.content
                    .filter((b) => b.type === "text")
                    .map((b) => (b as { text: string }).text),
            );
          sawSteer = texts.some((t) => t.includes("STEER:"));
          return { kind: "assistant", text: "ok", stopReason: "stop" };
        },
      },
    ]);
    (node as ModelNodeAdapter).steer(ctx.run_id, "go left");
    const result = await node.execute(ctx, [userInput("x")]);
    expect(result.status).toBe("completed");
    expect(sawSteer).toBe(true);
    expect(
      events.listByRun("r1").some((e) => e.type === "steer_injected"),
    ).toBe(true);
  });

  it("cancel returns cancelled", async () => {
    const { node, ctx } = setup([]);
    const r = await node.cancel(ctx, "user_cancel");
    expect(r.status).toBe("cancelled");
  });
});
