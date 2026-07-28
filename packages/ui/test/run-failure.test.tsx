import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "../src/i18n/I18nContext";
import { RunFailureNotice } from "../src/views/RunView";
import type { RunEvent } from "../src/api";

function event(
  event_id: string,
  type: string,
  payload: Record<string, unknown>,
): RunEvent {
  return { event_id, run_id: "run-1", type, payload, created_at: 1 };
}

describe("RunFailureNotice", () => {
  beforeEach(() => localStorage.setItem("xinhuo.locale", "zh"));
  afterEach(cleanup);

  it("explains when a file changed but the run failed during finalization", () => {
    render(
      <I18nProvider>
        <RunFailureNotice
          events={[
            event("edit", "tool_settled", {
              tool_name: "edit",
              ok: true,
            }),
            event("hook", "hook_decision", {
              hook: "deviation_guard",
              decision: "block",
              reason:
                "mandatory hook deviation_guard fail-closed: database or disk is full",
            }),
          ]}
          failedError={undefined}
          canRetry
          onRetry={vi.fn()}
        />
      </I18nProvider>,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("修改已经执行，但运行收尾失败");
    expect(alert.textContent).toContain("数据库或磁盘空间不足");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
