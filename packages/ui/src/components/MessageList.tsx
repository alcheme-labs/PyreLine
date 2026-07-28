import type { RunEvent } from "../api";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage, localizeRuntimeText } from "../i18n/messages";
import { ToolCard } from "./ToolCard";
import { WorkspaceFileReference } from "./WorkspaceFileReference";

const markdownPlugins = [remarkGfm];
const markdownComponents: Components = {
  code({ children, className, ...props }) {
    const value = String(children).replace(/\n$/u, "");
    if (!className && !value.includes("\n")) {
      return <WorkspaceFileReference path={value} />;
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
};

type ToolState = {
  name: string;
  argsSummary: string;
  phase: "proposed" | "started" | "settled";
  result?: string;
  error?: string;
};

function summarizeArgs(payload: Record<string, unknown>): string {
  const args = payload.arguments ?? payload.params ?? payload;
  try {
    return JSON.stringify(args, null, 2).slice(0, 2000);
  } catch {
    return String(args);
  }
}

export function MessageList({ events }: { events: RunEvent[] }) {
  const { locale, ui } = useI18n();
  const tools = new Map<string, ToolState>();
  const rows: Array<
    | { kind: "text"; key: string; text: string }
    | { kind: "user"; key: string; text: string }
    | { kind: "tool"; key: string; tool: ToolState }
    | { kind: "warn"; key: string; text: string }
    | { kind: "error"; key: string; text: string }
  > = [];

  let streamBuf = "";
  for (const e of events) {
    if (e.type === "message_delta") {
      const t = String(e.payload.text ?? e.payload.delta ?? "");
      streamBuf += t;
      continue;
    }
    if (streamBuf) {
      rows.push({ kind: "text", key: `t-${e.event_id}-flush`, text: streamBuf });
      streamBuf = "";
    }
    if (
      e.type === "run_created" ||
      e.type === "followup_queued" ||
      (e.type === "steer_injected" && typeof e.payload.message === "string")
    ) {
      const text = String(e.payload.message ?? "");
      if (text) {
        rows.push({ kind: "user", key: e.event_id, text });
      }
      continue;
    }
    if (e.type === "tool_proposed" || e.type === "tool_started" || e.type === "tool_settled") {
      const name = String(e.payload.tool_name ?? e.payload.tool ?? "tool");
      const key = String(e.payload.request_hash ?? e.payload.tool_call_id ?? e.event_id);
      const prev = tools.get(key) ?? {
        name,
        argsSummary: summarizeArgs(e.payload),
        phase: "proposed" as const,
      };
      if (e.type === "tool_proposed") prev.phase = "proposed";
      if (e.type === "tool_started") prev.phase = "started";
      if (e.type === "tool_settled") {
        prev.phase = "settled";
        const ok = e.payload.ok !== false;
        if (!ok) prev.error = String(e.payload.error ?? e.payload.content ?? "error");
        else prev.result = String(e.payload.content ?? e.payload.result ?? "ok");
      }
      tools.set(key, prev);
      const existing = rows.findIndex((r) => r.kind === "tool" && r.key === key);
      const row = { kind: "tool" as const, key, tool: { ...prev } };
      if (existing >= 0) rows[existing] = row;
      else rows.push(row);
      continue;
    }
    if (e.type === "hook_decision") {
      const decision = String(e.payload.decision ?? "");
      if (String(e.payload.hook ?? "") !== "__merged__") continue;
      if (decision === "allow" || decision === "steer" || decision === "ask") continue;
      const evidence = Array.isArray(e.payload.evidence)
        ? e.payload.evidence.map(String)
        : [];
      const reason = String(e.payload.reason ?? "").trim();
      const heading =
        decision === "block"
          ? ui.events.blocked
          : evidence.some((item) => item.startsWith("goal_check:drift"))
            ? ui.events.possibleDrift
            : ui.events.attention;
      rows.push({
        kind: decision === "block" ? "error" : "warn",
        key: e.event_id,
        text: reason
          ? `${heading}\n${formatMessage(ui.events.reason, {
              reason: localizeRuntimeText(locale, reason),
            })}`
          : heading,
      });
      continue;
    }
    if (e.type === "deviation_flagged") {
      const reason = String(e.payload.reason ?? e.payload.message ?? "").trim();
      rows.push({
        kind: "warn",
        key: e.event_id,
        text: reason
          ? `${ui.events.possibleDrift}\n${formatMessage(ui.events.reason, {
              reason: localizeRuntimeText(locale, reason),
            })}`
          : ui.events.possibleDrift,
      });
      continue;
    }
    if (e.type === "run_failed" || e.type === "node_failed") {
      const raw = e.payload.error;
      const reason =
        typeof raw === "string"
          ? raw
          : raw && typeof raw === "object" && "message" in raw
            ? String((raw as { message?: unknown }).message ?? "")
            : typeof e.payload.message === "string"
              ? e.payload.message
              : "";
      const heading =
        e.type === "run_failed" ? ui.events.runFailed : ui.events.nodeFailed;
      rows.push({
        kind: "error",
        key: e.event_id,
        text: reason
          ? `${heading}\n${formatMessage(ui.events.reason, {
              reason: localizeRuntimeText(locale, reason),
            })}`
          : heading,
      });
    }
  }
  if (streamBuf) {
    rows.push({ kind: "text", key: "stream-live", text: streamBuf });
  }

  return (
    <div className="message-list">
      {rows.map((r) => {
        if (r.kind === "text") {
          return (
            <div key={r.key} className="msg-assistant">
              <ReactMarkdown
                remarkPlugins={markdownPlugins}
                skipHtml
                components={markdownComponents}
              >
                {r.text}
              </ReactMarkdown>
            </div>
          );
        }
        if (r.kind === "user") {
          return (
            <div key={r.key} className="msg-user">
              {r.text}
            </div>
          );
        }
        if (r.kind === "warn") {
          return (
            <div key={r.key} className="msg-warn" role="status">
              {r.text}
            </div>
          );
        }
        if (r.kind === "error") {
          return (
            <div key={r.key} className="msg-error" role="alert">
              {r.text}
            </div>
          );
        }
        return (
          <ToolCard
            key={r.key}
            name={r.tool.name}
            argsSummary={r.tool.argsSummary}
            phase={r.tool.phase}
            result={r.tool.result}
            error={r.tool.error}
          />
        );
      })}
    </div>
  );
}
