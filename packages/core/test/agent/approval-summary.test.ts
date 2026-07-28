import { describe, expect, it } from "vitest";
import { summarizeApprovalAsk } from "../../src/agent/approval-summary.js";

describe("summarizeApprovalAsk", () => {
  it("labels bash command as shell", () => {
    const s = summarizeApprovalAsk("bash", { command: "rm -rf /tmp/x" });
    expect(s.reason_label).toBe("shell");
    expect(s.summary).toBe("rm -rf /tmp/x");
  });

  it("labels secret path", () => {
    const s = summarizeApprovalAsk("read", { path: ".env" });
    expect(s.reason_label).toBe("secrets");
    expect(s.summary).toBe(".env");
  });

  it("labels absolute path as 路径越界", () => {
    const s = summarizeApprovalAsk("read", { path: "/etc/hosts" });
    expect(s.reason_label).toBe("路径越界");
  });
});
