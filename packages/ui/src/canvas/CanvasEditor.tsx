import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Handle,
  Position,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { LoopSpec } from "@xinhuo/contracts";
import {
  loopSpecToFlow,
  flowToLoopSpec,
  inferDefaultBindings,
  type FlowNodeData,
  type FlowEdgeData,
} from "./loopspec-flow";
import type { NodeStatus } from "./RunOverlay";
import { useI18n } from "../i18n/I18nContext";
import { displayNodeTitle, nodeMeta } from "../i18n/nodeCatalog";
import { formatMessage } from "../i18n/messages";

export type ValidationIssue = { code: string; path: string; message: string };

const PALETTE_GROUPS: Array<{ titleKey: string; types: string[] }> = [
  {
    titleKey: "Supervisor",
    types: ["supervisor.clarify", "supervisor.scale", "supervisor.guard"],
  },
  {
    titleKey: "Harness",
    types: ["harness.preset"],
  },
  {
    titleKey: "Model",
    types: ["model.tool_loop", "model.completion"],
  },
  {
    titleKey: "Tool / Control",
    types: ["tool", "condition", "human_approval", "subagent"],
  },
  {
    titleKey: "Memory / Ledger",
    types: ["memory", "ledger"],
  },
];

const DEFAULT_SUPERVISOR = {
  deviation: { enabled: true, on_hit: "steer" as const },
  memory_refresh: true,
  causal_recall: true,
  steer_prefix: "GUARD:",
};

const DEFAULT_HARNESS = {
  prompt: {
    dynamic: {
      memory: true,
      causal: false,
      project_files: ["AGENTS.md", "CLAUDE.md"],
      git_status: false,
      date: true,
      callable_catalog: true,
    },
    inject_as: "user_reminder" as const,
    reminder_prefix: "SYSTEM_REMINDER:",
  },
  compact: {
    enabled: true,
    token_threshold: 80_000,
    spill_chars: 20_000,
    summarize: false,
  },
  tools: {
    streaming_execute: false,
    readonly_parallel: true,
    max_parallel: 4,
    deferred: false,
    always_load: ["read", "edit", "bash", "load_tool"],
  },
};

const STATUS_COLOR: Record<NodeStatus, string> = {
  pending: "#334155",
  running: "#d97706",
  completed: "#15803d",
  failed: "#b91c1c",
  suspended: "#7c3aed",
};

function issueNodeIds(issues: ValidationIssue[]): Set<string> {
  const ids = new Set<string>();
  for (const i of issues) {
    const m = i.path.match(/nodes\.([^.]+)/);
    if (m) ids.add(m[1]);
  }
  return ids;
}

function LoopNode(props: NodeProps<Node<FlowNodeData>>) {
  const { locale } = useI18n();
  const meta = nodeMeta(locale, props.data.type_id);
  const title = displayNodeTitle(locale, props.data.type_id, props.data.label);
  return (
    <div className="loop-node" title={meta.desc}>
      <Handle type="target" position={Position.Left} />
      <div className="loop-node-label">{title}</div>
      <div className="loop-node-type">{props.data.type_id}</div>
      {meta.desc && <div className="loop-node-desc">{meta.desc}</div>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function LoopFrameNode(props: NodeProps<Node<FlowNodeData>>) {
  const { locale, t } = useI18n();
  const meta = nodeMeta(locale, props.data.type_id);
  const prompt =
    typeof props.data.config.system_prompt === "string"
      ? props.data.config.system_prompt
      : "";
  const tools = Array.isArray(props.data.config.allow_tools)
    ? (props.data.config.allow_tools as string[])
    : [];
  const supervisor =
    props.data.config.supervisor &&
    typeof props.data.config.supervisor === "object"
      ? (props.data.config.supervisor as Record<string, unknown>)
      : null;
  const harness =
    props.data.config.harness &&
    typeof props.data.config.harness === "object"
      ? (props.data.config.harness as {
          prompt?: { dynamic?: Record<string, boolean> };
          compact?: { enabled?: boolean; token_threshold?: number };
          tools?: {
            streaming_execute?: boolean;
            deferred?: boolean;
          };
        })
      : null;
  const preview = prompt.trim().slice(0, 80) + (prompt.length > 80 ? "…" : "");
  const title = displayNodeTitle(locale, props.data.type_id, props.data.label);
  const dyn = harness?.prompt?.dynamic;
  const dynBits = dyn
    ? Object.entries(dyn)
        .filter(([, v]) => v === true)
        .map(([k]) => k)
        .slice(0, 4)
        .join(",")
    : "";
  return (
    <div className="loop-frame" title={meta.desc}>
      <Handle type="target" position={Position.Left} />
      <div className="loop-frame-head">
        <span className="loop-frame-badge">{t.canvas.loopBadge}</span>
        {supervisor && (
          <span className="loop-frame-badge guard">{t.canvas.guardBadge}</span>
        )}
        {harness && (
          <span className="loop-frame-badge harness">{t.canvas.harnessLayers}</span>
        )}
        <span className="loop-node-label">{title}</span>
      </div>
      <div className="loop-node-type">{props.data.type_id}</div>
      {meta.desc && <div className="loop-node-desc">{meta.desc}</div>}
      {preview && (
        <div className="loop-frame-prompt">{preview || "(no system prompt)"}</div>
      )}
      {supervisor && (
        <div className="loop-frame-guard">
          {Boolean(
            (supervisor.deviation as { enabled?: boolean } | undefined)
              ?.enabled,
          ) && <span className="loop-chip">deviation</span>}
          {supervisor.memory_refresh ? (
            <span className="loop-chip">memory</span>
          ) : null}
          {supervisor.causal_recall ? (
            <span className="loop-chip">causal</span>
          ) : null}
        </div>
      )}
      {harness && (
        <div className="loop-frame-harness">
          {dynBits && (
            <span className="loop-chip muted">dyn:{dynBits}</span>
          )}
          {harness.compact?.enabled ? (
            <span className="loop-chip">
              {t.canvas.harnessCompact}@
              {harness.compact.token_threshold ?? 80000}
            </span>
          ) : null}
          {harness.tools?.streaming_execute ? (
            <span className="loop-chip">{t.canvas.harnessStream}</span>
          ) : null}
          {harness.tools?.deferred ? (
            <span className="loop-chip">{t.canvas.harnessDeferred}</span>
          ) : null}
        </div>
      )}
      <div className="loop-frame-tools">
        {tools.length === 0 ? (
          <span className="loop-chip muted">{t.canvas.allTools}</span>
        ) : (
          tools.slice(0, 8).map((tName) => (
            <span key={tName} className="loop-chip">
              {tName}
            </span>
          ))
        )}
        {tools.length > 8 && (
          <span className="loop-chip muted">+{tools.length - 8}</span>
        )}
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const rfNodeTypes = { loop: LoopNode, loopFrame: LoopFrameNode };

export function CanvasEditor(props: {
  spec: LoopSpec;
  onChange(next: LoopSpec): void;
  issues?: ValidationIssue[];
  nodeStatus?: Record<string, NodeStatus>;
  activeEdges?: string[];
  /** When true: pan/zoom/select ok; no structural edits. */
  readOnly?: boolean;
  onSelectNode?(nodeId: string | null): void;
  onSelectEdge?(edgeId: string | null): void;
}) {
  const readOnly = Boolean(props.readOnly);
  const { locale, t, ui } = useI18n();
  const init = useMemo(() => loopSpecToFlow(props.spec), [props.spec]);
  const [nodes, setNodes] = useState<Node<FlowNodeData>[]>(init.nodes);
  const [edges, setEdges] = useState<Edge<FlowEdgeData>[]>(init.edges);
  const [paletteHint, setPaletteHint] = useState<string | null>(null);
  const lastEmitted = useRef<LoopSpec | null>(null);

  useEffect(() => {
    if (props.spec === lastEmitted.current) return;
    const f = loopSpecToFlow(props.spec);
    setNodes(f.nodes);
    setEdges(f.edges);
  }, [props.spec]);

  const emit = useCallback(
    (ns: Node<FlowNodeData>[], es: Edge<FlowEdgeData>[]) => {
      const next = flowToLoopSpec(props.spec, ns, es);
      lastEmitted.current = next;
      props.onChange(next);
    },
    [props],
  );

  const isStructural = (
    changes: Array<{ type: string }>,
  ): boolean =>
    changes.some(
      (c) => c.type !== "dimensions" && c.type !== "select" && c.type !== "position",
    );

  const onNodesChange = useCallback(
    (changes: NodeChange<Node<FlowNodeData>>[]) => {
      if (readOnly) {
        // Allow select/dimensions only; drop move/remove/add
        const safe = changes.filter(
          (c) => c.type === "select" || c.type === "dimensions",
        );
        if (safe.length === 0) return;
        setNodes((cur) => applyNodeChanges(safe, cur));
        return;
      }
      setNodes((cur) => {
        const next = applyNodeChanges(changes, cur);
        const posOnly = changes.every(
          (c) =>
            c.type === "dimensions" ||
            c.type === "select" ||
            c.type === "position",
        );
        if (!posOnly && isStructural(changes)) emit(next, edges);
        else if (changes.some((c) => c.type === "position" && "dragging" in c && c.dragging === false)) {
          emit(next, edges);
        }
        return next;
      });
    },
    [edges, emit, readOnly],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange<Edge<FlowEdgeData>>[]) => {
      if (readOnly) {
        const safe = changes.filter((c) => c.type === "select");
        if (safe.length === 0) return;
        setEdges((cur) => applyEdgeChanges(safe, cur));
        return;
      }
      setEdges((cur) => {
        const next = applyEdgeChanges(changes, cur);
        if (isStructural(changes)) emit(nodes, next);
        return next;
      });
    },
    [nodes, emit, readOnly],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (readOnly) return;
      if (!c.source || !c.target) return;
      setEdges((cur) => {
        const id = `e-${c.source}-${c.target}-${cur.length}`;
        const src = nodes.find((n) => n.id === c.source);
        const tgt = nodes.find((n) => n.id === c.target);
        const bindings = inferDefaultBindings(
          src?.data.type_id ?? "",
          tgt?.data.type_id ?? "",
          c.source!,
          c.target!,
        );
        const edge: Edge<FlowEdgeData> = {
          id,
          source: c.source!,
          target: c.target!,
          label: "success",
          data: {
            edge: {
              edge_id: id,
              transition: {
                source_node: c.source!,
                source_terminal_status: "completed",
                target_node: c.target!,
                kind: "success",
                priority: 0,
              },
              bindings,
            },
          },
        };
        const next = addEdge(edge, cur) as Edge<FlowEdgeData>[];
        emit(nodes, next);
        return next;
      });
    },
    [nodes, emit, readOnly],
  );

  const addNode = useCallback(
    (typeId: string) => {
      if (readOnly) return;
      // supervisor.guard / harness.preset attach to tool_loop — not graph nodes
      if (typeId === "supervisor.guard" || typeId === "harness.preset") {
        const kind = typeId === "supervisor.guard" ? "supervisor" : "harness";
        setNodes((cur) => {
          const target =
            cur.find((n) => n.selected && n.data.type_id === "model.tool_loop") ??
            cur.find((n) => n.data.type_id === "model.tool_loop");
          if (!target) {
            setPaletteHint(ui.canvasEditor.addLoopFirst);
            return cur;
          }
          const next = cur.map((n) => {
            if (n.id !== target.id) {
              return { ...n, selected: false };
            }
            const base = {
              ...n,
              selected: true,
              data: { ...n.data, config: { ...n.data.config } },
            };
            if (typeId === "supervisor.guard") {
              base.data.config = {
                ...base.data.config,
                supervisor: {
                  ...DEFAULT_SUPERVISOR,
                  ...(typeof n.data.config.supervisor === "object" &&
                  n.data.config.supervisor
                    ? (n.data.config.supervisor as object)
                    : {}),
                },
              };
            } else {
              base.data.config = {
                ...base.data.config,
                harness: {
                  ...DEFAULT_HARNESS,
                  ...(typeof n.data.config.harness === "object" &&
                  n.data.config.harness
                    ? (n.data.config.harness as object)
                    : {}),
                },
              };
            }
            return base;
          });
          emit(next, edges);
          props.onSelectEdge?.(null);
          props.onSelectNode?.(target.id);
          setPaletteHint(formatMessage(ui.canvasEditor.attached, {
            kind,
            target: target.data.label || target.id,
          }));
          return next;
        });
        return;
      }
      setPaletteHint(null);

      const id = `${typeId.replace(/\W/g, "_")}_${nodes.length + 1}`;
      const isLoop = typeId === "model.tool_loop";
      const node: Node<FlowNodeData> = {
        id,
        type: isLoop ? "loopFrame" : "loop",
        position: { x: 40 + nodes.length * 30, y: 40 + nodes.length * 30 },
        style: isLoop ? { width: 280, height: 200 } : undefined,
        data: {
          type_id: typeId,
          contract_version: "1",
          config:
            typeId === "model.completion"
              ? { mode: "completion", system_prompt: "" }
              : typeId === "model.tool_loop"
                ? {
                    mode: "tool_loop",
                    // Empty → runtime DEFAULT_CODING_SYSTEM_PROMPT
                    system_prompt: "",
                    allow_tools: [
                      "read",
                      "write",
                      "edit",
                      "ls",
                      "glob",
                      "grep",
                      "bash",
                      "git",
                    ],
                    supervisor: { ...DEFAULT_SUPERVISOR },
                    harness: { ...DEFAULT_HARNESS },
                  }
                : typeId === "supervisor.clarify"
                  ? {
                      slots: [{ key: "objective", required: true }],
                      on_missing: "ask",
                    }
                  : typeId === "supervisor.scale"
                    ? {
                        large_threshold: 0.6,
                        on_large: "plan_only",
                      }
                    : {},
          policy_overrides:
            typeId === "tool" ||
            typeId === "model.tool_loop" ||
            typeId === "human_approval" ||
            typeId === "subagent"
              ? { recovery: "human_confirm" }
              : {},
          label: nodeMeta(locale, typeId).short,
          ui: isLoop ? { width: 280, height: 200 } : undefined,
        },
      };
      setNodes((cur) => {
        const next = [...cur, node];
        emit(next, edges);
        return next;
      });
    },
    [
      nodes,
      edges,
      emit,
      locale,
      ui,
      readOnly,
      props.onSelectNode,
      props.onSelectEdge,
    ],
  );

  const badIds = useMemo(
    () => issueNodeIds(props.issues ?? []),
    [props.issues],
  );

  const styledNodes = useMemo(
    () =>
      nodes.map((n) => {
        const status = props.nodeStatus?.[n.id];
        const border = badIds.has(n.id)
          ? "2px solid #ef4444"
          : status
            ? `2px solid ${STATUS_COLOR[status]}`
            : n.data.type_id === "model.tool_loop"
              ? "2px dashed #64748b"
              : "1px solid #475569";
        return {
          ...n,
          style: {
            ...n.style,
            border,
            borderRadius: n.data.type_id === "model.tool_loop" ? 12 : 8,
            background:
              n.data.type_id === "model.tool_loop" ? "#0c1929" : "#0f172a",
            color: "#e2e8f0",
          },
        };
      }),
    [nodes, badIds, props.nodeStatus],
  );

  const styledEdges = useMemo(
    () =>
      edges.map((e) => ({
        ...e,
        animated: props.activeEdges?.includes(e.id) ?? false,
      })),
    [edges, props.activeEdges],
  );

  return (
    <div className={`canvas-editor${readOnly ? " canvas-readonly" : ""}`}>
      <div className={`canvas-palette${readOnly ? " is-locked" : ""}`}>
        {paletteHint && (
          <div className="palette-hint" role="status">
            {paletteHint}
            <button
              type="button"
              className="palette-hint-dismiss"
              onClick={() => setPaletteHint(null)}
            >
              ×
            </button>
          </div>
        )}
        {PALETTE_GROUPS.map((g) => (
          <div key={g.titleKey} className="palette-group">
            <div className="palette-group-title">
              {t.palette[g.titleKey] ?? g.titleKey}
            </div>
            {g.types.map((typeId) => {
              const meta = nodeMeta(locale, typeId);
              const prefix = meta.attach ? ui.canvasEditor.attachToLoop : "+";
              return (
                <button
                  key={typeId}
                  type="button"
                  className={meta.attach ? "palette-attach" : undefined}
                  title={
                    readOnly ? ui.canvasEditor.locked : `${meta.desc}\n${meta.when}`
                  }
                  disabled={readOnly}
                  onClick={() => addNode(typeId)}
                >
                  <span className="palette-item-title">
                    {prefix} {meta.short}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="canvas-flow">
        <ReactFlow
          nodes={styledNodes}
          edges={styledEdges}
          nodeTypes={rfNodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          elementsSelectable
          edgesReconnectable={!readOnly}
          deleteKeyCode={readOnly ? null : "Backspace"}
          onNodeClick={(_e, n) => {
            props.onSelectEdge?.(null);
            props.onSelectNode?.(n.id);
          }}
          onEdgeClick={(_e, edge) => {
            props.onSelectNode?.(null);
            props.onSelectEdge?.(edge.id);
          }}
          onPaneClick={() => {
            props.onSelectNode?.(null);
            props.onSelectEdge?.(null);
          }}
          fitView
        >
          <Background />
          <Controls />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </div>
    </div>
  );
}
