import type Database from "better-sqlite3";
import type {
  AgentPackageContract,
  AgentPackageRef,
  LoopSpec,
} from "@xinhuo/contracts";

export class AgentPackageRegistry {
  constructor(private readonly db: Database.Database) {}

  get(
    package_id: string,
    exact_version: string,
  ): AgentPackageContract | null {
    const row = this.db
      .prepare(
        `SELECT contract_json FROM agent_package WHERE package_id = ? AND package_version = ?`,
      )
      .get(package_id, exact_version) as { contract_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.contract_json) as AgentPackageContract;
  }

  getByHash(
    package_id: string,
    content_hash: string,
  ): AgentPackageContract | null {
    const row = this.db
      .prepare(
        `SELECT contract_json FROM agent_package WHERE package_id = ? AND content_hash = ?`,
      )
      .get(package_id, content_hash) as { contract_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.contract_json) as AgentPackageContract;
  }

  getLoopSpecSnapshot(
    package_id: string,
    exact_version: string,
  ): LoopSpec | null {
    const row = this.db
      .prepare(
        `SELECT loopspec_json FROM agent_package WHERE package_id = ? AND package_version = ?`,
      )
      .get(package_id, exact_version) as { loopspec_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.loopspec_json) as LoopSpec;
  }

  list(package_id?: string): AgentPackageRef[] {
    const rows = package_id
      ? (this.db
          .prepare(
            `SELECT package_id, package_version AS exact_version, content_hash
             FROM agent_package WHERE package_id = ?
             ORDER BY registry_revision ASC`,
          )
          .all(package_id) as AgentPackageRef[])
      : (this.db
          .prepare(
            `SELECT package_id, package_version AS exact_version, content_hash
             FROM agent_package
             ORDER BY package_id ASC, registry_revision ASC`,
          )
          .all() as AgentPackageRef[]);
    return rows;
  }
}
