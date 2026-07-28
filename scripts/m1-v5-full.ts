import {
  createCoreFacade,
  loadEndpoints,
  endpointsTemplatePath,
} from "../packages/core/src/index.ts";

const projectRoot = process.cwd();

async function loadEnv() {
  const { readFileSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const envFile = join(projectRoot, ".xinhuo/.env");
  if (!existsSync(envFile)) return;
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    )
      v = v.slice(1, -1);
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

async function main() {
  await loadEnv();
  const { writeFileSync, existsSync, readFileSync, mkdirSync } = await import(
    "node:fs"
  );
  const { join } = await import("node:path");

  const scratchDir = join(projectRoot, "scratch");
  mkdirSync(scratchDir, { recursive: true });
  const target = join(scratchDir, "slugify.ts");
  // start from an empty seed so the agent must edit/create
  if (existsSync(target)) writeFileSync(target, "");

  const endpoints = loadEndpoints(endpointsTemplatePath(projectRoot));
  const core = createCoreFacade({ projectRoot, endpoints });

  const project = core.createProject({
    root_path: projectRoot,
    name: `m1-v5-full-${Date.now()}`,
  });
  const task = core.createTask({
    project_id: project.project_id,
    title:
      "在 scratch/slugify.ts 写并导出函数 slugify(input: string): string，" +
      "把字符串转小写、空格换成连字符、去掉非字母数字连字符字符。完成后即可结束。",
  });

  const { run_id } = await core.startRun(task.task_id, {
    endpoint_id: "openrouter",
    model_id: "qwen/qwen3.6-flash",
  });
  console.log("PARENT_RUN", run_id, "TASK", task.task_id);

  let finalTask = "";
  let approvedCount = 0;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 2000));

    // Approve at most one pending per tick, resume that run once, then wait.
    const pending = core.listPendingApprovals();
    if (pending.length > 0) {
      const a = pending[0];
      const r = core.decideApproval(a.approval_id, "approved");
      approvedCount++;
      if (r.ok) {
        await core.resume(r.run_id).catch(() => {});
      }
    }

    const runMeta = core.getRun(run_id).meta;
    const t = core.ledger.getTask(task.task_id);
    console.log(
      `#${i} run=${runMeta.status} task=${t?.status} pending=${pending.length} approved=${approvedCount}`,
    );
    finalTask = t?.status ?? "";
    if (t?.status === "done" || t?.status === "failed") break;
    if (
      ["failed", "cancelled"].includes(runMeta.status) &&
      t?.status !== "done"
    )
      break;
  }

  // Assertions for three-pane data
  const edges = core.listTaskEdges(project.project_id);
  const inspector = core.getRunInspector(run_id);
  const packages = core.listPackages();
  const fileExists = existsSync(target);
  const fileBody = fileExists ? readFileSync(target, "utf8") : "";
  const hasSlugify = /slugify/.test(fileBody) && fileBody.length > 20;

  console.log("=== THREE-PANE ===");
  console.log("tasks", core.listTasks(project.project_id).length);
  console.log("edges", edges.length);
  console.log(
    "inspector",
    JSON.stringify({
      envelopes: inspector.envelopes.length,
      hooks: inspector.hook_decisions.length,
      approvals: inspector.approvals.length,
      children: inspector.child_invocations.length,
    }),
  );
  console.log("packages", packages.length);
  console.log("file_written", fileExists, "has_slugify", hasSlugify);
  console.log("FILE_BODY_HEAD", fileBody.slice(0, 200));
  console.log("TASK_FINAL", finalTask);

  const ok = finalTask === "done" && hasSlugify;
  console.log(ok ? "V5_FULL_PASS" : "V5_FULL_FAIL");
  process.exit(ok ? 0 : 2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
