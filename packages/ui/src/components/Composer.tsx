import { useEffect, useRef, useState } from "react";
import {
  api,
  type ApprovalPolicyMode,
  type EndpointInfo,
  type ModelHandle,
  type RunEvent,
  type TaskChildBinding,
  type TaskCoreBinding,
  type TaskRuntimeSettings,
} from "../api";
import { chooseUsableModel, isEndpointUsable } from "../model-readiness";
import { useI18n } from "../i18n/I18nContext";
import type { UiMessages } from "../i18n/messages";

type PkgOpt = {
  package_id: string;
  exact_version: string;
  display_name?: string;
};

const CUSTOM_MODEL = "__custom__";

function isTerminal(status: string): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "superseded"
  );
}

export function inferRunStatus(events: RunEvent[]): string {
  let status = "created";
  for (const e of events) {
    if (e.type === "run_started" || e.type === "run_resumed") status = "running";
    if (e.type === "run_suspended") status = "suspended";
    if (e.type === "run_completed") status = "completed";
    if (e.type === "run_failed") status = "failed";
    if (e.type === "run_cancelled") status = "cancelled";
  }
  return status;
}

function policyOptions(ui: UiMessages): Array<{
  mode: ApprovalPolicyMode;
  label: string;
  desc: string;
  danger?: boolean;
}> {
  return [
    {
      mode: "request",
      label: ui.composer.request,
      desc: ui.composer.requestDesc,
    },
    {
      mode: "assist",
      label: ui.composer.assist,
      desc: ui.composer.assistDesc,
    },
    {
      mode: "full",
      label: ui.composer.full,
      desc: ui.composer.fullDesc,
      danger: true,
    },
  ];
}

export function Composer({
  events,
  status: statusProp,
  onSubmit,
  disabled,
  draftKey,
  draft,
  onDraftChange,
  submitLabel,
  placeholder,
  taskId,
  model,
  onModelChange,
  endpointsEpoch,
  packagesEpoch,
  runtimeEpoch,
  onConfigureEndpoints,
}: {
  events: RunEvent[];
  status?: string;
  onSubmit: (
    mode: "steer" | "followup" | "start",
    message: string,
  ) => void | Promise<void>;
  disabled?: boolean;
  draftKey?: string | null;
  draft?: string;
  onDraftChange?: (text: string) => void;
  submitLabel?: string;
  placeholder?: string;
  taskId?: string | null;
  model?: ModelHandle;
  onModelChange?: (model: ModelHandle) => void;
  /** Bump to reload endpoint catalog after settings save. */
  endpointsEpoch?: number;
  /** Bump after canvas publish so core/child package lists refresh. */
  packagesEpoch?: number;
  /** Bump when runtime changed elsewhere (e.g. left「设为任务核心」). */
  runtimeEpoch?: number;
  onConfigureEndpoints?: () => void;
}) {
  const { ui } = useI18n();
  const approvalOptions = policyOptions(ui);
  const status = statusProp ?? inferRunStatus(events);
  const mode: "steer" | "followup" | "start" =
    !statusProp && events.length === 0
      ? "start"
      : isTerminal(status)
        ? "followup"
        : "steer";
  const label =
    submitLabel ??
    (mode === "start"
      ? ui.composer.send
      : mode === "steer"
        ? ui.composer.steer
        : ui.composer.followup);
  const hint =
    placeholder ??
    (mode === "start"
      ? ui.composer.startPlaceholder
      : mode === "steer"
        ? ui.composer.steerPlaceholder
        : ui.composer.followupPlaceholder);

  const [local, setLocal] = useState(draft ?? "");
  const [busy, setBusy] = useState(false);
  const [policy, setPolicy] = useState<ApprovalPolicyMode>("assist");
  const [endpoints, setEndpoints] = useState<EndpointInfo[]>([]);
  const [customModel, setCustomModel] = useState(false);
  const [packages, setPackages] = useState<PkgOpt[]>([]);
  const [runtime, setRuntime] = useState<TaskRuntimeSettings>({
    core: { kind: "main" },
    child: { enabled: false },
  });
  const policyEpoch = useRef(0);
  const taskIdRef = useRef(taskId);
  const desiredByTask = useRef(new Map<string, ApprovalPolicyMode>());
  const ackedByTask = useRef(new Map<string, ApprovalPolicyMode>());
  const writeChainByTask = useRef(new Map<string, Promise<void>>());
  const inflightByTask = useRef(new Map<string, number>());
  taskIdRef.current = taskId;

  useEffect(() => {
    setLocal(draft ?? "");
  }, [draftKey, draft]);

  useEffect(() => {
    let cancelled = false;
    void api
      .listEndpoints()
      .then((r) => {
        if (!cancelled) setEndpoints(r.endpoints);
      })
      .catch(() => {
        if (!cancelled) setEndpoints([]);
      });
    return () => {
      cancelled = true;
    };
  }, [endpointsEpoch]);

  useEffect(() => {
    let cancelled = false;
    void api
      .listPackages()
      .then((list) => {
        if (!cancelled) {
          const seen = new Set<string>();
          const deduped: PkgOpt[] = [];
          for (const p of list) {
            const k = `${p.package_id}@${p.exact_version}`;
            if (seen.has(k)) continue;
            seen.add(k);
            deduped.push({
              package_id: p.package_id,
              exact_version: p.exact_version,
              display_name: p.display_name,
            });
          }
          setPackages(deduped);
        }
      })
      .catch(() => {
        if (!cancelled) setPackages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [packagesEpoch]);

  useEffect(() => {
    if (!taskId) {
      setRuntime({ core: { kind: "main" }, child: { enabled: false } });
      return;
    }
    let cancelled = false;
    void api
      .getTaskRuntime(taskId)
      .then((r) => {
        if (!cancelled) setRuntime(r);
      })
      .catch(() => {
        if (!cancelled) {
          setRuntime({ core: { kind: "main" }, child: { enabled: false } });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, runtimeEpoch]);

  useEffect(() => {
    if (!model || !endpoints.length) return;
    const ep = endpoints.find((e) => e.endpoint_id === model.endpoint_id);
    setCustomModel(!!ep && !ep.models.includes(model.model_id));
  }, [model?.endpoint_id, model?.model_id, endpoints]);

  const usableEndpoints = endpoints.filter(isEndpointUsable);
  const selectedEndpoint = model
    ? endpoints.find((endpoint) => endpoint.endpoint_id === model.endpoint_id)
    : undefined;
  const modelReady = !!(
    model?.model_id.trim() &&
    selectedEndpoint &&
    isEndpointUsable(selectedEndpoint)
  );

  useEffect(() => {
    if (!model || !onModelChange || modelReady || usableEndpoints.length === 0) {
      return;
    }
    const next = chooseUsableModel(endpoints, model);
    if (next) onModelChange(next);
  }, [model, modelReady, onModelChange, usableEndpoints]);

  const saveRuntime = async (patch: Partial<TaskRuntimeSettings>) => {
    if (!taskId) return;
    try {
      const next = await api.setTaskRuntime(taskId, patch);
      setRuntime(next);
    } catch {
      /* keep UI; next open reloads */
    }
  };

  const coreSelectValue =
    runtime.core.kind === "main"
      ? "main"
      : `pkg:${runtime.core.package_id}@${runtime.core.exact_version}`;

  const childSelectValue = !runtime.child.enabled
    ? "off"
    : runtime.child.preferred === "same_as_core"
      ? "same"
      : `pkg:${runtime.child.package_id}@${runtime.child.exact_version}`;

  useEffect(() => {
    if (!taskId) {
      policyEpoch.current += 1;
      setPolicy("assist");
      return;
    }
    const tid = taskId;
    const cached = desiredByTask.current.get(tid) ?? ackedByTask.current.get(tid);
    setPolicy(cached ?? "assist");
    const epoch = ++policyEpoch.current;
    let cancelled = false;
    void api
      .getApprovalPolicy(tid)
      .then((p) => {
        if (cancelled || epoch !== policyEpoch.current) return;
        if ((inflightByTask.current.get(tid) ?? 0) > 0) {
          const d = desiredByTask.current.get(tid);
          if (d) {
            setPolicy(d);
            return;
          }
        }
        ackedByTask.current.set(tid, p.mode);
        desiredByTask.current.set(tid, p.mode);
        setPolicy(p.mode);
      })
      .catch(() => {
        if (cancelled || epoch !== policyEpoch.current) return;
        if ((inflightByTask.current.get(tid) ?? 0) > 0) {
          const d = desiredByTask.current.get(tid);
          if (d) {
            setPolicy(d);
            return;
          }
        }
        const fallback = ackedByTask.current.get(tid) ?? "assist";
        desiredByTask.current.set(tid, fallback);
        setPolicy(fallback);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId]);

  const value = onDraftChange ? (draft ?? "") : local;
  const setValue = (v: string) => {
    if (onDraftChange) onDraftChange(v);
    else setLocal(v);
  };

  const submit = async () => {
    const message = value.trim();
    if (!message || disabled || busy || !modelReady) return;
    setBusy(true);
    try {
      await onSubmit(mode, message);
      setValue("");
    } finally {
      setBusy(false);
    }
  };

  const selectPolicy = (next: ApprovalPolicyMode) => {
    setPolicy(next);
    if (!taskId) return;
    const tid = taskId;
    desiredByTask.current.set(tid, next);
    policyEpoch.current += 1;
    inflightByTask.current.set(tid, (inflightByTask.current.get(tid) ?? 0) + 1);
    const prevChain = writeChainByTask.current.get(tid) ?? Promise.resolve();
    const chain = prevChain
      .catch(() => undefined)
      .then(async () => {
        const mode = desiredByTask.current.get(tid);
        if (mode == null) return;
        try {
          await api.setApprovalPolicy(tid, { mode });
          if (desiredByTask.current.get(tid) === mode) {
            ackedByTask.current.set(tid, mode);
          }
        } catch {
          if (desiredByTask.current.get(tid) === mode) {
            const acked = ackedByTask.current.get(tid) ?? "assist";
            desiredByTask.current.set(tid, acked);
            if (taskIdRef.current === tid) setPolicy(acked);
          }
        } finally {
          inflightByTask.current.set(
            tid,
            Math.max(0, (inflightByTask.current.get(tid) ?? 1) - 1),
          );
        }
      });
    writeChainByTask.current.set(tid, chain);
  };

  const pkgLabel = (p: PkgOpt) =>
    `${(p.display_name ?? p.package_id).trim()}@${p.exact_version}`;

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <textarea
        name="message"
        rows={3}
        placeholder={hint}
        disabled={disabled || busy || !modelReady}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      {!modelReady && (
        <div className="composer-blocker" role="status">
          <span>{ui.composer.modelRequired}</span>
          {onConfigureEndpoints && (
            <button type="button" className="linkish" onClick={onConfigureEndpoints}>
              {ui.composer.configureModel}
            </button>
          )}
        </div>
      )}
      <div className="composer-toolbar">
        <div className="composer-toolbar-left">
          {taskId && (
            <>
              <select
                className="composer-chip"
                aria-label={ui.composer.core}
                title={ui.composer.coreHint}
                disabled={disabled || busy}
                value={coreSelectValue}
                onChange={(e) => {
                  const v = e.target.value;
                  let core: TaskCoreBinding = { kind: "main" };
                  if (v.startsWith("pkg:")) {
                    const rest = v.slice(4);
                    const at = rest.lastIndexOf("@");
                    if (at > 0) {
                      core = {
                        kind: "package",
                        package_id: rest.slice(0, at),
                        exact_version: rest.slice(at + 1),
                      };
                    }
                  }
                  void saveRuntime({ core });
                }}
              >
                <option value="main">{ui.composer.mainLoop}</option>
                {packages.map((p) => (
                  <option
                    key={`core-${p.package_id}@${p.exact_version}`}
                    value={`pkg:${p.package_id}@${p.exact_version}`}
                  >
                    {pkgLabel(p)}
                  </option>
                ))}
              </select>
              <select
                className="composer-chip"
                aria-label={ui.composer.childAgent}
                title={ui.composer.childHint}
                disabled={disabled || busy}
                value={childSelectValue}
                onChange={(e) => {
                  const v = e.target.value;
                  let child: TaskChildBinding = { enabled: false };
                  if (v === "same") {
                    child = { enabled: true, preferred: "same_as_core" };
                  } else if (v.startsWith("pkg:")) {
                    const rest = v.slice(4);
                    const at = rest.lastIndexOf("@");
                    if (at > 0) {
                      child = {
                        enabled: true,
                        preferred: "package",
                        package_id: rest.slice(0, at),
                        exact_version: rest.slice(at + 1),
                      };
                    }
                  }
                  void saveRuntime({ child });
                }}
              >
                <option value="off">{ui.composer.childOff}</option>
                <option value="same">{ui.composer.childSame}</option>
                {packages.map((p) => (
                  <option
                    key={`child-${p.package_id}@${p.exact_version}`}
                    value={`pkg:${p.package_id}@${p.exact_version}`}
                  >
                    {ui.composer.childPrefix} · {pkgLabel(p)}
                  </option>
                ))}
              </select>
            </>
          )}
          {model && onModelChange && (
            <>
              <select
                className="composer-chip composer-chip-endpoint"
                aria-label={ui.composer.endpoint}
                value={model.endpoint_id}
                disabled={disabled || busy || usableEndpoints.length === 0}
                onChange={(e) => {
                  const ep = endpoints.find(
                    (x) => x.endpoint_id === e.target.value,
                  );
                  if (!ep) return;
                  setCustomModel(false);
                  onModelChange({
                    endpoint_id: ep.endpoint_id,
                    model_id: ep.default_model,
                  });
                }}
              >
                {usableEndpoints.length === 0 ? (
                  <option value={model.endpoint_id}>{ui.composer.noUsableEndpoint}</option>
                ) : (
                  usableEndpoints.map((ep) => (
                    <option key={ep.endpoint_id} value={ep.endpoint_id}>
                      {ep.display_name || ep.endpoint_id}
                    </option>
                  ))
                )}
              </select>
              {customModel ? (
                <input
                  className="composer-chip composer-chip-model"
                  aria-label={ui.composer.customModelId}
                  placeholder="provider/model-id"
                  value={model.model_id}
                  disabled={disabled || busy}
                  onChange={(e) =>
                    onModelChange({
                      endpoint_id: model.endpoint_id,
                      model_id: e.target.value.trim(),
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      const ep = endpoints.find(
                        (x) => x.endpoint_id === model.endpoint_id,
                      );
                      setCustomModel(false);
                      if (ep) {
                        onModelChange({
                          endpoint_id: ep.endpoint_id,
                          model_id: ep.default_model,
                        });
                      }
                    }
                  }}
                />
              ) : (
                <select
                  className="composer-chip composer-chip-model"
                  aria-label={ui.composer.model}
                  value={model.model_id}
                  disabled={disabled || busy || usableEndpoints.length === 0}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === CUSTOM_MODEL) {
                      setCustomModel(true);
                      return;
                    }
                    onModelChange({
                      endpoint_id: model.endpoint_id,
                      model_id: v,
                    });
                  }}
                >
                  {(
                    endpoints.find((x) => x.endpoint_id === model.endpoint_id)
                      ?.models ?? [model.model_id]
                  ).map((id) => (
                    <option key={id} value={id}>
                      {id}
                    </option>
                  ))}
                  <option value={CUSTOM_MODEL}>{ui.composer.custom}</option>
                </select>
              )}
            </>
          )}
          <select
            className={`composer-chip${policy === "full" ? " danger" : ""}`}
            aria-label={ui.composer.approvalPolicy}
            title={
              approvalOptions.find((o) => o.mode === policy)?.desc ??
              ui.composer.approvalPolicy
            }
            disabled={!taskId || disabled || busy}
            value={policy}
            onChange={(e) =>
              selectPolicy(e.target.value as ApprovalPolicyMode)
            }
          >
            {approvalOptions.map((opt) => (
              <option key={opt.mode} value={opt.mode} title={opt.desc}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={disabled || busy || !value.trim() || !modelReady}
        >
          {label}
        </button>
      </div>
    </form>
  );
}
