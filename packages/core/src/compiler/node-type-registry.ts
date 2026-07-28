import type { NodeTypeContract } from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";

export class NodeTypeRegistry {
  private readonly byKey = new Map<string, NodeTypeContract>();

  private key(type_id: string, contract_version: string): string {
    return `${type_id}@${contract_version}`;
  }

  register(type: NodeTypeContract): void {
    const k = this.key(type.type_id, type.contract_version);
    if (this.byKey.has(k)) {
      throw new Error(`node type conflict: ${k}`);
    }
    this.byKey.set(k, type);
  }

  get(type_id: string, contract_version: string): NodeTypeContract | null {
    return this.byKey.get(this.key(type_id, contract_version)) ?? null;
  }

  adapterHash(type_id: string, contract_version: string): string {
    const t = this.get(type_id, contract_version);
    if (!t) {
      throw new Error(`unknown node type: ${type_id}@${contract_version}`);
    }
    return contentHash(t);
  }

  list(): NodeTypeContract[] {
    return [...this.byKey.values()].sort((a, b) => {
      const ka = `${a.type_id}@${a.contract_version}`;
      const kb = `${b.type_id}@${b.contract_version}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  }
}
