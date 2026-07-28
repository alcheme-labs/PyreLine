import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MessageList } from "../src/components/MessageList";
import { I18nProvider } from "../src/i18n/I18nContext";
import type { RunEvent } from "../src/api";

function event(
  event_id: string,
  type: string,
  payload: Record<string, unknown>,
): RunEvent {
  return {
    event_id,
    run_id: "run-1",
    type,
    payload,
    created_at: 1,
    node_id: "coding_agent",
  };
}

describe("MessageList", () => {
  beforeEach(() => localStorage.setItem("xinhuo.locale", "zh"));
  afterEach(() => {
    cleanup();
    delete window.xinhuoDesktop;
  });

  it("keeps routine supervisor steering out of the user conversation", () => {
    render(
      <I18nProvider>
        <MessageList
          events={[
            event("hook-1", "hook_decision", {
              hook: "supervisor_attach",
              decision: "steer",
              reason: "supervisor attach",
              evidence: ["supervisor:steer"],
            }),
            event("hook-2", "hook_decision", {
              hook: "__merged__",
              decision: "steer",
              reason: "supervisor attach",
              evidence: ["goal_check:off", "supervisor:steer"],
            }),
            event("answer", "message_delta", { text: "任务完成" }),
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("任务完成")).toBeTruthy();
    expect(screen.queryByText(/hook_decision/)).toBeNull();
    expect(screen.queryByText(/supervisor_attach/)).toBeNull();
  });

  it("explains a goal-drift warning without exposing hook internals", () => {
    render(
      <I18nProvider>
        <MessageList
          events={[
            event("hook", "hook_decision", {
              hook: "__merged__",
              decision: "warn",
              reason: "当前操作没有推进目标",
              evidence: ["goal_check:drift"],
            }),
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByText(/执行方向可能偏离任务目标/)).toBeTruthy();
    expect(screen.getByText(/当前操作没有推进目标/)).toBeTruthy();
    expect(screen.queryByText(/__merged__/)).toBeNull();
    expect(screen.queryByText(/goal_check/)).toBeNull();
  });

  it("reserves error treatment for a merged block decision", () => {
    render(
      <I18nProvider>
        <MessageList
          events={[
            event("detail", "hook_decision", {
              hook: "permission_gate",
              decision: "block",
              reason: "尝试写入工作区外文件",
            }),
            event("merged", "hook_decision", {
              hook: "__merged__",
              decision: "block",
              reason: "尝试写入工作区外文件",
            }),
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("alert").textContent).toContain("运行已暂停");
    expect(screen.getByRole("alert").textContent).toContain("尝试写入工作区外文件");
    expect(screen.queryByText(/permission_gate/)).toBeNull();
  });

  it("shows a readable run failure instead of a raw payload", () => {
    render(
      <I18nProvider>
        <MessageList
          events={[
            event("failed", "run_failed", {
              error: { code: "MODEL_ERROR", message: "模型连接失败" },
            }),
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("alert").textContent).toContain("运行失败");
    expect(screen.getByRole("alert").textContent).toContain("模型连接失败");
    expect(screen.queryByText(/MODEL_ERROR/)).toBeNull();
  });

  it("localizes tool names and phases in the conversation", () => {
    render(
      <I18nProvider>
        <MessageList
          events={[
            event("write", "tool_settled", {
              tool_name: "write",
              tool_call_id: "call-1",
              ok: true,
              content: "index.html",
            }),
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("写入文件")).toBeTruthy();
    expect(screen.getByText("已完成")).toBeTruthy();
    expect(screen.queryByText("settled")).toBeNull();
  });

  it("renders assistant replies as Markdown", () => {
    render(
      <I18nProvider>
        <MessageList
          events={[
            event("answer", "message_delta", {
              text: "已创建 `index.html`：\n\n- **欢迎标语**\n- 数字时钟",
            }),
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByText("index.html").tagName).toBe("CODE");
    expect(screen.getByText("欢迎标语").tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("opens a verified workspace file and can reveal its location", async () => {
    const openWorkspaceFile = vi.fn().mockResolvedValue(undefined);
    const revealWorkspaceFile = vi.fn().mockResolvedValue(undefined);
    window.xinhuoDesktop = {
      workspaceFile: vi.fn().mockResolvedValue({
        relativePath: "index.html",
        absolutePath: "/workspace/index.html",
      }),
      openWorkspaceFile,
      revealWorkspaceFile,
    };

    render(
      <I18nProvider>
        <MessageList
          events={[
            event("answer", "message_delta", {
              text: "已创建 `index.html`，用浏览器打开即可查看。",
            }),
          ]}
        />
      </I18nProvider>,
    );

    const open = await screen.findByRole("button", { name: "打开 index.html" });
    expect(screen.getByText("工作区 / index.html")).toBeTruthy();
    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name: "显示 index.html 的位置" }));

    await waitFor(() => {
      expect(openWorkspaceFile).toHaveBeenCalledWith("index.html");
      expect(revealWorkspaceFile).toHaveBeenCalledWith("index.html");
    });
  });

  it("keeps a resolved file reference stable when the composer rerenders", async () => {
    const workspaceFile = vi.fn().mockResolvedValue({
      relativePath: "index.html",
      absolutePath: "/workspace/index.html",
    });
    window.xinhuoDesktop = { workspaceFile };
    const events = [
      event("answer", "message_delta", { text: "已创建 `index.html`。" }),
    ];
    const view = render(
      <I18nProvider>
        <MessageList events={events} />
      </I18nProvider>,
    );
    await screen.findByRole("button", { name: "打开 index.html" });

    view.rerender(
      <I18nProvider>
        <MessageList events={events} />
      </I18nProvider>,
    );

    await waitFor(() => expect(workspaceFile).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "打开 index.html" })).toBeTruthy();
  });
});
