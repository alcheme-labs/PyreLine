import { describe, expect, it } from "vitest";
import { setupChildRunEnv, pkgRef, goal, catalog } from "../../child-run/fixtures.js";
import {
  createInvokeAgentTool,
  formatCallableAgentsBlock,
  INVOKE_AGENT_TOOL_NAME,
  type InvokeAgentExecContext,
} from "../../../src/agent/tools/invoke-agent.js";

describe("invoke_agent tool", () => {
  it("exports tool name and catalog block", () => {
    expect(INVOKE_AGENT_TOOL_NAME).toBe("invoke_agent");
    const block = formatCallableAgentsBlock(catalog);
    expect(block).toContain("<callable_agents>");
    expect(block).toContain("child-pkg");
  });

  it("invokes ChildRunService and returns await_child", async () => {
    const { svc, insertParentRun } = setupChildRunEnv();
    const { run_id, control } = insertParentRun();
    const tool = createInvokeAgentTool(svc);
    const ctx = {
      fs: {} as InvokeAgentExecContext["fs"],
      shell: {} as InvokeAgentExecContext["shell"],
      projectRoot: "/tmp",
      signal: new AbortController().signal,
      childRun: {
        svc,
        parent_run_id: run_id,
        parent_node_id: "model",
        parent_execution_id: "ex1",
        fencing_token: control.fencing_token,
        lineage_epoch: control.epoch,
        state_version: 0,
        tool_call_id: "tc1",
      },
    } as InvokeAgentExecContext;

    const out = await tool.execute(
      {
        child_agent_package_ref: pkgRef,
        goal,
        budget: { max_tool_calls: 2 },
        scope: {},
      },
      ctx,
    );
    expect(out.is_error).toBeFalsy();
    expect(out.detail).toMatchObject({ suspend: true });
    const parsed = JSON.parse(out.content);
    expect(parsed.status).toBe("await_child");
    expect(parsed.invocation_id).toBeTruthy();
  });
});
