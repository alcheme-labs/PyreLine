import type { RunEventLike } from "./causal-extractor.js";
import type { CausalExperienceStore } from "./causal-experience.js";
import type { MemoryGraph } from "./memory-graph.js";

export type ChainStep = { episode_id: string; label: string };

export type FailureChain = {
  steps: ChainStep[];
  edges: Array<{ from: string; to: string; rel: "precedes" | "causes" }>;
};

type Meaningful = {
  summary: string;
  kind: string;
  label: string;
  is_anchor: boolean;
  err?: string;
  node?: string;
};

function digestPart(digest: string | undefined, key: string): string | undefined {
  if (!digest) return undefined;
  const m = new RegExp(`(?:^|;)${key}=([^;]+)`).exec(digest);
  return m?.[1]?.trim() || undefined;
}

/**
 * Build a 2–5 step failure window from run events (no full-loop tree).
 * Prefer anchor matching `anchorAction` + optional err from stateDigest.
 */
export function extractFailureChain(
  events: RunEventLike[],
  ensureEpisode: (step: { summary: string; kind: string }) => string,
  opts?: { anchorAction?: string; stateDigest?: string },
): FailureChain {
  const meaningful: Meaningful[] = [];
  for (const ev of events) {
    const node = ev.node_id;
    if (ev.type === "tool_settled") {
      const p = ev.payload as {
        tool_name?: string;
        ok?: boolean;
        error?: string;
      };
      const tool = p.tool_name ?? "tool";
      if (p.ok === false) {
        const err = String(p.error ?? "fail").slice(0, 80);
        meaningful.push({
          summary: `tool ${tool} failed: ${err}`,
          kind: "failure",
          label: `tool:${tool}`,
          is_anchor: true,
          err,
          node,
        });
      } else {
        meaningful.push({
          summary: `tool ${tool} ok`,
          kind: "observation",
          label: `tool:${tool}`,
          is_anchor: false,
          node,
        });
      }
    } else if (ev.type === "node_failed") {
      const p = ev.payload as { error?: { code?: string; message?: string } };
      const code = p.error?.code ?? "node_failed";
      meaningful.push({
        summary: `node failed: ${code}`,
        kind: "failure",
        label: "node_execute",
        is_anchor: true,
        err: code,
        node,
      });
    } else if (ev.type === "run_failed") {
      meaningful.push({
        summary: "run failed",
        kind: "failure",
        label: "run",
        is_anchor: true,
        node,
      });
    }
  }

  let anchorIdx = -1;
  const want = opts?.anchorAction;
  const wantErr = digestPart(opts?.stateDigest, "err");
  const wantNode = digestPart(opts?.stateDigest, "node");
  if (want) {
    for (let i = 0; i < meaningful.length; i++) {
      const m = meaningful[i]!;
      if (!m.is_anchor || m.label !== want) continue;
      if (
        wantErr &&
        m.err &&
        !m.err.includes(wantErr) &&
        !wantErr.includes(m.err)
      ) {
        continue;
      }
      if (wantNode && m.node && m.node !== wantNode) continue;
      anchorIdx = i;
      break;
    }
    // fallback: action-only if disambiguation missed
    if (anchorIdx < 0) {
      for (let i = 0; i < meaningful.length; i++) {
        const m = meaningful[i]!;
        if (m.is_anchor && m.label === want) {
          anchorIdx = i;
          break;
        }
      }
    }
  }
  if (anchorIdx < 0) {
    for (let i = meaningful.length - 1; i >= 0; i--) {
      if (meaningful[i]!.is_anchor) {
        anchorIdx = i;
        break;
      }
    }
  }
  if (anchorIdx < 0) return { steps: [], edges: [] };

  const start = Math.max(0, anchorIdx - 3);
  let window = meaningful.slice(start, anchorIdx + 1);
  if (window.length < 2) {
    // Need at least 2 nodes: invent a precedes context from last non-empty
    const prev = meaningful.slice(0, anchorIdx).filter((m) => !m.is_anchor);
    if (prev.length > 0) {
      window = [prev[prev.length - 1]!, meaningful[anchorIdx]!];
    } else {
      return { steps: [], edges: [] };
    }
  }
  if (window.length > 5) window = window.slice(-5);

  const steps: ChainStep[] = window.map((w) => ({
    episode_id: ensureEpisode({ summary: w.summary, kind: w.kind }),
    label: w.label,
  }));

  const edges: FailureChain["edges"] = [];
  for (let i = 0; i < steps.length - 1; i++) {
    const last = i === steps.length - 2;
    edges.push({
      from: steps[i]!.episode_id,
      to: steps[i + 1]!.episode_id,
      rel: last && window[i + 1]?.is_anchor ? "causes" : "precedes",
    });
  }
  // Cap edges at 4
  return { steps, edges: edges.slice(0, 4) };
}

export function persistChain(
  graph: MemoryGraph,
  causal: CausalExperienceStore,
  experienceId: string,
  chain: FailureChain,
  taskId: string,
): void {
  if (chain.steps.length === 0) return;
  const edgeIds: string[] = [];
  for (const e of chain.edges) {
    edgeIds.push(
      graph.link({
        from: { id: e.from, kind: "episode" },
        to: { id: e.to, kind: "episode" },
        rel: e.rel,
      }),
    );
  }
  for (const s of chain.steps) {
    graph.anchorToTask({ kind: "episode", id: s.episode_id }, taskId);
    graph.link({
      from: { id: experienceId, kind: "causal" },
      to: { id: s.episode_id, kind: "episode" },
      rel: "evidence_for",
    });
  }
  const cur = causal.get(experienceId);
  if (!cur) return;
  const episode_ids = Array.from(
    new Set([
      ...(cur.evidence?.episode_ids ?? []),
      ...chain.steps.map((s) => s.episode_id),
    ]),
  );
  const mergedEdges = Array.from(
    new Set([...(cur.evidence?.edge_ids ?? []), ...edgeIds]),
  );
  causal.setEvidence(experienceId, {
    episode_ids,
    edge_ids: mergedEdges,
  });
}
