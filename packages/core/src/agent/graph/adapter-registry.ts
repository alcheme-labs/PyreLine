import type { NodeAdapter } from "../model-node.js";

export class NodeAdapterRegistry {
  private readonly adapters = new Map<string, NodeAdapter>();

  register(type_id: string, adapter: NodeAdapter): void {
    this.adapters.set(type_id, adapter);
  }

  get(type_id: string): NodeAdapter {
    if (type_id === "subagent" && !this.adapters.has("subagent")) {
      throw new Error("WP-3 required: subagent adapter not registered");
    }
    const a = this.adapters.get(type_id);
    if (!a) {
      if (type_id.startsWith("subagent")) {
        throw new Error("WP-3 required: subagent adapter not registered");
      }
      throw new Error(`adapter not registered: ${type_id}`);
    }
    return a;
  }

  has(type_id: string): boolean {
    return this.adapters.has(type_id);
  }
}
