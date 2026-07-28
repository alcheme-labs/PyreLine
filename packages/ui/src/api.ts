import { useEffect, useRef, useState } from "react";
import { loadLocale } from "./i18n/nodeCatalog";
import { localizeRuntimeText } from "./i18n/messages";

export type RunEvent = {
  event_id: string;
  run_id: string;
  type: string;
  payload: Record<string, unknown>;
  created_at: number;
  node_id?: string;
  execution_id?: string;
};

export type ErrorEnvelope = {
  code: string;
  category: string;
  retryable: boolean;
  message: string;
};

export type CausalExperience = {
  experience_id: string;
  scope: "task" | "project" | "user";
  scope_ref: string;
  state_digest: string;
  action: string;
  outcome: string;
  confidence: number;
  confirmed: boolean;
  source_run_id: string;
  created_at: number;
  policy?: string;
  because?: string;
  signatures?: string[];
  harm_score?: number;
  heat?: number;
  tier?: string;
};

export type MemoryEvalSettings = {
  enabled: boolean;
  period_hours: number;
  daily_quota: number;
  defer_on_overload: boolean;
  harm_promote: number;
  heat_promote: number;
  cold_harm_max: number;
  cold_heat_max: number;
  cold_age_hours: number;
};

export type CleanupReminder = {
  reminder_id: string;
  task_id: string | null;
  backup_id: string;
  summary: string;
  dismissed: boolean;
  created_at: number;
};

export type MemoryPruneSettings = {
  mode: "manual" | "auto";
  min_apply_confidence: number;
  scopes: Array<"causal" | "semantic">;
};

export type PruneCandidate = {
  candidate_id: string;
  kind: "causal" | "semantic";
  source_ids: string[];
  proposal: {
    action: string;
    because?: string;
    confidence: number;
    archive_ids?: string[];
    merged?: { because?: string };
  };
  confidence: number;
  status: string;
};

export type CausalChain = {
  experience_id: string;
  steps: Array<{ episode_id: string; summary: string }>;
  edges: Array<{ from_id: string; to_id: string; rel: string }>;
};

async function parseJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: T | { error: ErrorEnvelope } | null = null;
  if (text) {
    try {
      body = JSON.parse(text) as T | { error: ErrorEnvelope };
    } catch {
      throw new Error(
        res.ok
          ? `invalid JSON (${res.status})`
          : `${res.status} ${text.slice(0, 120)}`,
      );
    }
  }
  if (!res.ok) {
    const err = (body as { error?: ErrorEnvelope } | null)?.error;
    throw Object.assign(
      new Error(
        localizeRuntimeText(
          loadLocale(),
          err?.message ?? `${res.status} ${res.statusText}`,
        ),
      ),
      err ?? {},
    );
  }
  return body as T;
}

export type ModelHandle = {
  endpoint_id: string;
  model_id: string;
};

export type EndpointInfo = {
  endpoint_id: string;
  kind: string;
  models: string[];
  default_model: string;
  catalog?: "local" | "models.dev";
  api_key_env?: string;
  base_url?: string;
  display_name?: string;
  key_configured?: boolean;
  local_no_key?: boolean;
};

export type EndpointConfigRow = {
  endpoint_id: string;
  kind: "anthropic" | "openai" | "google" | "openai_compat";
  base_url?: string;
  api_key_env: string;
  models: string[];
  default_model: string;
  display_name?: string;
  headers?: Record<string, string>;
};

export type ProviderCatalogRow = {
  id: string;
  name: string;
  env: string[];
  api?: string;
  npm?: string;
  model_count: number;
  sample_models: string[];
};

export type MemoryPolicy = {
  enabled: boolean;
  top_k: number;
  min_score: number;
  when: "run_start" | "each_turn" | "supervisor_only";
  intensity: "off" | "light" | "full";
};

export type ApprovalPolicyMode = "request" | "assist" | "full";
export type ApprovalPolicy = { mode: ApprovalPolicyMode };

export type TaskCoreBinding =
  | { kind: "main" }
  | { kind: "package"; package_id: string; exact_version: string };

export type TaskChildBinding =
  | { enabled: false }
  | { enabled: true; preferred: "same_as_core" }
  | {
      enabled: true;
      preferred: "package";
      package_id: string;
      exact_version: string;
    };

export type TaskRuntimeSettings = {
  core: TaskCoreBinding;
  child: TaskChildBinding;
};

const CONTROL_TOKEN_KEY = "xinhuo.control-token";

function controlToken(): string | null {
  if (typeof window === "undefined") return null;
  const fromUrl = new URLSearchParams(window.location.search).get("token");
  if (fromUrl) {
    window.sessionStorage.setItem(CONTROL_TOKEN_KEY, fromUrl);
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${window.location.hash}`,
    );
    return fromUrl;
  }
  return window.sessionStorage.getItem(CONTROL_TOKEN_KEY);
}

const fetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
  const token = controlToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", `Bearer ${token}`);
  return globalThis.fetch(input, { ...init, headers });
};

export const api = {
  listProjects() {
    return fetch("/api/projects").then((r) =>
      parseJson<
        Array<{
          project_id: string;
          name: string;
          root_path: string;
        }>
      >(r),
    );
  },
  createProject(body: { root_path: string; name?: string }) {
    return fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      parseJson<{ project_id: string; name: string; root_path: string }>(r),
    );
  },
  listTasks(projectId: string) {
    return fetch(`/api/projects/${projectId}/tasks`).then((r) =>
      parseJson<
        Array<{
          task_id: string;
          title: string;
          status: string;
          depth: number;
          parent_task_id: string | null;
          project_id: string;
        }>
      >(r),
    );
  },
  listEndpoints() {
    return fetch("/api/endpoints").then((r) =>
      parseJson<{ endpoints: EndpointInfo[] }>(r),
    );
  },
  getEndpointsConfig() {
    return fetch("/api/endpoints/config").then((r) =>
      parseJson<{ endpoints: EndpointConfigRow[] }>(r),
    );
  },
  saveEndpointsConfig(
    endpoints: EndpointConfigRow[],
    secrets?: Record<string, string>,
  ) {
    return fetch("/api/endpoints/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoints, secrets }),
    }).then((r) =>
      parseJson<{
        endpoints: EndpointConfigRow[];
        listed: EndpointInfo[];
      }>(r),
    );
  },
  listProviderCatalog(opts?: { q?: string; force?: boolean }) {
    const q = new URLSearchParams();
    if (opts?.q) q.set("q", opts.q);
    if (opts?.force) q.set("force", "1");
    const qs = q.toString();
    return fetch(`/api/endpoints/catalog${qs ? `?${qs}` : ""}`).then((r) =>
      parseJson<{ providers: ProviderCatalogRow[] }>(r),
    );
  },
  draftFromCatalog(providerId: string) {
    return fetch(
      `/api/endpoints/catalog/${encodeURIComponent(providerId)}/draft`,
    ).then((r) => parseJson<{ draft: EndpointConfigRow }>(r));
  },
  probeEndpoint(body: {
    endpoint_id: string;
    model_id?: string;
    draft?: Partial<EndpointConfigRow> & { api_key?: string };
  }) {
    return fetch("/api/endpoints/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      parseJson<{ ok: boolean; message: string; status?: number }>(r),
    );
  },
  switchEndpoint(runId: string, model: ModelHandle) {
    return fetch(`/api/runs/${runId}/switch-endpoint`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(model),
    }).then(async (r) => {
      if (!r.ok) {
        const text = await r.text();
        let message = `${r.status} ${r.statusText}`;
        try {
          const body = JSON.parse(text) as { error?: { message?: string } };
          if (body.error?.message) message = body.error.message;
        } catch {
          /* keep */
        }
        throw new Error(localizeRuntimeText(loadLocale(), message));
      }
    });
  },
  getProjectTimeline(
    projectId: string,
    opts?: { lane_task_ids?: string[]; types?: string[] },
  ) {
    const q = new URLSearchParams();
    if (opts?.lane_task_ids?.length) {
      q.set("lane_task_ids", opts.lane_task_ids.join(","));
    }
    if (opts?.types?.length) q.set("types", opts.types.join(","));
    const qs = q.toString();
    return fetch(
      `/api/projects/${projectId}/timeline${qs ? `?${qs}` : ""}`,
    ).then((r) =>
      parseJson<{
        lanes: Array<{
          lane_id: string;
          label: string;
          kind: string;
          status: string;
        }>;
        events: Array<{
          event_id: string;
          at: number;
          task_id: string;
          lane_id: string;
          type: string;
          title: string;
          summary?: string;
          refs?: Record<string, string>;
          payload: unknown;
        }>;
      }>(r),
    );
  },
  getTaskLedger(taskId: string, opts?: { types?: string[] }) {
    const q = new URLSearchParams();
    if (opts?.types?.length) q.set("types", opts.types.join(","));
    const qs = q.toString();
    return fetch(`/api/tasks/${taskId}/ledger${qs ? `?${qs}` : ""}`).then(
      (r) =>
        parseJson<{
          task: {
            task_id: string;
            title: string;
            parent_task_id: string | null;
            status: string;
            depth: number;
            project_id: string;
          };
          lanes: Array<{
            lane_id: string;
            label: string;
            kind: string;
            status: string;
          }>;
          events: Array<{
            event_id: string;
            at: number;
            task_id: string;
            lane_id: string;
            type: string;
            title: string;
            summary?: string;
            refs?: Record<string, string>;
            payload: unknown;
          }>;
        }>(r),
    );
  },
  splitTask(
    taskId: string,
    parts: Array<{ title: string; aux_kind?: "lane" | "milestone" }>,
  ) {
    return fetch(`/api/tasks/${taskId}/split`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parts }),
    }).then((r) =>
      parseJson<{
        children: Array<{
          task_id: string;
          title: string;
          status: string;
          parent_task_id: string | null;
        }>;
      }>(r),
    );
  },
  createTask(body: {
    project_id: string;
    title: string;
    parent_task_id?: string;
    aux_kind?: "lane" | "milestone";
  }) {
    return fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => parseJson<{ task_id: string; title: string; status: string }>(r));
  },
  startRun(
    taskId: string,
    model: { endpoint_id: string; model_id: string },
    opts?: { objective?: string },
  ) {
    return fetch(`/api/tasks/${taskId}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, objective: opts?.objective }),
    }).then((r) => parseJson<{ run_id: string }>(r));
  },
  getMemoryPolicy(taskId: string) {
    return fetch(`/api/tasks/${taskId}/memory-policy`).then((r) =>
      parseJson<MemoryPolicy>(r),
    );
  },
  setMemoryPolicy(taskId: string, policy: Partial<MemoryPolicy>) {
    return fetch(`/api/tasks/${taskId}/memory-policy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(policy),
    }).then((r) => parseJson<MemoryPolicy>(r));
  },
  getApprovalPolicy(taskId: string) {
    return fetch(`/api/tasks/${taskId}/approval-policy`).then((r) =>
      parseJson<ApprovalPolicy>(r),
    );
  },
  setApprovalPolicy(taskId: string, policy: ApprovalPolicy) {
    return fetch(`/api/tasks/${taskId}/approval-policy`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(policy),
    }).then((r) => parseJson<ApprovalPolicy>(r));
  },
  getTaskRuntime(taskId: string) {
    return fetch(`/api/tasks/${taskId}/runtime`).then((r) =>
      parseJson<TaskRuntimeSettings>(r),
    );
  },
  setTaskRuntime(taskId: string, patch: Partial<TaskRuntimeSettings>) {
    return fetch(`/api/tasks/${taskId}/runtime`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => parseJson<TaskRuntimeSettings>(r));
  },
  latestRun(taskId: string) {
    return fetch(`/api/tasks/${taskId}/latest-run`).then((r) =>
      parseJson<{ run_id: string }>(r),
    );
  },
  getRun(runId: string) {
    return fetch(`/api/runs/${runId}`).then((r) =>
      parseJson<{
        meta: {
          run_id: string;
          status: string;
          task_id: string | null;
          failure?: { message: string; retryable: boolean };
        };
        latest_checkpoint: unknown;
      }>(r),
    );
  },
  listEvents(runId: string, after?: string) {
    const q = after ? `?after=${encodeURIComponent(after)}` : "";
    return fetch(`/api/runs/${runId}/events${q}`).then((r) =>
      parseJson<RunEvent[]>(r),
    );
  },
  followUp(runId: string, message: string, model?: ModelHandle) {
    return fetch(`/api/runs/${runId}/followup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message,
        ...(model
          ? { endpoint_id: model.endpoint_id, model_id: model.model_id }
          : {}),
      }),
    }).then((r) => parseJson<{ run_id?: string }>(r));
  },
  steer(runId: string, message: string) {
    return fetch(`/api/runs/${runId}/steer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    }).then(async (r) => {
      if (!r.ok) {
        const body = (await r.json().catch(() => null)) as
          | { error?: ErrorEnvelope }
          | null;
        throw Object.assign(
          new Error(
            localizeRuntimeText(
              loadLocale(),
              body?.error?.message ?? r.statusText,
            ),
          ),
          body?.error ?? {},
        );
      }
    });
  },
  getDiff(runId: string) {
    return fetch(`/api/runs/${runId}/diff`).then((r) =>
      parseJson<{ diff: string }>(r),
    );
  },
  listPendingApprovals(all = false) {
    const q = all ? "?all=1" : "";
    return fetch(`/api/approvals/pending${q}`).then((r) =>
      parseJson<
        Array<{
          approval_id: string;
          run_id: string;
          proposal_hash: string;
          decision: string;
          task_title?: string | null;
          task_id?: string | null;
          tool_name?: string | null;
          approval_kind?: string | null;
          accept_means?: string | null;
          deny_means?: string | null;
        }>
      >(r),
    );
  },
  decideApproval(id: string, decision: "approved" | "denied") {
    return fetch(`/api/approvals/${id}/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision }),
    }).then((r) => parseJson<{ ok: boolean; run_id: string }>(r));
  },
  listEdges(projectId: string) {
    return fetch(`/api/projects/${projectId}/edges`).then((r) =>
      parseJson<
        Array<{
          edge_id: string;
          from_task: string;
          to_task: string;
          kind: string;
          created_at: number;
        }>
      >(r),
    );
  },
  getInspector(runId: string, nodeId?: string) {
    const q = nodeId ? `?node_id=${encodeURIComponent(nodeId)}` : "";
    return fetch(`/api/runs/${runId}/inspector${q}`).then((r) =>
      parseJson<{
        envelopes: Array<{
          envelope_id: string;
          schema_ref: string;
          producer_node_id: string;
          sequence: number;
          created_at: number;
        }>;
        hook_decisions: RunEvent[];
        approvals: Array<{
          approval_id: string;
          run_id: string;
          decision: string;
          node_id: string;
          proposal_hash: string;
        }>;
        child_invocations: Array<{
          invocation_id: string;
          status: string;
          child_run_id: string;
          child_agent_package_ref: {
            package_id: string;
            exact_version: string;
            content_hash: string;
          };
        }>;
      }>(r),
    );
  },
  listPackages() {
    return fetch("/api/packages").then((r) =>
      parseJson<
        Array<{
          package_id: string;
          exact_version: string;
          content_hash: string;
          purpose: string;
          display_name?: string;
        }>
      >(r),
    );
  },
  listPackageVersions(packageId: string) {
    return fetch(`/api/packages/${packageId}/versions`).then((r) =>
      parseJson<
        Array<{
          package_id: string;
          exact_version: string;
          content_hash: string;
          purpose: string;
        }>
      >(r),
    );
  },
  startRunWithPackage(
    taskId: string,
    body: {
      package_id: string;
      exact_version: string;
      model: { endpoint_id: string; model_id: string };
    },
  ) {
    return fetch(`/api/tasks/${taskId}/runs/with-package`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => parseJson<{ run_id: string }>(r));
  },
  validateLoopSpec(spec: unknown) {
    return fetch("/api/loopspec/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec }),
    }).then((r) =>
      parseJson<{
        issues: Array<{ code: string; path: string; message: string }>;
      }>(r),
    );
  },
  getMainLoop() {
    return fetch("/api/loopspec/main").then((r) =>
      parseJson<{ spec: unknown }>(r),
    );
  },
  getMainLoopTemplate() {
    return fetch("/api/loopspec/main/template").then((r) =>
      parseJson<{ spec: unknown }>(r),
    );
  },
  saveMainLoop(spec: unknown) {
    return fetch("/api/loopspec/main", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec }),
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
  resetMainLoop() {
    return fetch("/api/loopspec/main/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => parseJson<{ spec: unknown }>(r));
  },
  publishLoop(body: {
    package_id: string;
    spec: unknown;
    purpose?: string;
    display_name?: string;
  }) {
    return fetch("/api/loopspec/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) =>
      parseJson<{ package_id: string; package_version: string }>(r),
    );
  },
  diffLoopSpec(a: unknown, b: unknown) {
    return fetch("/api/loopspec/diff", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ a, b }),
    }).then((r) => parseJson<unknown>(r));
  },
  startDraftRun(body: {
    spec: unknown;
    model: { endpoint_id: string; model_id: string };
    input_fixture?: Record<string, unknown>;
  }) {
    return fetch("/api/draft-run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => parseJson<{ run_id: string }>(r));
  },
  runSingleNode(body: {
    spec: unknown;
    node_id: string;
    mock_inputs: Record<string, unknown>;
    model: { endpoint_id: string; model_id: string };
  }) {
    return fetch("/api/draft-run/single-node", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => parseJson<{ outputs: unknown[]; status: string }>(r));
  },
  listContested(taskId: string) {
    return fetch(`/api/tasks/${taskId}/memory/contested`).then((r) =>
      parseJson<{ contested: unknown[] }>(r),
    );
  },
  listConsolidationCandidates(taskId: string) {
    return fetch(`/api/tasks/${taskId}/memory/candidates`).then((r) =>
      parseJson<{ candidates: unknown[] }>(r),
    );
  },
  listCausalCandidates(taskId: string) {
    return fetch(`/api/tasks/${taskId}/causal/candidates`).then((r) =>
      parseJson<{ candidates: CausalExperience[] }>(r),
    );
  },
  confirmCausal(id: string) {
    return fetch(`/api/causal/${id}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
  promoteCausal(id: string, to: "project" | "user") {
    return fetch(`/api/causal/${id}/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to }),
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
  recallCausal(
    taskId: string,
    policy: {
      enabled: boolean;
      weight: number;
      min_confidence: number;
      min_score?: number;
      top_k?: number;
      scopes: Array<"task" | "project" | "user">;
    },
  ) {
    return fetch(`/api/tasks/${taskId}/causal/recall`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(policy),
    }).then((r) =>
      parseJson<{
        recalled: Array<{
          experience: CausalExperience;
          selection_reason: string;
        }>;
      }>(r),
    );
  },
  getMemoryEvalSettings() {
    return fetch("/api/memory/eval-settings").then((r) =>
      parseJson<MemoryEvalSettings>(r),
    );
  },
  setMemoryEvalSettings(policy: Partial<MemoryEvalSettings>) {
    return fetch("/api/memory/eval-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(policy),
    }).then((r) => parseJson<MemoryEvalSettings>(r));
  },
  listCleanupReminders() {
    return fetch("/api/memory/cleanup-reminders").then((r) =>
      parseJson<{ reminders: CleanupReminder[] }>(r),
    );
  },
  dismissCleanupReminder(id: string) {
    return fetch(`/api/memory/cleanup-reminders/${id}/dismiss`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
  getCausalChain(id: string) {
    return fetch(`/api/causal/${id}/chain`).then((r) =>
      parseJson<CausalChain>(r),
    );
  },
  getMemoryPruneSettings() {
    return fetch("/api/memory/prune-settings").then((r) =>
      parseJson<MemoryPruneSettings>(r),
    );
  },
  setMemoryPruneSettings(body: Partial<MemoryPruneSettings>) {
    return fetch("/api/memory/prune-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => parseJson<MemoryPruneSettings>(r));
  },
  runMemoryPrune(taskId: string) {
    return fetch(`/api/tasks/${taskId}/memory/prune`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) =>
      parseJson<{ proposed: number; applied: number; queued: number }>(r),
    );
  },
  listPruneCandidates() {
    return fetch("/api/memory/prune-candidates").then((r) =>
      parseJson<{ candidates: PruneCandidate[] }>(r),
    );
  },
  acceptPruneCandidate(id: string) {
    return fetch(`/api/memory/prune-candidates/${id}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
  rejectPruneCandidate(id: string) {
    return fetch(`/api/memory/prune-candidates/${id}/reject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
  runMemoryEvalTick() {
    return fetch("/api/memory/eval/tick", { method: "POST" }).then((r) =>
      parseJson<{
        processed: number;
        promoted: number;
        archived: number;
        deferred: boolean;
      }>(r),
    );
  },
  acceptCandidate(candidateId: string) {
    return fetch(`/api/memory/candidates/${candidateId}/accept`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => parseJson<{ semantic_id: string }>(r));
  },
  rejectCandidate(candidateId: string) {
    return fetch(`/api/memory/candidates/${candidateId}/reject`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => parseJson<{ ok: boolean }>(r));
  },
};

function wsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${proto}//${location.host}/ws`);
  const token = controlToken();
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

export function useRunEvents(runId: string | null): {
  events: RunEvent[];
  error: string | null;
  connected: boolean;
} {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const afterRef = useRef<string | null>(null);
  const eventsRef = useRef<RunEvent[]>([]);

  useEffect(() => {
    if (!runId) {
      setEvents([]);
      eventsRef.current = [];
      afterRef.current = null;
      return;
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pushEvent = (ev: RunEvent) => {
      if (eventsRef.current.some((e) => e.event_id === ev.event_id)) return;
      eventsRef.current = [...eventsRef.current, ev];
      afterRef.current = ev.event_id;
      setEvents(eventsRef.current);
    };

    const connect = () => {
      if (cancelled) return;
      ws = new WebSocket(wsUrl());
      ws.onopen = () => {
        if (cancelled) return;
        setConnected(true);
        setError(null);
        attempt = 0;
        ws?.send(
          JSON.stringify({
            op: "subscribe",
            run_id: runId,
            after: afterRef.current,
          }),
        );
      };
      ws.onmessage = (msg) => {
        try {
          const data = JSON.parse(String(msg.data)) as
            | { op: "event"; event: RunEvent }
            | { op: "error"; error: ErrorEnvelope };
          if (data.op === "event") pushEvent(data.event);
          else setError(data.error.message);
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (cancelled) return;
        const delay = Math.min(30_000, 500 * 2 ** attempt);
        attempt += 1;
        timer = setTimeout(connect, delay);
      };
      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [runId]);

  return { events, error, connected };
}
