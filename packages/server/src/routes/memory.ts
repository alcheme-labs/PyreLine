import { Hono } from "hono";
import { z } from "zod";
import type { CoreFacade } from "@xinhuo/core";
import { errorBody, handleRoute, validationError } from "../errors.js";

const RebuildBody = z.object({
  items: z
    .array(
      z.object({
        kind: z.enum(["episode", "semantic"]),
        id: z.string().min(1),
        vector: z.array(z.number()),
        model_ref: z.string().min(1),
      }),
    )
    .optional(),
});

const ActorBody = z.object({
  actor: z.string().min(1).optional(),
});

export function memoryRoutes(core: CoreFacade): Hono {
  const app = new Hono();

  app.get("/tasks/:id/memory/context", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const ctx = core.getMemoryContext(id);
      const bypass = core.memoryBuilder.listSemanticsBypass(id);
      return c.json({ ...ctx, semantics_bypass: bypass });
    }),
  );

  app.get("/tasks/:id/memory/contested", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json({ contested: core.listContested(id) });
    }),
  );

  app.get("/tasks/:id/memory/candidates", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json({
        candidates: await core.listConsolidationCandidates(id),
      });
    }),
  );

  app.post("/memory/candidates/:id/accept", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => ({}));
      const parsed = ActorBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const semantic_id = core.acceptConsolidationCandidate(
        id,
        parsed.data.actor ?? "user",
      );
      return c.json({ semantic_id });
    }),
  );

  app.post("/memory/candidates/:id/reject", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => ({}));
      const parsed = ActorBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      core.rejectConsolidationCandidate(id, parsed.data.actor ?? "user");
      return c.json({ ok: true });
    }),
  );

  app.get("/tasks/:id/causal/candidates", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      return c.json({ candidates: core.listCausalCandidates(id) });
    }),
  );

  app.post("/causal/:id/confirm", (c) =>
    handleRoute(c, async () => {
      const ok = core.confirmCausalExperience(c.req.param("id"));
      if (!ok) {
        return c.json(errorBody(validationError("not found", "NOT_FOUND")), 404);
      }
      return c.json({ ok: true });
    }),
  );

  const PromoteBody = z.object({ to: z.enum(["project", "user"]) });
  app.post("/causal/:id/promote", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = PromoteBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const ok = core.promoteCausalScope(c.req.param("id"), parsed.data.to);
      if (!ok) {
        return c.json(errorBody(validationError("not found", "NOT_FOUND")), 404);
      }
      return c.json({ ok: true });
    }),
  );

  const RecallBody = z.object({
    enabled: z.boolean(),
    weight: z.number(),
    min_confidence: z.number(),
    min_score: z.number().optional(),
    top_k: z.number().optional(),
    scopes: z.array(z.enum(["task", "project", "user"])),
  });
  app.post("/tasks/:id/causal/recall", (c) =>
    handleRoute(c, async () => {
      const id = c.req.param("id");
      const raw = await c.req.json().catch(() => null);
      const parsed = RecallBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      return c.json({ recalled: core.recallCausal(id, parsed.data) });
    }),
  );

  app.get("/causal/:id/chain", (c) =>
    handleRoute(c, async () => {
      const chain = core.getCausalChain(c.req.param("id"));
      if (!chain) {
        return c.json(errorBody(validationError("not found", "NOT_FOUND")), 404);
      }
      return c.json(chain);
    }),
  );

  app.get("/memory/prune-settings", (c) =>
    handleRoute(c, async () => c.json(core.getMemoryPruneSettings())),
  );

  const PruneSettingsBody = z.object({
    mode: z.enum(["manual", "auto"]).optional(),
    min_apply_confidence: z.number().optional(),
    scopes: z.array(z.enum(["causal", "semantic"])).optional(),
  });
  app.put("/memory/prune-settings", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = PruneSettingsBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const cur = core.getMemoryPruneSettings();
      return c.json(core.setMemoryPruneSettings({ ...cur, ...parsed.data }));
    }),
  );

  app.post("/tasks/:id/memory/prune", (c) =>
    handleRoute(c, async () => {
      return c.json(await core.runMemoryPrune(c.req.param("id")));
    }),
  );

  app.get("/memory/prune-candidates", (c) =>
    handleRoute(c, async () => {
      return c.json({ candidates: core.listPruneCandidates() });
    }),
  );

  app.post("/memory/prune-candidates/:id/accept", (c) =>
    handleRoute(c, async () => {
      const ok = core.applyPruneCandidate(c.req.param("id"));
      if (!ok) {
        return c.json(errorBody(validationError("not found", "NOT_FOUND")), 404);
      }
      return c.json({ ok: true });
    }),
  );

  app.post("/memory/prune-candidates/:id/reject", (c) =>
    handleRoute(c, async () => {
      const ok = core.rejectPruneCandidate(c.req.param("id"));
      if (!ok) {
        return c.json(errorBody(validationError("not found", "NOT_FOUND")), 404);
      }
      return c.json({ ok: true });
    }),
  );

  app.get("/memory/eval-settings", (c) =>
    handleRoute(c, async () => c.json(core.getMemoryEvalSettings())),
  );

  const EvalSettingsBody = z.object({
    enabled: z.boolean().optional(),
    period_hours: z.number().optional(),
    daily_quota: z.number().optional(),
    defer_on_overload: z.boolean().optional(),
    harm_promote: z.number().optional(),
    heat_promote: z.number().optional(),
    cold_harm_max: z.number().optional(),
    cold_heat_max: z.number().optional(),
    cold_age_hours: z.number().optional(),
  });
  app.put("/memory/eval-settings", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => null);
      const parsed = EvalSettingsBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const cur = core.getMemoryEvalSettings();
      return c.json(core.setMemoryEvalSettings({ ...cur, ...parsed.data }));
    }),
  );

  app.post("/memory/eval/tick", (c) =>
    handleRoute(c, async () => c.json(core.runMemoryEvalTick())),
  );

  app.get("/memory/cleanup-reminders", (c) =>
    handleRoute(c, async () => {
      return c.json({ reminders: core.listCleanupReminders(false) });
    }),
  );

  app.post("/memory/cleanup-reminders/:id/dismiss", (c) =>
    handleRoute(c, async () => {
      const ok = core.dismissCleanupReminder(c.req.param("id"));
      if (!ok) {
        return c.json(errorBody(validationError("not found", "NOT_FOUND")), 404);
      }
      return c.json({ ok: true });
    }),
  );

  app.post("/memory/vectors/rebuild", (c) =>
    handleRoute(c, async () => {
      const raw = await c.req.json().catch(() => ({}));
      const parsed = RebuildBody.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          errorBody(validationError(parsed.error.message, "INVALID_BODY")),
          400,
        );
      }
      const items = parsed.data.items;
      if (!items || items.length === 0) {
        // No external loader: re-write current rows (no-op if empty after corruption)
        const backup = core.vectors.loadAll();
        const result = core.wipeAndRebuildVectors(() => backup);
        return c.json(result);
      }
      const result = core.wipeAndRebuildVectors(() =>
        items.map((it) => ({
          kind: it.kind,
          id: it.id,
          vector: Float32Array.from(it.vector),
          model_ref: it.model_ref,
        })),
      );
      return c.json(result);
    }),
  );

  return app;
}
