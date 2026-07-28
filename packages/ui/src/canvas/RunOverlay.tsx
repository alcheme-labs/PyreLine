import type { RunEvent } from "../api";

export type NodeStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "suspended";

export interface RunOverlayState {
  nodeStatus: Record<string, NodeStatus>;
  activeEdges: string[];
}

/**
 * Derive per-node status + active edges from a run's event stream (B2).
 * Pure so it can be unit tested and reused by the canvas overlay.
 */
export function deriveOverlay(
  events: RunEvent[],
  edges: Array<{ id: string; source: string; target: string }>,
): RunOverlayState {
  const nodeStatus: Record<string, NodeStatus> = {};
  const producedBy = new Set<string>();

  for (const ev of events) {
    const nodeId = ev.node_id;
    if (nodeId) {
      switch (ev.type) {
        case "node_started":
          nodeStatus[nodeId] = "running";
          break;
        case "node_completed":
          nodeStatus[nodeId] = "completed";
          producedBy.add(nodeId);
          break;
        case "node_failed":
          nodeStatus[nodeId] = "failed";
          break;
        case "node_suspended":
        case "approval_requested":
          nodeStatus[nodeId] = "suspended";
          break;
        default:
          break;
      }
    }
    const p = ev.payload as { producer_node_id?: string } | undefined;
    if (ev.type === "envelope_produced" && p?.producer_node_id) {
      producedBy.add(p.producer_node_id);
    }
  }

  const activeEdges = edges
    .filter((e) => producedBy.has(e.source))
    .map((e) => e.id);

  return { nodeStatus, activeEdges };
}
