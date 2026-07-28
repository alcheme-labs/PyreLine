export const PKG = "@xinhuo/core";

export {
  createCoreFacade,
  CoreFacade,
  type CoreFacadeOptions,
  type RunMetaView,
  endpointsTemplatePath,
  endpointsTemplateExists,
} from "./facade.js";

export type { ModelHandle } from "./agent/pi/provider-registry.js";
export {
  TaskRuntimeSettingsSchema,
  defaultTaskRuntime,
  type TaskRuntimeSettings,
  type TaskCoreBinding,
  type TaskChildBinding,
} from "./agent/task-runtime.js";
export type { Project } from "./ledger/ledger-store.js";
export type { Checkpoint } from "./kernel/checkpoint.js";
export type { RecoveryReport } from "./kernel/recovery.js";
export { EventStore, eventBus } from "./kernel/event-store.js";
export {
  ensureWorkspaceDirs,
  workspacePaths,
} from "./kernel/paths.js";
export {
  loadEndpoints,
  EndpointConfigSchema,
  type EndpointConfig,
} from "./agent/endpoints-config.js";
export { recover } from "./kernel/recovery.js";
export {
  DEFAULT_CODING_SYSTEM_PROMPT,
  DEFAULT_PLAN_SYSTEM_PROMPT,
  DEFAULT_AGENT_SYSTEM_PROMPT,
  SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  buildDefaultCodingSystemPrompt,
} from "./agent/pi/default-system-prompt.js";
