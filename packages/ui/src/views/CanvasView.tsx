import { useEffect, useMemo, useRef, useState } from "react";
import type { LoopSpec } from "@xinhuo/contracts";
import { api, useRunEvents, type ModelHandle } from "../api";
import { chooseUsableModel } from "../model-readiness";
import { CanvasEditor, type ValidationIssue } from "../canvas/CanvasEditor";
import { EdgeInspector } from "../canvas/EdgeInspector";
import { NodeInspector } from "../canvas/NodeInspector";
import { deriveOverlay } from "../canvas/RunOverlay";

import { useI18n } from "../i18n/I18nContext";
import { formatMessage } from "../i18n/messages";
import type { Locale } from "../i18n/nodeCatalog";

export function CanvasView({
  onPackagePublished,
  onConfigureEndpoints,
  endpointsEpoch,
}: {
  onPackagePublished?: () => void;
  onConfigureEndpoints?: () => void;
  endpointsEpoch?: number;
} = {}) {
  const { locale, setLocale, ui } = useI18n();
  const [spec, setSpec] = useState<LoopSpec | null>(null);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [draftRunId, setDraftRunId] = useState<string | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [model, setModel] = useState<ModelHandle | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { events } = useRunEvents(draftRunId);

  useEffect(() => {
    let cancelled = false;
    void api
      .listEndpoints()
      .then(({ endpoints }) => {
        if (!cancelled) setModel(chooseUsableModel(endpoints) ?? null);
      })
      .catch(() => {
        if (!cancelled) setModel(null);
      });
    return () => {
      cancelled = true;
    };
  }, [endpointsEpoch]);

  // 默认载入当前系统主 Loop（用户保存过则为其定制版，否则为模板）。
  useEffect(() => {
    api
      .getMainLoop()
      .then((r) => setSpec(r.spec as LoopSpec))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    if (!spec) return;
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      api
        .validateLoopSpec(spec)
        .then((r) => setIssues(r.issues))
        .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    }, 400);
    return () => {
      if (debounce.current) clearTimeout(debounce.current);
    };
  }, [spec]);

  const overlay = useMemo(
    () =>
      deriveOverlay(
        events,
        (spec?.edges ?? []).map((e) => ({
          id: e.edge_id,
          source: e.transition.source_node,
          target: e.transition.target_node,
        })),
      ),
    [events, spec],
  );

  const runLocked = useMemo(() => {
    if (!draftRunId) return false;
    return !events.some(
      (e) =>
        e.type === "run_completed" ||
        e.type === "run_failed" ||
        e.type === "run_cancelled",
    );
  }, [draftRunId, events]);

  const tryRun = async () => {
    if (!spec || !model) return;
    setErr(null);
    setMsg(null);
    try {
      const { run_id } = await api.startDraftRun({ spec, model });
      setDraftRunId(run_id);
      setMsg(ui.canvasView.draftStarted);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const resetTemplate = async () => {
    setErr(null);
    try {
      const r = await api.resetMainLoop();
      setSpec(r.spec as LoopSpec);
      setMsg(ui.canvasView.reset);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const loadTemplate = async () => {
    setErr(null);
    try {
      const r = await api.getMainLoopTemplate();
      setSpec(r.spec as LoopSpec);
      setMsg(ui.canvasView.templateLoaded);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const saveMain = async () => {
    if (!spec) return;
    setErr(null);
    setMsg(null);
    try {
      await api.saveMainLoop(spec);
      setMsg(ui.canvasView.mainSaved);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const saveAsAgent = async () => {
    if (!spec) return;
    const pkg = window.prompt(ui.canvasView.packagePrompt, "my-agent");
    if (!pkg) return;
    setErr(null);
    setMsg(null);
    try {
      const r = await api.publishLoop({ package_id: pkg, spec });
      setMsg(formatMessage(ui.canvasView.published, {
        package: `${r.package_id}@${r.package_version}`,
      }));
      onPackagePublished?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  if (!spec) {
    return <div className="canvas-view">{ui.canvasView.loading}{err && ` (${err})`}</div>;
  }

  const invalid = issues.length > 0;

  return (
    <div className="canvas-view">
      <div className="canvas-toolbar">
        <strong>{ui.canvasView.title}</strong>
        <button
          type="button"
          onClick={() => void tryRun()}
          disabled={invalid || runLocked || !model}
        >
          {ui.canvasView.tryDraft}
        </button>
        {!model && (
          <button type="button" onClick={onConfigureEndpoints}>
            {ui.canvasView.configureModel}
          </button>
        )}
        <button
          type="button"
          onClick={() => void saveMain()}
          disabled={invalid || runLocked}
        >
          {ui.canvasView.saveMain}
        </button>
        <button
          type="button"
          onClick={() => void saveAsAgent()}
          disabled={invalid || runLocked}
        >
          {ui.canvasView.saveAgent}
        </button>
        <button
          type="button"
          onClick={() => void resetTemplate()}
          disabled={runLocked}
        >
          {ui.canvasView.resetTemplate}
        </button>
        <button
          type="button"
          onClick={() => void loadTemplate()}
          disabled={runLocked}
        >
          {ui.canvasView.loadTemplate}
        </button>
        {runLocked && (
          <button
            type="button"
            onClick={() => {
              setDraftRunId(null);
              setMsg(ui.canvasView.unlocked);
            }}
          >
            {ui.canvasView.unlock}
          </button>
        )}
        <label className="locale-switch">
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value as Locale)}
          >
            <option value="zh">{ui.canvasView.chinese}</option>
            <option value="en">{ui.canvasView.english}</option>
          </select>
        </label>
        <span className={invalid ? "msg-warn" : "msg-ok"}>
          {invalid
            ? formatMessage(ui.canvasView.issues, { count: issues.length })
            : ui.canvasView.valid}
        </span>
        {draftRunId && <span className="mono">draft: {draftRunId.slice(-8)}</span>}
      </div>
      {msg && <div className="msg-ok">{msg}</div>}
      {err && <div className="msg-warn">{err}</div>}
      {runLocked && (
        <div className="canvas-run-lock-banner" role="status">
          {ui.canvasView.locked}
        </div>
      )}
      <div className="canvas-body">
        <CanvasEditor
          spec={spec}
          onChange={setSpec}
          issues={issues}
          nodeStatus={overlay.nodeStatus}
          activeEdges={overlay.activeEdges}
          readOnly={runLocked}
          onSelectNode={setSelectedNode}
          onSelectEdge={setSelectedEdge}
        />
        {selectedEdge ? (
          <EdgeInspector
            spec={spec}
            edgeId={selectedEdge}
            onChange={runLocked ? () => undefined : setSpec}
            onClose={() => setSelectedEdge(null)}
          />
        ) : (
          <NodeInspector
            spec={spec}
            nodeId={selectedNode}
            onChange={runLocked ? () => undefined : setSpec}
            onClose={() => setSelectedNode(null)}
          />
        )}
      </div>
      {invalid && (
        <ul className="canvas-issues">
          {issues.map((i, k) => (
            <li key={k}>
              <code>{i.code}</code> <span className="mono">{i.path}</span> — {i.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
