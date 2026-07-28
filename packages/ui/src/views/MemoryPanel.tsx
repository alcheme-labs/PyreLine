import { useEffect, useRef, useState } from "react";
import {
  api,
  type CleanupReminder,
  type MemoryEvalSettings,
  type MemoryPolicy,
  type MemoryPruneSettings,
  type PruneCandidate,
} from "../api";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage, localizeRuntimeText } from "../i18n/messages";

type Contested = {
  semantic_id: string;
  statement: string;
  status: string;
};

type Candidate = {
  candidate_id: string;
  proposed_statement: string;
  confidence: number;
  status: string;
  episode_ids: string[];
};

const DEFAULT_POLICY: MemoryPolicy = {
  enabled: true,
  top_k: 12,
  min_score: 0,
  when: "each_turn",
  intensity: "full",
};

const DEFAULT_EVAL: MemoryEvalSettings = {
  enabled: true,
  period_hours: 24,
  daily_quota: 50,
  defer_on_overload: true,
  harm_promote: 0.7,
  heat_promote: 0.6,
  cold_harm_max: 0.35,
  cold_heat_max: 0.2,
  cold_age_hours: 24 * 14,
};

export function MemoryPanel({ taskId }: { taskId: string | null }) {
  const { locale, ui } = useI18n();
  const [contested, setContested] = useState<Contested[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [policy, setPolicy] = useState<MemoryPolicy>(DEFAULT_POLICY);
  const [evalSettings, setEvalSettings] =
    useState<MemoryEvalSettings>(DEFAULT_EVAL);
  const [pruneSettings, setPruneSettings] = useState<MemoryPruneSettings>({
    mode: "manual",
    min_apply_confidence: 0.85,
    scopes: ["causal"],
  });
  const [pruneCandidates, setPruneCandidates] = useState<PruneCandidate[]>([]);
  const [reminders, setReminders] = useState<CleanupReminder[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);

  const refreshLists = async (tid: string) => {
    try {
      const [c, cand, rem, prune] = await Promise.all([
        api.listContested(tid),
        api.listConsolidationCandidates(tid),
        api.listCleanupReminders(),
        api.listPruneCandidates(),
      ]);
      setContested(c.contested as Contested[]);
      setCandidates(cand.candidates as Candidate[]);
      setReminders(rem.reminders);
      setPruneCandidates(prune.candidates);
      setMsg(null);
    } catch (e) {
      setContested([]);
      setCandidates([]);
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const loadPolicy = async (tid: string) => {
    try {
      const [pol, ev, prune] = await Promise.all([
        api.getMemoryPolicy(tid),
        api.getMemoryEvalSettings(),
        api.getMemoryPruneSettings(),
      ]);
      if (!dirtyRef.current) setPolicy(pol);
      setEvalSettings(ev);
      setPruneSettings(prune);
      setMsg(null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    dirtyRef.current = false;
    setDirty(false);
    if (!taskId) {
      setContested([]);
      setCandidates([]);
      setPolicy(DEFAULT_POLICY);
      return;
    }
    void refreshLists(taskId);
    void loadPolicy(taskId);
    const id = setInterval(() => void refreshLists(taskId), 4000);
    return () => clearInterval(id);
  }, [taskId]);

  const patchPolicy = (next: MemoryPolicy | ((p: MemoryPolicy) => MemoryPolicy)) => {
    dirtyRef.current = true;
    setDirty(true);
    setPolicy(next);
  };

  if (!taskId) {
    return <p className="muted">{ui.memory.selectTask}</p>;
  }

  return (
    <div className="memory-panel">
      <h2 className="pane-title">{ui.memory.policy}</h2>
      <p className="setting-help">{ui.memory.policyHelp}</p>
      {msg && <div className="msg-warn">{msg}</div>}
      {saved && <div className="msg-info">{saved}</div>}
      {dirty && <p className="muted tiny">{ui.memory.unsaved}</p>}

      <fieldset className="memory-policy">
        <label className="check-row">
          <input
            type="checkbox"
            checked={policy.enabled}
            onChange={(e) =>
              patchPolicy((p) => ({ ...p, enabled: e.target.checked }))
            }
          />
          {ui.memory.enable}
        </label>
        <small className="field-help">{ui.memory.enableHelp}</small>
        <label>
          {ui.memory.intensity}
          <select
            value={policy.intensity}
            onChange={(e) =>
              patchPolicy((p) => ({
                ...p,
                intensity: e.target.value as MemoryPolicy["intensity"],
              }))
            }
          >
            <option value="off">{ui.memory.off}</option>
            <option value="light">{ui.memory.light}</option>
            <option value="full">{ui.memory.full}</option>
          </select>
          <small className="field-help">{ui.memory.intensityHelp}</small>
        </label>
        <label>
          {ui.memory.timing}
          <select
            value={policy.when}
            onChange={(e) =>
              patchPolicy((p) => ({
                ...p,
                when: e.target.value as MemoryPolicy["when"],
              }))
            }
          >
            <option value="run_start">{ui.memory.runStart}</option>
            <option value="each_turn">{ui.memory.eachTurn}</option>
            <option value="supervisor_only">{ui.memory.supervisorOnly}</option>
          </select>
          <small className="field-help">{ui.memory.timingHelp}</small>
        </label>
        <label>
          {ui.memory.topK} ({policy.top_k})
          <input
            type="range"
            min={1}
            max={30}
            value={policy.top_k}
            onChange={(e) =>
              patchPolicy((p) => ({ ...p, top_k: Number(e.target.value) }))
            }
          />
          <small className="field-help">{ui.memory.topKHelp}</small>
        </label>
        <label>
          min_score ({policy.min_score.toFixed(2)}) — {ui.memory.relevance}
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(policy.min_score * 100)}
            onChange={(e) =>
              patchPolicy((p) => ({
                ...p,
                min_score: Number(e.target.value) / 100,
              }))
            }
          />
          <small className="field-help">{ui.memory.relevanceHelp}</small>
        </label>
        <button
          type="button"
          className="primary"
          onClick={async () => {
            try {
              const next = await api.setMemoryPolicy(taskId, policy);
              dirtyRef.current = false;
              setDirty(false);
              setPolicy(next);
              setSaved(ui.memory.saved);
              setTimeout(() => setSaved(null), 2500);
            } catch (e) {
              setMsg(e instanceof Error ? e.message : String(e));
            }
          }}
        >
          {ui.memory.savePolicy}
        </button>
      </fieldset>

      <h3 className="pane-subtitle">{ui.memory.lifecycle}</h3>
      <p className="setting-help">{ui.memory.lifecycleHelp}</p>
      {reminders.length > 0 && (
        <ul className="plain-list">
          {reminders.slice(0, 5).map((r) => (
            <li key={r.reminder_id} className="candidate-row">
              <span className="tiny">{localizeRuntimeText(locale, r.summary)}</span>
              <button
                type="button"
                className="deny"
                onClick={async () => {
                  await api.dismissCleanupReminder(r.reminder_id);
                  if (taskId) await refreshLists(taskId);
                }}
              >
                {ui.memory.dismiss}
              </button>
            </li>
          ))}
        </ul>
      )}
      <fieldset className="memory-policy">
        <label className="check-row">
          <input
            type="checkbox"
            checked={evalSettings.enabled}
            onChange={(e) =>
              setEvalSettings((s) => ({ ...s, enabled: e.target.checked }))
            }
          />
          {ui.memory.enableEval}
        </label>
        <small className="field-help">{ui.memory.enableEvalHelp}</small>
        <label>
          {ui.memory.periodHours}
          <input
            type="number"
            min={1}
            max={720}
            value={evalSettings.period_hours}
            onChange={(e) =>
              setEvalSettings((s) => ({
                ...s,
                period_hours: Number(e.target.value) || 24,
              }))
            }
          />
          <small className="field-help">{ui.memory.periodHelp}</small>
        </label>
        <label>
          {ui.memory.dailyQuota}
          <input
            type="number"
            min={1}
            max={500}
            value={evalSettings.daily_quota}
            onChange={(e) =>
              setEvalSettings((s) => ({
                ...s,
                daily_quota: Number(e.target.value) || 50,
              }))
            }
          />
          <small className="field-help">{ui.memory.dailyQuotaHelp}</small>
        </label>
        <div className="approval-actions">
          <button
            type="button"
            className="primary"
            onClick={async () => {
              try {
                const next = await api.setMemoryEvalSettings(evalSettings);
                setEvalSettings(next);
                setSaved(ui.memory.lifecycleSaved);
                setTimeout(() => setSaved(null), 2500);
              } catch (e) {
                setMsg(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {ui.memory.saveLifecycle}
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await api.runMemoryEvalTick();
                setSaved(formatMessage(ui.memory.evalResult, {
                  processed: r.processed,
                  promoted: r.promoted,
                  archived: r.archived,
                }));
                if (taskId) await refreshLists(taskId);
              } catch (e) {
                setMsg(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {ui.memory.evaluateNow}
          </button>
        </div>
      </fieldset>

      <h3 className="pane-subtitle">{ui.memory.prune}</h3>
      <p className="setting-help">{ui.memory.pruneHelp}</p>
      <fieldset className="memory-policy">
        <label>
          {ui.memory.trigger}
          <select
            value={pruneSettings.mode}
            onChange={(e) =>
              setPruneSettings((s) => ({
                ...s,
                mode: e.target.value as "manual" | "auto",
              }))
            }
          >
            <option value="manual">{ui.memory.manual}</option>
            <option value="auto">{ui.memory.auto}</option>
          </select>
          <small className="field-help">{ui.memory.triggerHelp}</small>
        </label>
        <div className="approval-actions">
          <button
            type="button"
            className="primary"
            onClick={async () => {
              try {
                const next = await api.setMemoryPruneSettings(pruneSettings);
                setPruneSettings(next);
                setSaved(ui.memory.pruneSaved);
                setTimeout(() => setSaved(null), 2500);
              } catch (e) {
                setMsg(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {ui.memory.savePrune}
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await api.runMemoryPrune(taskId);
                setSaved(formatMessage(ui.memory.pruneResult, {
                  proposed: r.proposed,
                  applied: r.applied,
                  queued: r.queued,
                }));
                await refreshLists(taskId);
              } catch (e) {
                setMsg(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {ui.memory.pruneNow}
          </button>
        </div>
      </fieldset>
      {pruneCandidates.length > 0 && (
        <ul className="plain-list">
          {pruneCandidates.map((p) => (
            <li key={p.candidate_id} className="candidate-row">
              <div>
                <span className="badge">{p.kind}</span>{" "}
                {p.proposal.merged?.because || p.proposal.action}{" "}
                <span className="muted tiny">
                  {ui.memory.confidence} {p.confidence.toFixed(2)}
                </span>
              </div>
              <div className="approval-actions">
                <button
                  type="button"
                  className="approve"
                  onClick={async () => {
                    await api.acceptPruneCandidate(p.candidate_id);
                    await refreshLists(taskId);
                  }}
                >
                  {ui.memory.apply}
                </button>
                <button
                  type="button"
                  className="deny"
                  onClick={async () => {
                    await api.rejectPruneCandidate(p.candidate_id);
                    await refreshLists(taskId);
                  }}
                >
                  {ui.memory.reject}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h3 className="pane-subtitle">{ui.memory.contested}</h3>
      {!contested.length ? (
        <p className="muted tiny">{ui.memory.noContested}</p>
      ) : (
        <ul className="plain-list">
          {contested.map((c) => (
            <li key={c.semantic_id}>
              <span className="badge">{c.status}</span> {c.statement}
            </li>
          ))}
        </ul>
      )}
      <h3 className="pane-subtitle">{ui.memory.consolidation}</h3>
      {!candidates.length ? (
        <p className="muted tiny">{ui.memory.noCandidates}</p>
      ) : (
        <ul className="plain-list">
          {candidates.map((c) => (
            <li key={c.candidate_id} className="candidate-row">
              <div>
                <span className="badge">{c.status}</span>{" "}
                {c.proposed_statement}{" "}
                <span className="muted tiny">
                  {ui.memory.confidence} {c.confidence.toFixed(2)}
                </span>
              </div>
              {c.status === "pending_human" && (
                <div className="approval-actions">
                  <button
                    type="button"
                    className="approve"
                    onClick={async () => {
                      await api.acceptCandidate(c.candidate_id);
                      await refreshLists(taskId);
                    }}
                  >
                    {ui.memory.accept}
                  </button>
                  <button
                    type="button"
                    className="deny"
                    onClick={async () => {
                      await api.rejectCandidate(c.candidate_id);
                      await refreshLists(taskId);
                    }}
                  >
                    {ui.memory.reject}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
