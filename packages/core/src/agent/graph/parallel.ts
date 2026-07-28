import type { ExecutionPlan, NodeResult } from "@xinhuo/contracts";

export function partitionReadyNodes(
  plan: ExecutionPlan,
  ready: string[],
  types: Map<string, { effect_profile: string }>,
): { parallel: string[]; serial: string[] } {
  const parallel: string[] = [];
  const serial: string[] = [];

  for (const id of ready) {
    const instance = plan.resolved_node_instances.find((n) => n.node_id === id);
    const typeProfile =
      types.get(id)?.effect_profile ??
      (instance ? types.get(instance.type_ref.type_id)?.effect_profile : undefined) ??
      "non_idempotent";

    if (typeProfile === "pure" || typeProfile === "read_only") {
      parallel.push(id);
    } else {
      serial.push(id);
    }
  }

  return { parallel: parallel.sort(), serial: serial.sort() };
}

export async function runParallel(
  nodes: string[],
  exec: (node_id: string) => Promise<NodeResult>,
): Promise<Map<string, NodeResult>> {
  const entries = await Promise.all(
    nodes.map(async (id) => {
      const result = await exec(id);
      return [id, result] as const;
    }),
  );
  return new Map(entries);
}
