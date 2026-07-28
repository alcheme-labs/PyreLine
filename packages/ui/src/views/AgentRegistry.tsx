import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage, localizeRuntimeText } from "../i18n/messages";

type Pkg = {
  package_id: string;
  exact_version: string;
  content_hash: string;
  purpose: string;
  display_name?: string;
};

export function AgentRegistry({
  taskId,
  refreshEpoch,
  onSetCore,
}: {
  taskId: string | null;
  /** Bump after canvas「另存为 Agent」 so list reloads. */
  refreshEpoch?: number;
  onSetCore?: () => void;
}) {
  const { locale, ui } = useI18n();
  const [pkgs, setPkgs] = useState<Pkg[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const list = await api.listPackages();
      setPkgs(Array.isArray(list) ? list : []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, refreshEpoch]);

  return (
    <div className="agent-registry">
      <div className="agent-registry-head">
        <h2 className="pane-title">{ui.agents.published}</h2>
        <button
          type="button"
          className="linkish"
          disabled={loading}
          onClick={() => void reload()}
        >
          {loading ? ui.common.loading : ui.common.refresh}
        </button>
      </div>
      <p className="trusted-local-note">
        {ui.agents.help}
      </p>
      {err && <div className="msg-warn">{err}</div>}
      {ok && <div className="msg-info">{ok}</div>}
      {loading && !pkgs.length ? (
        <p className="muted tiny">{ui.common.loading}</p>
      ) : !pkgs.length ? (
        <p className="muted tiny">
          {ui.agents.empty}
        </p>
      ) : (
        <ul className="plain-list agent-pkg-list">
          {pkgs.map((p) => (
            <li
              key={`${p.package_id}@${p.exact_version}@${p.content_hash}`}
              className="pkg-row"
            >
              <div>
                <strong>{localizeRuntimeText(locale, p.display_name ?? p.package_id)}</strong>{" "}
                <span className="badge">{p.exact_version}</span>
              </div>
              <div className="tiny muted">{p.purpose || "—"}</div>
              <div className="tiny run-id">
                {(p.content_hash ?? "").slice(0, 18)}
                {(p.content_hash?.length ?? 0) > 18 ? "…" : ""}
              </div>
              <button
                type="button"
                disabled={!taskId}
                onClick={async () => {
                  if (!taskId) return;
                  setOk(null);
                  setErr(null);
                  try {
                    await api.setTaskRuntime(taskId, {
                      core: {
                        kind: "package",
                        package_id: p.package_id,
                        exact_version: p.exact_version,
                      },
                    });
                    setOk(formatMessage(ui.agents.coreSet, { package: p.package_id }));
                    onSetCore?.();
                  } catch (e) {
                    setErr(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                {ui.agents.setCore}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
