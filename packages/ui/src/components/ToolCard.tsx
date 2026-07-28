import { useState } from "react";
import { useI18n } from "../i18n/I18nContext";
import { toolNameLabel, toolPhaseLabel } from "../i18n/messages";

export function ToolCard({
  name,
  argsSummary,
  result,
  error,
  phase,
}: {
  name: string;
  argsSummary: string;
  result?: string;
  error?: string;
  phase: "proposed" | "started" | "settled";
}) {
  const [open, setOpen] = useState(phase !== "settled");
  const { locale } = useI18n();
  return (
    <div className={`tool-card phase-${phase}`}>
      <button
        type="button"
        className="tool-card-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tool-name">{toolNameLabel(locale, name)}</span>
        <span className="tool-phase">{toolPhaseLabel(locale, phase, Boolean(error))}</span>
        <span className="tool-chev">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="tool-card-body">
          <pre className="tool-args">{argsSummary}</pre>
          {error ? (
            <pre className="tool-error">{error}</pre>
          ) : result ? (
            <pre className="tool-result">{result}</pre>
          ) : null}
        </div>
      )}
    </div>
  );
}
