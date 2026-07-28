import type { LoopSpec } from "@xinhuo/contracts";
import {
  createCoreFacade,
  loadEndpoints,
  endpointsTemplatePath,
} from "../packages/core/src/index.ts";

const projectRoot = process.cwd();

function reviewSpec(): LoopSpec {
  return {
    loopspec_id: "code-review",
    version: "1",
    status: "draft",
    input_schema: { goal: {} },
    output_schema: { result: {} },
    state_schema: { run: {} },
    policy_requirements: { tool_catalog_version: "tc-1" },
    error_routes: [],
    test_cases: [
      { name: "compile", expect: "compile_ok", suite_ref: "suite_ok" },
    ],
    nodes: [
      {
        node_id: "review",
        type_ref: { type_id: "model.completion", contract_version: "1" },
        config: {},
        policy_overrides: {},
      },
    ],
    edges: [],
  };
}

async function main() {
  const { readFileSync, existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const envFile = join(projectRoot, ".xinhuo/.env");
  if (existsSync(envFile)) {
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

  const endpoints = loadEndpoints(endpointsTemplatePath(projectRoot));
  const core = createCoreFacade({ projectRoot, endpoints });

  const published = core.publishAgentPackage({
    package_id: `code-review-${Date.now()}`,
    spec: reviewSpec(),
    purpose: "Review a code change and list issues",
    display_name: "代码评审",
    system_prompt_ref: "review_prompt_v1",
  });
  console.log("PUBLISHED", published);
  console.log("CATALOG", core.listPackages());

  const project = core.createProject({
    root_path: projectRoot,
    name: `m1-drill-${Date.now()}`,
  });
  const task = core.createTask({
    project_id: project.project_id,
    title: "M1 drill: invoke code-review child",
  });

  const { run_id } = await core.startRun(task.task_id, {
    endpoint_id: "openrouter",
    model_id: "qwen/qwen3.6-flash",
  });
  console.log("PARENT_RUN", run_id);
  await new Promise((r) => setTimeout(r, 2000));

  const inv = await core.invokeAgentDebug(run_id, {
    child_agent_package_ref: {
      package_id: published.package_id,
      exact_version: published.package_version,
      content_hash: published.package_content_hash,
    },
    goal: {
      goal_id: `g-review-${task.task_id}`,
      task_id: task.task_id,
      goal_spine_version: 1,
      objective:
        "Briefly review packages/core/src/child-run: list 1 concrete risk. Reply in one short paragraph.",
      constraints: [],
      definition_of_done: ["review_notes"],
    },
  });
  console.log("CHILD", inv);

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const pending = core.listPendingApprovals();
    for (const a of pending) {
      try {
        const r = core.decideApproval(a.approval_id, "approved");
        console.log("approved", a.approval_id, r);
        if (r.ok) await core.resume(r.run_id);
      } catch (e) {
        console.log("approve_err", e instanceof Error ? e.message : e);
      }
    }
    const child = core.getRun(inv.child_run_id);
    console.log("child_status", child.meta.status);
    if (
      ["completed", "failed", "cancelled", "superseded"].includes(
        child.meta.status,
      )
    ) {
      console.log("RESULT", child.meta.status);
      process.exit(child.meta.status === "completed" ? 0 : 2);
    }
  }
  console.error("TIMEOUT");
  process.exit(3);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
