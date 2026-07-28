import { useEffect, useState } from "react";
import { api, type CausalChain, type CausalExperience } from "../api";
import { useI18n } from "../i18n/I18nContext";

export function RecallInspector(props: { taskId: string | null }) {
  const { ui } = useI18n();
  const { taskId } = props;
  const [candidates, setCandidates] = useState<CausalExperience[]>([]);
  const [recalled, setRecalled] = useState<
    Array<{ experience: CausalExperience; selection_reason: string }>
  >([]);
  const [enabled, setEnabled] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [chains, setChains] = useState<Record<string, CausalChain | null>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const refresh = () => {
    if (!taskId) return;
    api
      .listCausalCandidates(taskId)
      .then((r) => setCandidates(r.candidates))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    api
      .recallCausal(taskId, {
        enabled,
        weight: 1,
        min_confidence: 0.5,
        min_score: 0.25,
        top_k: 5,
        scopes: ["task", "project", "user"],
      })
      .then((r) => setRecalled(r.recalled))
      .catch(() => setRecalled([]));
  };

  useEffect(refresh, [taskId, enabled]);

  const toggleChain = async (id: string) => {
    const next = !open[id];
    setOpen((o) => ({ ...o, [id]: next }));
    if (next && chains[id] === undefined) {
      try {
        const chain = await api.getCausalChain(id);
        setChains((c) => ({ ...c, [id]: chain }));
      } catch {
        setChains((c) => ({ ...c, [id]: null }));
      }
    }
  };

  if (!taskId) return <div className="recall-empty">{ui.recall.selectTask}</div>;

  return (
    <div className="recall-inspector">
      <div className="recall-head">
        <strong>{ui.recall.title}</strong>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          {ui.recall.enabled}
        </label>
        <button type="button" onClick={refresh}>
          {ui.common.refresh}
        </button>
      </div>
      {err && <div className="msg-warn">{err}</div>}

      <h4>{ui.recall.recalled}</h4>
      {recalled.length === 0 && <div className="dim">{ui.common.none}</div>}
      <ul>
        {recalled.map((r) => {
          const id = r.experience.experience_id;
          const chain = chains[id];
          return (
            <li key={id}>
              <div>
                <strong>{r.experience.policy ?? "avoid"}</strong>{" "}
                {r.experience.because ||
                  `${r.experience.action} → ${r.experience.outcome}`}
              </div>
              <span className="mono tiny">{r.selection_reason}</span>
              <button type="button" onClick={() => void toggleChain(id)}>
                {open[id] ? ui.recall.collapseChain : ui.recall.chain}
              </button>
              {open[id] && (
                <div className="tiny">
                  {!chain && <span className="dim">{ui.recall.loadingOrNone}</span>}
                  {chain && chain.steps.length === 0 && (
                    <span className="dim">{ui.recall.noShortChain}</span>
                  )}
                  {chain &&
                    chain.steps.map((s, i) => (
                      <div key={s.episode_id}>
                        {i + 1}. {s.summary}
                      </div>
                    ))}
                  {chain &&
                    chain.edges.map((e) => (
                      <div key={`${e.from_id}-${e.to_id}-${e.rel}`} className="mono">
                        {e.rel}: {e.from_id.slice(0, 8)}→{e.to_id.slice(0, 8)}
                      </div>
                    ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <h4>{ui.recall.candidates}</h4>
      {candidates.length === 0 && <div className="dim">{ui.common.none}</div>}
      <ul>
        {candidates.map((c) => (
          <li key={c.experience_id}>
            <div>
              {c.because || (
                <>
                  <code>{c.action}</code> → {c.outcome}
                </>
              )}
            </div>
            <span className="mono">
              c={c.confidence.toFixed(2)}
              {c.signatures?.length
                ? ` sig=${c.signatures.slice(0, 3).join(",")}`
                : ""}
            </span>
            <button
              type="button"
              onClick={() =>
                void api.confirmCausal(c.experience_id).then(refresh)
              }
            >
              {ui.recall.confirm}
            </button>
            <button
              type="button"
              onClick={() =>
                void api
                  .promoteCausal(c.experience_id, "project")
                  .then(refresh)
              }
            >
              {ui.recall.promoteProject}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
