import { useState, type ReactNode } from "react";

export function Workbench({
  left,
  main,
  right,
}: {
  left: ReactNode;
  main: ReactNode;
  right: ReactNode;
}) {
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  return (
    <div
      className={`workbench ${leftOpen ? "" : "left-collapsed"} ${rightOpen ? "" : "right-collapsed"}`}
    >
      <aside className="workbench-left">
        <div className="pane-toggle-row">
          <button
            type="button"
            className="pane-toggle"
            onClick={() => setLeftOpen((v) => !v)}
            aria-label="toggle left"
          >
            {leftOpen ? "‹" : "›"}
          </button>
        </div>
        {leftOpen && left}
      </aside>
      <main className="workbench-main">{main}</main>
      <aside className="workbench-right">
        <div className="pane-toggle-row right">
          <button
            type="button"
            className="pane-toggle"
            onClick={() => setRightOpen((v) => !v)}
            aria-label="toggle right"
          >
            {rightOpen ? "›" : "‹"}
          </button>
        </div>
        {rightOpen && right}
      </aside>
    </div>
  );
}
