import type { DataBinding, EdgeContract, LoopSpec } from "@xinhuo/contracts";
import { NODE_PORTS } from "./loopspec-flow";

import { useI18n } from "../i18n/I18nContext";

export function EdgeInspector(props: {
  spec: LoopSpec;
  edgeId: string | null;
  onChange(next: LoopSpec): void;
  onClose(): void;
}) {
  const { t, ui } = useI18n();
  if (!props.edgeId) return null;
  const edge = props.spec.edges.find((e) => e.edge_id === props.edgeId);
  if (!edge) return null;

  const srcNode = props.spec.nodes.find(
    (n) => n.node_id === edge.transition.source_node,
  );
  const tgtNode = props.spec.nodes.find(
    (n) => n.node_id === edge.transition.target_node,
  );
  const outPorts =
    NODE_PORTS[srcNode?.type_ref.type_id ?? ""]?.outputs ?? [];
  const inPorts = NODE_PORTS[tgtNode?.type_ref.type_id ?? ""]?.inputs ?? [];

  const patchEdge = (next: EdgeContract) => {
    props.onChange({
      ...props.spec,
      edges: props.spec.edges.map((e) =>
        e.edge_id === edge.edge_id ? next : e,
      ),
    });
  };

  const updateBinding = (i: number, patch: Partial<DataBinding>) => {
    const bindings = edge.bindings.map((b, idx) =>
      idx === i ? { ...b, ...patch } : b,
    );
    patchEdge({ ...edge, bindings });
  };

  const addBinding = () => {
    const out = outPorts[0];
    const inn = inPorts[0];
    if (!out || !inn) return;
    const b: DataBinding = {
      source: {
        node_id: edge.transition.source_node,
        output_port: out.name,
      },
      target: {
        node_id: edge.transition.target_node,
        input_port: inn.name,
      },
      mapping: { schema_ref: inn.schema_ref },
      merge_policy: "single",
    };
    patchEdge({ ...edge, bindings: [...edge.bindings, b] });
  };

  const removeBinding = (i: number) => {
    patchEdge({
      ...edge,
      bindings: edge.bindings.filter((_, idx) => idx !== i),
    });
  };

  const removeEdge = () => {
    props.onChange({
      ...props.spec,
      edges: props.spec.edges.filter((e) => e.edge_id !== edge.edge_id),
    });
    props.onClose();
  };

  return (
    <aside className="node-inspector">
      <header>
        <strong>{t.canvas.edgeProps}</strong>
        <button type="button" onClick={props.onClose}>
          ×
        </button>
      </header>
      <label>
        edge_id
        <input value={edge.edge_id} readOnly />
      </label>
      <label>
        {edge.transition.source_node} → {edge.transition.target_node}
        <select
          value={edge.transition.kind}
          onChange={(e) =>
            patchEdge({
              ...edge,
              transition: {
                ...edge.transition,
                kind: e.target.value as EdgeContract["transition"]["kind"],
              },
            })
          }
        >
          <option value="success">success</option>
          <option value="conditional">conditional</option>
          <option value="error">error</option>
          <option value="cancel">cancel</option>
        </select>
      </label>

      <div className="bind-list">
        <strong>DataBinding</strong>
        {edge.bindings.length === 0 && (
          <p className="muted">{ui.edge.noBindings}</p>
        )}
        {edge.bindings.map((b, i) => (
          <div key={i} className="bind-row">
            <label>
              source port
              <select
                value={b.source.output_port}
                onChange={(e) =>
                  updateBinding(i, {
                    source: {
                      ...b.source,
                      output_port: e.target.value,
                    },
                  })
                }
              >
                {outPorts.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name} ({p.schema_ref})
                  </option>
                ))}
                {!outPorts.some((p) => p.name === b.source.output_port) && (
                  <option value={b.source.output_port}>
                    {b.source.output_port}
                  </option>
                )}
              </select>
            </label>
            <label>
              target port
              <select
                value={b.target.input_port}
                onChange={(e) => {
                  const port = inPorts.find((p) => p.name === e.target.value);
                  updateBinding(i, {
                    target: {
                      ...b.target,
                      input_port: e.target.value,
                    },
                    mapping: {
                      ...b.mapping,
                      ...(port ? { schema_ref: port.schema_ref } : {}),
                    },
                  });
                }}
              >
                {inPorts.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name} ({p.schema_ref})
                  </option>
                ))}
                {!inPorts.some((p) => p.name === b.target.input_port) && (
                  <option value={b.target.input_port}>
                    {b.target.input_port}
                  </option>
                )}
              </select>
            </label>
            <label>
              schema_ref
              <input
                value={String(b.mapping.schema_ref ?? "")}
                onChange={(e) =>
                  updateBinding(i, {
                    mapping: { ...b.mapping, schema_ref: e.target.value },
                  })
                }
              />
            </label>
            <label>
              merge_policy
              <select
                value={b.merge_policy}
                onChange={(e) =>
                  updateBinding(i, {
                    merge_policy: e.target
                      .value as DataBinding["merge_policy"],
                  })
                }
              >
                <option value="single">single</option>
                <option value="collect">collect</option>
                <option value="reject_conflict">reject_conflict</option>
              </select>
            </label>
            <button type="button" onClick={() => removeBinding(i)}>
              {ui.edge.deleteBinding}
            </button>
          </div>
        ))}
        <button type="button" onClick={addBinding}>
          {ui.edge.addBinding}
        </button>
      </div>

      <button type="button" className="danger" onClick={removeEdge}>
        {ui.edge.deleteEdge}
      </button>
    </aside>
  );
}
