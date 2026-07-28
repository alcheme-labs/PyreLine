import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreFacade } from "@xinhuo/core";
import {
  createFakeModel,
  createFakeStreamFn,
  type FakeTurn,
} from "../../core/test/agent/fake-model.js";
import { createApp } from "../src/app.js";

function setup(script: FakeTurn[] = [
  { kind: "assistant", text: "hello done", stopReason: "stop" },
]) {
  const root = mkdtempSync(join(tmpdir(), "xinhuo-api-"));
  const core = createCoreFacade({
    projectRoot: root,
    dbPath: ":memory:",
    shell: "allow",
    stream_fn: createFakeStreamFn(script),
    model: createFakeModel(),
  });
  const app = createApp({ core });
  return { app, core, root };
}

describe("Command API", () => {
  it("rejects API requests without the configured local control token", async () => {
    const { core } = setup();
    const protectedApp = createApp({ core, controlToken: "demo-secret" });

    const rejected = await protectedApp.request("/api/projects");
    expect(rejected.status).toBe(401);

    const accepted = await protectedApp.request("/api/projects", {
      headers: { authorization: "Bearer demo-secret" },
    });
    expect(accepted.status).toBe(200);
  });

  it("create project → task → run → events include run_completed", async () => {
    const { app, core, root } = setup();

    const projRes = await app.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: root, name: "demo" }),
    });
    expect(projRes.status).toBe(200);
    const project = (await projRes.json()) as { project_id: string };
    expect(project.project_id).toBeTruthy();

    const taskRes = await app.request("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        project_id: project.project_id,
        title: "say hello",
      }),
    });
    expect(taskRes.status).toBe(200);
    const task = (await taskRes.json()) as { task_id: string };
    expect(task.task_id).toBeTruthy();

    const runRes = await app.request(`/api/tasks/${task.task_id}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: { endpoint_id: "fake", model_id: "fake" },
      }),
    });
    expect(runRes.status).toBe(200);
    const { run_id } = (await runRes.json()) as { run_id: string };
    expect(run_id).toBeTruthy();

    await core.awaitStart(run_id);

    let completed = false;
    for (let i = 0; i < 50; i++) {
      const evRes = await app.request(`/api/runs/${run_id}/events`);
      expect(evRes.status).toBe(200);
      const events = (await evRes.json()) as Array<{ type: string }>;
      if (events.some((e) => e.type === "run_completed")) {
        completed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(completed, JSON.stringify(core.listEvents(run_id))).toBe(true);
  });

  it("invalid body returns 400 + ErrorEnvelope", async () => {
    const { app } = setup();
    const res = await app.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "missing-root" }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: { code: string; category: string; message: string };
    };
    expect(body.error.category).toBe("validation");
    expect(body.error.code).toBeTruthy();
    expect(body.error.message).toBeTruthy();
  });

  it("rejects a project outside the server's canonical workspace", async () => {
    const { app } = setup();
    const otherRoot = mkdtempSync(join(tmpdir(), "xinhuo-other-"));
    const res = await app.request("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: otherRoot, name: "other" }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "OUTSIDE_WORKSPACE", category: "validation" },
    });
  });

  it("returns an edit diff for a non-Git desktop workspace", async () => {
    const { app, core, root } = setup([
      {
        kind: "assistant",
        toolCalls: [{
          name: "edit",
          arguments: {
            path: "index.html",
            oldStr: "background: blue",
            newStr: "background: green",
          },
        }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "updated", stopReason: "stop" },
    ]);
    writeFileSync(join(root, "index.html"), "body { background: blue; }\n");
    const project = core.createProject({ root_path: root, name: "demo" });
    const task = core.createTask({ project_id: project.project_id, title: "edit" });
    const { run_id } = await core.startRun(task.task_id, {
      endpoint_id: "fake",
      model_id: "fake",
    });
    await core.awaitStart(run_id);

    const response = await app.request(`/api/runs/${run_id}/diff`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { diff: string };
    expect(body.diff).toContain("-body { background: blue; }");
    expect(body.diff).toContain("+body { background: green; }");
  });

  it("keeps an in-memory failure reason when the failure event cannot persist", async () => {
    const { core, root } = setup([
      {
        kind: "assistant",
        text: "provider unavailable",
        stopReason: "error",
      },
    ]);
    const project = core.createProject({ root_path: root, name: "demo" });
    const task = core.createTask({ project_id: project.project_id, title: "fail" });
    const append = core.events.append.bind(core.events);
    const appendSpy = vi.spyOn(core.events, "append").mockImplementation((input) => {
      if (input.type === "run_failed") {
        throw new Error("database or disk is full");
      }
      return append(input);
    });
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { run_id } = await core.startRun(task.task_id, {
      endpoint_id: "fake",
      model_id: "fake",
    });
    await expect(core.awaitStart(run_id)).resolves.toBeUndefined();

    expect(core.getRun(run_id).meta).toMatchObject({
      status: "failed",
      failure: { retryable: true },
    });
    expect(core.getRun(run_id).meta.failure?.message).toContain("provider unavailable");
    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("failed to persist run error"),
      "database or disk is full",
    );
    appendSpy.mockRestore();
    consoleSpy.mockRestore();
  });
});
