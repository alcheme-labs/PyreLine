import { z } from "zod";

export const TaskCoreBindingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("main") }),
  z.object({
    kind: z.literal("package"),
    package_id: z.string().min(1),
    exact_version: z.string().min(1),
  }),
]);

export const TaskChildBindingSchema = z.discriminatedUnion("enabled", [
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

export const TaskRuntimeSettingsSchema = z.object({
  core: TaskCoreBindingSchema,
  child: TaskChildBindingSchema,
});

export type TaskCoreBinding = z.infer<typeof TaskCoreBindingSchema>;
export type TaskChildBinding = z.infer<typeof TaskChildBindingSchema>;
export type TaskRuntimeSettings = z.infer<typeof TaskRuntimeSettingsSchema>;

export function taskRuntimeSettingKey(taskId: string): string {
  return `task_runtime:${taskId}`;
}

export function defaultTaskRuntime(): TaskRuntimeSettings {
  return { core: { kind: "main" }, child: { enabled: false } };
}
