import { Hono } from "hono";
import { z } from "zod";
import type { CoreFacade } from "@xinhuo/core";
import { GoalContractSchema, EvidenceContractSchema } from "@xinhuo/contracts";
import { errorBody, handleRoute, validationError } from "../errors.js";

const RuntimeCore = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("main") }),
  z.object({
    kind: z.literal("package"),
    package_id: z.string().min(1),
    exact_version: z.string().min(1),
  }),
]);

const RuntimeChild = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    preferred: z.literal("same_as_core"),
  }),
  z.object({
    enabled: z.literal(true),
    preferred: z.literal("package"),
    package_id: z.string().min(1),
    exact_version: z.string().min(1),
  }),
]);

const RuntimePatch = z.object({
  core: RuntimeCore.optional(),
  child: RuntimeChild.optional(),
});

const CreateTask = z.object({
  project_id: z.string().min(1),
  parent_task_id: z.string().optional(),
  title: z.string().min(1),
  goal: GoalContractSchema.optional(),
  evidence_contract: EvidenceContractSchema.optional(),
  aux_kind: z.enum(["lane", "milestone"]).optional(),
});

const SplitTask = z.object({
  parts: z
    .array(
      z.object({
        title: z.string().min(1),
        aux_kind: z.enum(["lane", "milestone"]).optional(),
      }),
    )
    .min(1),
});

const ModelHandle = z.object({
  endpoint_id: z.string().min(1),
  model_id: z.string().min(1),
});

const StartRun = z.object({
  model: ModelHandle,
  objective: z.string().min(1).optional(),
});

const MemoryPolicyBody = z.object({
  enabled: z.boolean().optional(),
  top_k: z.number().optional(),
  min_score: z.number().optional(),
  when: z.enum(["run_start", "each_turn", "supervisor_only"]).optional(),
  intensity: z.enum(["off", "light", "full"]).optional(),
});

const ApprovalPolicyBody = z.object({
  mode: z.enum(["request", "assist", "full"]),
});

const StartRunWithPackage = z.object({
  package_id: z.string().min(1),
  exact_version: z.string().min(1),
  model: ModelHandle,
});

export function tasksRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.post("/", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = CreateTask.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const task = core.createTask(parsed.data);
      return c.json(task);
    }),
  );

  app.get("/:id/ledger", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const types = c.req.query("types");
      return c.json(
        core.getTaskLedger(id, {
          types: types
            ? types.split(",").map((s) => s.trim()).filter(Boolean)
            : undefined,
        }),
      );
    }),
  );

  app.post("/:id/split", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = SplitTask.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const children = core.splitTask({
        parent_task_id: id,
        parts: parsed.data.parts,
      });
      return c.json({ children });
    }),
  );

  app.post("/:id/runs", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = StartRun.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const result = await core.startRun(id, parsed.data.model, {
        objective: parsed.data.objective,
      });
      return c.json(result);
    }),
  );

  app.get("/:id/runtime", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(core.getTaskRuntime(id));
    }),
  );

  app.put("/:id/runtime", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = RuntimePatch.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      try {
        return c.json(core.setTaskRuntime(id, parsed.data));
      } catch (err) {
        if (err && typeof err === "object" && "code" in err) {
          const code = (err as { code: string }).code;
          if (code === "TASK_NOT_FOUND") {
            return c.json(
              errorBody({
                code: "TASK_NOT_FOUND",
                category: "validation",
                retryable: false,
                message: err instanceof Error ? err.message : String(err),
                evidence: [],
              }),
              404,
            );
          }
          if (code === "PACKAGE_NOT_FOUND") {
            return c.json(
              errorBody({
                code: "PACKAGE_NOT_FOUND",
                category: "validation",
                retryable: false,
                message: err instanceof Error ? err.message : String(err),
                evidence: [],
              }),
              400,
            );
          }
        }
        throw err;
      }
    }),
  );

  app.get("/:id/memory-policy", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(core.getMemoryPolicy(id));
    }),
  );

  app.put("/:id/memory-policy", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = MemoryPolicyBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(core.setMemoryPolicy(id, parsed.data));
    }),
  );

  app.get("/:id/approval-policy", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json(core.getApprovalPolicy(id));
    }),
  );

  app.put("/:id/approval-policy", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = ApprovalPolicyBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json(core.setApprovalPolicy(id, parsed.data));
    }),
  );

  app.post("/:id/runs/with-package", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = StartRunWithPackage.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const result = await core.startRunWithPackage(id, parsed.data);
      return c.json(result);
    }),
  );

  app.get("/:id/latest-run", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const run_id = core.latestRunIdForTask(id);
      if (!run_id) {
        return c.json(
          errorBody({
            code: "RUN_NOT_FOUND",
            category: "validation",
            retryable: false,
            message: `no run for task ${id}`,
            evidence: [],
          }),
          404,
        );
      }
      return c.json({ run_id });
    }),
  );

  return app;
}
