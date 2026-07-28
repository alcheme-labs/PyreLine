import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreFacade } from "@xinhuo/core";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../../core/test/agent/fake-model.js";
import { createApp } from "../src/app.js";

async function waitFor(
  pred: () => boolean | Promise<boolean>,
  ms = 3000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timeout");
}

describe("approval queue", () => {
  it("ask → pending → approve → resume completes (AC-010)", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-appr-"));
    writeFileSync(join(root, "hello.txt"), "hi\n");
    const core = createCoreFacade({
      projectRoot: root,
      dbPath: ":memory:",
      shell: "ask",
      stream_fn: createFakeStreamFn([
        {
          kind: "assistant",
          toolCalls: [{ name: "bash", arguments: { command: "echo hi" } }],
          stopReason: "toolUse",
        },
        { kind: "assistant", text: "done after approve", stopReason: "stop" },
      ]),
      model: createFakeModel(),
    });
    const app = createApp({ core });

    const project = core.createProject({ root_path: root, name: "p" });
    const task = core.createTask({
      project_id: project.project_id,
      title: "bash ask",
    });
    const { run_id } = await core.startRun(task.task_id, {
      endpoint_id: "fake",
      model_id: "fake",
    });
    await core.awaitStart(run_id);

    expect(
      core.getRun(run_id).meta.status,
      JSON.stringify(core.listEvents(run_id)),
    ).toBe("suspended");

    await waitFor(() => core.getRun(run_id).meta.status === "suspended");

    const pendingRes = await app.request("/api/approvals/pending");
    expect(pendingRes.status).toBe(200);
    const pending = (await pendingRes.json()) as Array<{
      approval_id: string;
      run_id: string;
    }>;
    expect(pending.length).toBeGreaterThanOrEqual(1);
    const approval = pending.find((a) => a.run_id === run_id)!;
    expect(approval).toBeTruthy();

    // replace stream for post-tool continuation
    core.executor.setStreamFn(
      createFakeStreamFn([
        { kind: "assistant", text: "done after approve", stopReason: "stop" },
      ]),
    );

    const decideRes = await app.request(
      `/api/approvals/${approval.approval_id}/decide`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved" }),
      },
    );
    expect(decideRes.status).toBe(200);

    await waitFor(() => core.getRun(run_id).meta.status === "completed");

    const dup = await app.request(
      `/api/approvals/${approval.approval_id}/decide`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved" }),
      },
    );
    expect(dup.status).toBe(409);
  });

  it("deny → tool is_error observation and run continues", async () => {
    const root = mkdtempSync(join(tmpdir(), "xinhuo-deny-"));
    const core = createCoreFacade({
      projectRoot: root,
      dbPath: ":memory:",
      shell: "ask",
      stream_fn: createFakeStreamFn([
        {
          kind: "assistant",
          toolCalls: [{ name: "bash", arguments: { command: "echo hi" } }],
          stopReason: "toolUse",
        },
        { kind: "assistant", text: "continued after deny", stopReason: "stop" },
      ]),
      model: createFakeModel(),
    });
    const app = createApp({ core });

    const project = core.createProject({ root_path: root, name: "p" });
    const task = core.createTask({
      project_id: project.project_id,
      title: "bash deny",
    });
    const { run_id } = await core.startRun(task.task_id, {
      endpoint_id: "fake",
      model_id: "fake",
    });
    await core.awaitStart(run_id);
    expect(
      core.getRun(run_id).meta.status,
      JSON.stringify(core.listEvents(run_id)),
    ).toBe("suspended");
    await waitFor(() => core.getRun(run_id).meta.status === "suspended");

    const pending = core.listPendingApprovals();
    const approval = pending[0]!;

    core.executor.setStreamFn(
      createFakeStreamFn([
        { kind: "assistant", text: "continued after deny", stopReason: "stop" },
      ]),
    );

    const decideRes = await app.request(
      `/api/approvals/${approval.approval_id}/decide`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "denied" }),
      },
    );
    expect(decideRes.status).toBe(200);

    await waitFor(() => core.getRun(run_id).meta.status === "completed");

    const events = core.listEvents(run_id);
    expect(events.some((e) => e.type === "tool_denied")).toBe(true);
    expect(core.getRun(run_id).meta.status).toBe("completed");
  });
});
