import type Database from "better-sqlite3";
import type { EvidenceContract, ServiceDecision, TaskStatus } from "@xinhuo/contracts";
import { newId, now } from "../kernel/ids.js";
import type { LedgerStore } from "./ledger-store.js";

export interface CompletionProposal {
  task_id: string;
  run_id: string;
  summary: string;
  evidence_refs: string[];
  open_issues: string[];
}

function resolveRef(db: Database.Database, ref: string): boolean {
  if (ref.startsWith("run_event:")) {
    const eventId = ref.slice("run_event:".length);
    const row = db
      .prepare(`SELECT 1 AS ok FROM run_event WHERE event_id = ?`)
      .get(eventId);
    return !!row;
  }
  if (ref.startsWith("artifact:")) {
    const artifactId = ref.slice("artifact:".length);
    const row = db
      .prepare(`SELECT 1 AS ok FROM data_envelope WHERE envelope_id = ?`)
      .get(artifactId);
    return !!row;
  }
  return false;
}

export function acceptCompletion(
  db: Database.Database,
  ledger: LedgerStore,
  p: CompletionProposal,
): ServiceDecision {
  const proposal_id = newId();
  const task = ledger.getTask(p.task_id);
  if (!task) {
    return {
      proposal_id,
      accepted: false,
      reason: `task not found: ${p.task_id}`,
      decision_event_ref: "",
    };
  }

  const status = task.status as TaskStatus;
  if (status !== "in_progress" && status !== "review") {
    return {
      proposal_id,
      accepted: false,
      reason: `task status must be in_progress|review, got ${status}`,
      decision_event_ref: "",
    };
  }

  const contract = task.evidence_contract as EvidenceContract | undefined;
  const missing: string[] = [];
  const required = (contract?.requirements ?? []).filter((r) => r.required);
  const needsHuman = required.some((r) => r.evidence_type === "human_confirmation");

  for (const req of required) {
    if (req.evidence_type === "human_confirmation" && needsHuman) {
      // human confirmation is satisfied by stopping at review, not auto-done
      continue;
    }
    const rows = db
      .prepare(
        `SELECT content_ref FROM evidence
         WHERE task_id = ? AND requirement_id = ? AND evidence_type = ?`,
      )
      .all(p.task_id, req.requirement_id, req.evidence_type) as Array<{
      content_ref: string;
    }>;
    if (rows.length < req.min_count) {
      missing.push(
        `${req.requirement_id}:${req.evidence_type} count ${rows.length}<${req.min_count}`,
      );
      continue;
    }
  }

  for (const ref of p.evidence_refs) {
    if (!resolveRef(db, ref)) {
      missing.push(`unresolvable ref:${ref}`);
    }
  }

  if (missing.length > 0) {
    const decision_event_ref = newId();
    db.prepare(
      `INSERT INTO task_event (event_id, task_id, type, payload, created_at)
       VALUES (?, ?, 'decision', ?, ?)`,
    ).run(
      decision_event_ref,
      p.task_id,
      JSON.stringify({
        proposal_id,
        accepted: false,
        reason: missing.join("; "),
        summary: p.summary,
      }),
      now(),
    );
    return {
      proposal_id,
      accepted: false,
      reason: missing.join("; "),
      decision_event_ref,
    };
  }

  const version = ledger.getTaskVersion(p.task_id)!;
  let resulting_version = version;

  if (needsHuman) {
    if (status === "in_progress") {
      const ok = ledger.applyStatusTransition(
        p.task_id,
        "review",
        version,
        "completion:await_human",
      );
      if (!ok) {
        return {
          proposal_id,
          accepted: false,
          reason: "version conflict during transition to review",
          decision_event_ref: "",
        };
      }
      resulting_version = version + 1;
    }
  } else {
    let v = version;
    if (status === "in_progress") {
      const ok = ledger.applyStatusTransition(
        p.task_id,
        "review",
        v,
        "completion:to_review",
      );
      if (!ok) {
        return {
          proposal_id,
          accepted: false,
          reason: "version conflict during transition to review",
          decision_event_ref: "",
        };
      }
      v += 1;
    }
    const ok = ledger.applyStatusTransition(p.task_id, "done", v, "completion:accepted");
    if (!ok) {
      return {
        proposal_id,
        accepted: false,
        reason: "version conflict during transition to done",
        decision_event_ref: "",
      };
    }
    resulting_version = v + 1;
  }

  const decision_event_ref = newId();
  db.prepare(
    `INSERT INTO task_event (event_id, task_id, type, payload, created_at)
     VALUES (?, ?, 'decision', ?, ?)`,
  ).run(
    decision_event_ref,
    p.task_id,
    JSON.stringify({
      proposal_id,
      accepted: true,
      resulting_version,
      summary: p.summary,
      open_issues: p.open_issues,
      run_id: p.run_id,
    }),
    now(),
  );

  return {
    proposal_id,
    accepted: true,
    resulting_version,
    decision_event_ref,
  };
}
