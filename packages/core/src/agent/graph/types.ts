export type NodeStatus =
  | "pending"
  | "ready"
  | "running"
  | "suspended"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export interface GraphRuntimeState {
  node_status: Record<string, NodeStatus>;
  active_executions: Record<string, string>;
  producer_skipped: string[];
}
