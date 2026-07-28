import type {
  EvidenceContract,
  EvidenceRequirement,
} from "@xinhuo/contracts";
import { contentHash } from "../kernel/canonical.js";

function asRequirements(schema: Record<string, unknown>): EvidenceRequirement[] {
  const raw = schema.requirements;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is EvidenceRequirement =>
      !!r &&
      typeof r === "object" &&
      typeof (r as EvidenceRequirement).requirement_id === "string" &&
      typeof (r as EvidenceRequirement).evidence_type === "string",
  );
}

function normalizeReq(r: EvidenceRequirement): EvidenceRequirement {
  return {
    requirement_id: r.requirement_id,
    description: r.description,
    evidence_type: r.evidence_type,
    required: r.required,
    mandatory_for_descendants: r.mandatory_for_descendants ?? false,
    min_count: r.min_count ?? 1,
    ...(r.goal_scope !== undefined ? { goal_scope: r.goal_scope } : {}),
  };
}

/** Shared by dynamic invoke_agent and explicit SubagentNode (R-25/R-41). */
export function mergeChildEvidenceContract(
  parent: EvidenceContract,
  packageEvidenceSchema: Record<string, unknown>,
): { contract: EvidenceContract; hash: string } {
  const parentReqs = parent.requirements
    .filter((r) => r.mandatory_for_descendants)
    .map(normalizeReq);
  const pkgReqs = asRequirements(packageEvidenceSchema).map(normalizeReq);

  const byId = new Map<string, EvidenceRequirement>();
  for (const r of parentReqs) byId.set(r.requirement_id, r);
  for (const r of pkgReqs) {
    const existing = byId.get(r.requirement_id);
    if (!existing) {
      byId.set(r.requirement_id, r);
      continue;
    }
    if (existing.evidence_type !== r.evidence_type) {
      throw new Error(
        `evidence type intersection empty for requirement_id=${r.requirement_id}`,
      );
    }
    byId.set(r.requirement_id, {
      ...existing,
      required: existing.required || r.required,
      mandatory_for_descendants:
        existing.mandatory_for_descendants || r.mandatory_for_descendants,
      min_count: Math.max(existing.min_count, r.min_count),
      description: existing.description || r.description,
    });
  }

  const requirements = [...byId.values()].sort((a, b) =>
    a.requirement_id < b.requirement_id
      ? -1
      : a.requirement_id > b.requirement_id
        ? 1
        : 0,
  );

  const withoutHash = {
    contract_id: `child:${parent.contract_id}`,
    requirements,
  };
  const hash = contentHash(withoutHash);
  const contract: EvidenceContract = { ...withoutHash, contract_hash: hash };
  return { contract, hash };
}
