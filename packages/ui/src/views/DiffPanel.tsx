import { useEffect, useRef, useState } from "react";
import { Diff2HtmlUI } from "diff2html/lib/ui/js/diff2html-ui-slim.js";
import "diff2html/bundles/css/diff2html.min.css";
import { api, type RunEvent } from "../api";
import { useI18n } from "../i18n/I18nContext";

export function DiffPanel({
  runId,
  events,
  embedded,
}: {
  runId: string | null;
  events: RunEvent[];
  embedded?: boolean;
}) {
  const { ui } = useI18n();
  const [diff, setDiff] = useState("");
  const hostRef = useRef<HTMLDivElement>(null);
  const settledCount = events.filter((e) => e.type === "tool_settled").length;

  useEffect(() => {
    if (!runId) {
      setDiff("");
      return;
    }
    void api
      .getDiff(runId)
      .then((r) => setDiff(r.diff))
      .catch(() => setDiff(""));
  }, [runId, settledCount]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    el.innerHTML = "";
    if (!diff) {
      el.textContent = ui.diff.empty;
      return;
    }
    const diffUi = new Diff2HtmlUI(el, diff, {
      drawFileList: true,
      matching: "lines",
      outputFormat: "side-by-side",
    });
    diffUi.draw();
  }, [diff, ui.diff.empty]);

  const body = (
    <>
      {!embedded && <h2>Diff</h2>}
      <div ref={hostRef} className="diff-host" />
    </>
  );

  if (embedded) {
    return <div className="diff-panel embedded">{body}</div>;
  }

  return <aside className="diff-panel">{body}</aside>;
}
