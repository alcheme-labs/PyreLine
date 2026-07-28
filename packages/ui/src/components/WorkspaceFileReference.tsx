import { useEffect, useState } from "react";
import { useI18n } from "../i18n/I18nContext";
import { formatMessage } from "../i18n/messages";

export type WorkspaceFileInfo = {
  relativePath: string;
  absolutePath: string;
};

export function isPotentialWorkspaceFile(value: string): boolean {
  const path = value.trim();
  if (!path || path.length > 500 || /[\n\r\0]/u.test(path)) return false;
  if (/^(?:[a-z]+:\/\/|\/|\\|[a-z]:[\\/])/iu.test(path)) return false;
  if (path.split(/[\\/]/u).includes("..")) return false;
  const name = path.split(/[\\/]/u).at(-1) ?? "";
  return path.includes("/") || path.includes("\\") || name.includes(".");
}

export function WorkspaceFileReference({ path }: { path: string }) {
  const { ui } = useI18n();
  const [file, setFile] = useState<WorkspaceFileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const desktop = window.xinhuoDesktop;
    if (!desktop?.workspaceFile || !isPotentialWorkspaceFile(path)) return;
    let cancelled = false;
    setFile(null);
    void desktop
      .workspaceFile(path)
      .then((result) => {
        if (!cancelled) setFile(result);
      })
      .catch(() => {
        if (!cancelled) setFile(null);
      });
    return () => {
      cancelled = true;
    };
  }, [path]);

  if (!file) return <code>{path}</code>;

  const runAction = async (action: "open" | "reveal") => {
    const desktop = window.xinhuoDesktop;
    try {
      setError(null);
      if (action === "open") {
        await desktop?.openWorkspaceFile?.(file.relativePath);
      } else {
        await desktop?.revealWorkspaceFile?.(file.relativePath);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <span className="workspace-file-reference" title={file.absolutePath}>
      <button
        type="button"
        className="workspace-file-open"
        aria-label={formatMessage(ui.files.open, { path: file.relativePath })}
        onClick={() => void runAction("open")}
      >
        <code>{file.relativePath}</code>
      </button>
      <span className="workspace-file-path">
        {formatMessage(ui.files.workspacePath, { path: file.relativePath })}
      </span>
      <button
        type="button"
        className="workspace-file-reveal"
        aria-label={formatMessage(ui.files.reveal, { path: file.relativePath })}
        onClick={() => void runAction("reveal")}
      >
        {ui.files.revealAction}
      </button>
      {error && (
        <span className="workspace-file-error" role="status">
          {formatMessage(ui.files.actionFailed, { reason: error })}
        </span>
      )}
    </span>
  );
}
