export { HOST_PROTOCOL_VERSION } from "./version.js"
export * as Webview from "./webview/index.js"
// 同时平铺 re-export，方便消费方直接 import { ChatMessageData, ... } from "@loom/host-protocol"
export * from "./webview/index.js"
export * from "./shared/memoryTarget.js"
export * from "./shared/tokenEvent.js"
export * from "./shared/pluginManagerMessages.js"
export * as Data from "./data/index.js"
export * from "./data/review.js"
export * from "./data/remoteExecution.js"
export * from "./data/conversationFork.js"
// app-server 协议（北极星 Phase 6）：版本化子命名空间，避免与 webview/data 层平铺名冲突，
// 消费方走 `import { AppServerV1 } from "@loom/host-protocol"`。
export * as AppServerV1 from "./app-server/v1/index.js"
// 云端工作位置 Runner 协议 v1（Loom Runner ↔ 宿主控制面与 WorkspaceLocation schema）
export * as RunnerV1 from "./runner/v1/index.js"
export {
  WorkspaceLocationSchema,
  OfflineApprovalPolicySchema,
  RunnerPermissionModeSchema,
} from "./runner/v1/index.js"
export type {
  WorkspaceLocation,
  OfflineApprovalPolicy,
  RunnerPermissionMode,
} from "./runner/v1/index.js"
// Private host authentication control plane; never project these payloads to UI.
export * as AuthStoreV1 from "./auth-store/v1/index.js"
export {
  redactUrlPath,
  redactToolName,
  redactSlashCommand,
  sanitizeErrorText,
  scrubSecrets,
  redactUrlCredentials,
  extractRawError,
  formatRawErrorSummary,
  sanitizeLogMeta,
  BUILTIN_TOOLS,
  BUILTIN_SLASH,
  BUILTIN_MCP,
  BUILTIN_SKILL,
} from "./data/log-redact.js"
export type { RawErrorDiagnostics } from "./data/log-redact.js"
export { scrubSecretTextFields, SECRET_TEXT_FIELD_PATHS, NON_SECRET_STRING_FIELD_PATHS } from "./data/log-secret-fields.js"
// LogEvent 类型平铺导出（与 redactUrlPath 等同风格），方便 webview-ui 组件直接 `import type { LogEvent } from "@loom/host-protocol"`
// Schema 留在 Data.LogEventSchema 不平铺，避免 zod runtime 双源
export type { LogEvent } from "./data/log.js"
