import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createCoreFacade } from "@xinhuo/core";
import {
  createFakeModel,
  createFakeStreamFn,
} from "../../core/test/agent/fake-model.js";

/** Seed a demo project/task/run with FakeModel for manual UI verification. */
export async function seedDemo(projectRoot?: string): Promise<{
  projectRoot: string;
  project_id: string;
  task_id: string;
  run_id: string;
  core: ReturnType<typeof createCoreFacade>;
}> {
  const root = projectRoot ?? mkdtempSync(join(tmpdir(), "xinhuo-seed-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "README.md"), "# demo\n");

  const core = createCoreFacade({
    projectRoot: root,
    dbPath: ":memory:",
    shell: "allow",
    stream_fn: createFakeStreamFn([
      {
        kind: "assistant",
        text: "Looking around…",
        toolCalls: [{ name: "ls", arguments: { path: "." } }],
        stopReason: "toolUse",
      },
      { kind: "assistant", text: "Demo run complete.", stopReason: "stop" },
    ]),
    model: createFakeModel(),
  });

  const project = core.createProject({ root_path: root, name: "demo" });
  const task = core.createTask({
    project_id: project.project_id,
    title: "demo task",
  });
  const { run_id } = await core.startRun(task.task_id, {
    endpoint_id: "fake",
    model_id: "fake",
  });
  await core.awaitStart(run_id);

  return {
    projectRoot: root,
    project_id: project.project_id,
    task_id: task.task_id,
    run_id,
    core,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seedDemo().then((r) => {
    console.log(JSON.stringify({ run_id: r.run_id, task_id: r.task_id }, null, 2));
  });
}
