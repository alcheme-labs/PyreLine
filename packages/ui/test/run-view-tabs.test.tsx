import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { api, type RunEvent } from "../src/api";
import { I18nProvider } from "../src/i18n/I18nContext";
import { RunView } from "../src/views/RunView";

const events: RunEvent[] = [
  {
    event_id: "run-started",
    run_id: "run-1",
    type: "run_started",
    payload: {},
    created_at: 1,
  },
  {
    event_id: "node-started",
    run_id: "run-1",
    node_id: "coding_agent",
    type: "node_started",
    payload: { node_type: "model.tool_loop" },
    created_at: 2,
  },
  {
    event_id: "node-completed",
    run_id: "run-1",
    node_id: "coding_agent",
    type: "node_completed",
    payload: {},
    created_at: 3,
  },
  {
    event_id: "run-completed",
    run_id: "run-1",
    type: "run_completed",
    payload: {},
    created_at: 4,
  },
];

describe("RunView tabs", () => {
  beforeEach(() => {
    localStorage.setItem("xinhuo.locale", "zh");
    vi.spyOn(api, "getRun").mockResolvedValue({
      meta: { run_id: "run-1", status: "completed", task_id: "task-1" },
      latest_checkpoint: null,
    });
    vi.spyOn(api, "listPendingApprovals").mockResolvedValue([]);
    vi.spyOn(api, "listEndpoints").mockResolvedValue({ endpoints: [] });
    vi.spyOn(api, "listPackages").mockResolvedValue([]);
    vi.spyOn(api, "getTaskRuntime").mockResolvedValue({
      core: { kind: "main" },
      child: { enabled: false },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the timeline only while the Nodes tab is selected", () => {
    render(
      <I18nProvider>
        <RunView
          runId="run-1"
          taskId="task-1"
          events={events}
          connected
          streamError={null}
          draft=""
          onDraftChange={vi.fn()}
          onStartWithMessage={vi.fn(async () => undefined)}
          model={{ endpoint_id: "test", model_id: "test-model" }}
          onModelChange={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.queryByText("节点时间线")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "节点" }));
    expect(screen.getByText("节点时间线")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "对话" }));
    expect(screen.queryByText("节点时间线")).toBeNull();
  });
});
