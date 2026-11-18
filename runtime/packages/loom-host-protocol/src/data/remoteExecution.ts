import { z } from "zod"
import { RemotePosixPathSchema } from "./remoteDirectory.js"
export { RemotePosixPathSchema } from "./remoteDirectory.js"

const id = z.string().min(1).max(256).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
const text = z.string().max(1_048_576)
const safeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const origin = z.string().url().refine(value => {
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) && url.origin === value }
  catch { return false }
}, "Expected an HTTP(S) origin without credentials or a path")

export const RemotePermissionModeSchema = z.enum(["plan", "default", "acceptEdits", "bypassPermissions"])
export type RemotePermissionMode = z.infer<typeof RemotePermissionModeSchema>
const remoteSourceAccountFields = { platformOrigin: origin, accountId: id }
export const PlatformRemoteSourceKeySchema = z.object({
  kind: z.literal("platform"), ...remoteSourceAccountFields,
  environmentId: z.string().max(32).regex(/^[1-9][0-9]*$/),
}).strict()
export type PlatformRemoteSourceKey = z.infer<typeof PlatformRemoteSourceKeySchema>
export const ManualRemoteSourceKeySchema = z.object({
  kind: z.literal("manual"), ...remoteSourceAccountFields, manualId: id,
}).strict()
export type ManualRemoteSourceKey = z.infer<typeof ManualRemoteSourceKeySchema>
// Persisted v1 bindings and task targets predate the source discriminator.
// Normalize only that exact legacy shape; unknown kinds and mixed sources remain invalid.
const LegacyRemoteSourceKeySchema = PlatformRemoteSourceKeySchema.omit({ kind: true })
  .transform((source): PlatformRemoteSourceKey => ({ kind: "platform", ...source }))
export const RemoteSourceKeySchema = z.union([
  z.discriminatedUnion("kind", [PlatformRemoteSourceKeySchema, ManualRemoteSourceKeySchema]),
  LegacyRemoteSourceKeySchema,
])
export type RemoteSourceKey = z.infer<typeof RemoteSourceKeySchema>
export const EnvironmentRefSchema = z.object({ kind: z.literal("remote-environment"), bindingId: id, displayName: z.string().min(1).max(256),
  start: safeInteger.optional(), end: safeInteger.optional(),
}).strict().refine(value => value.start === undefined ? value.end === undefined : value.end !== undefined && value.end > value.start,
  "Environment mention requires a complete nonempty UTF-16 range")
export type EnvironmentRef = z.infer<typeof EnvironmentRefSchema>
export const RemoteSshTargetSchema = z.object({ kind: z.literal("ssh"), bindingId: id, expectedBindingRevision: id }).strict()
export const ExecutionTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unselected"), reason: z.enum(["remote-target-removed", "target-invalid"]) }).strict(),
  z.object({ kind: z.literal("local") }).strict(), RemoteSshTargetSchema,
])
export type ExecutionTarget = z.infer<typeof ExecutionTargetSchema>

const connectionFields = {
  host: z.string().min(1).max(253).refine(value => !/[\s\0/@]/.test(value), "Invalid SSH host"),
  port: z.number().int().min(1).max(65535),
  username: z.string().min(1).max(128).refine(value => !/[\s\0]/.test(value), "Invalid SSH username"),
}
export const LocalRemoteBindingSchema = z.object({
  schemaVersion: z.literal(1), bindingId: id, revision: id, source: RemoteSourceKeySchema,
  name: z.string().min(1).max(256), description: z.string().max(4096).optional(), ...connectionFields,
  credentialRef: id.optional(), remoteCwd: RemotePosixPathSchema.optional(), hostKeyFingerprint: z.string().min(1).max(256).optional(),
  platformStatus: z.enum(["active", "inactive", "unknown"]),
  connectionStatus: z.enum(["unconfigured", "verifying", "ready", "failed", "blocked"]),
  syncedAt: safeInteger.optional(), disabledReason: z.string().max(1024).optional(),
}).strict()
export type LocalRemoteBinding = z.infer<typeof LocalRemoteBindingSchema>
/** Main-process-only frozen connection identity. Never accept this object from the renderer. */
export const FrozenSshTargetSchema = z.object({
  bindingId: id, bindingRevision: id, accountEpoch: safeInteger, source: RemoteSourceKeySchema,
  displayName: z.string().min(1).max(256), ...connectionFields,
  credentialRef: id, hostKeyFingerprint: z.string().min(1).max(256),
}).strict()
export type FrozenSshTarget = z.infer<typeof FrozenSshTargetSchema>
export const FrozenRemoteTargetSchema = FrozenSshTargetSchema.extend({ remoteCwd: RemotePosixPathSchema }).strict()
export type FrozenRemoteTarget = z.infer<typeof FrozenRemoteTargetSchema>
export const RemoteTargetSummarySchema = FrozenRemoteTargetSchema.omit({ credentialRef: true, hostKeyFingerprint: true, accountEpoch: true, source: true }).strict()
export type RemoteTargetSummary = z.infer<typeof RemoteTargetSummarySchema>

export const RemoteConversationContextSchema = z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(65536) }).strict()).max(50)
  .refine(turns => turns.reduce((bytes, turn) => bytes + new TextEncoder().encode(turn.content).byteLength, 0) <= 524288, "Conversation reference exceeds 512 KiB")
export const RemoteAssistantMessageSchema = z.object({ messageId: id, text: z.string().max(65536), createdAt: safeInteger }).strict()
export type RemoteAssistantMessage = z.infer<typeof RemoteAssistantMessageSchema>
export const ExecuteRemoteCommandInputSchema = z.object({
  sessionId: id, requestId: id, target: RemoteSshTargetSchema, command: text.min(1),
  remoteCwd: RemotePosixPathSchema, timeoutSeconds: z.number().int().min(1).max(86400),
}).strict()
export type ExecuteRemoteCommandInput = z.infer<typeof ExecuteRemoteCommandInputSchema>
export const RemoteTaskIdentitySchema = z.object({ sessionId: id, taskId: id, attemptId: id, bindingId: id, bindingRevision: id }).strict()
export type RemoteTaskIdentity = z.infer<typeof RemoteTaskIdentitySchema>

export const RemoteErrorCodeSchema = z.enum(["CONNECTION_FAILED", "AUTH_REQUIRED", "HOST_KEY_UNKNOWN", "HOST_KEY_CHANGED", "CAPABILITY_UNSUPPORTED", "PROFILE_UNSUPPORTED", "PROFILE_MISMATCH", "PERMISSION_DENIED", "GRANT_EXPIRED", "STALE", "CONFLICT", "INVALID_INPUT", "CANCELLED", "TIMED_OUT", "IO", "UNKNOWN_OUTCOME"])
export type RemoteErrorCode = z.infer<typeof RemoteErrorCodeSchema>
export const RemoteErrorSchema = z.object({ code: RemoteErrorCodeSchema, message: z.string().min(1).max(4096), retryable: z.boolean() }).strict()
export type RemoteError = z.infer<typeof RemoteErrorSchema>
export const RemoteTaskStateSchema = z.enum(["created", "preparing", "awaiting_user", "running", "cancel_requested", "disconnected", "reconnecting", "succeeded", "failed", "canceled", "timed_out", "unknown"])
export type RemoteTaskState = z.infer<typeof RemoteTaskStateSchema>
export const RemoteOperationStateSchema = z.enum(["created", "awaiting_user", "dispatching", "running", "cancel_requested", "succeeded", "failed", "canceled", "timed_out", "unknown"])
export type RemoteOperationState = z.infer<typeof RemoteOperationStateSchema>
export const RemoteTerminalStateSchema = z.enum(["succeeded", "failed", "canceled", "timed_out", "unknown"])
export const RemoteOperationResultSchema = RemoteTaskIdentitySchema.extend({
  operationId: id, state: RemoteTerminalStateSchema, exitCode: z.number().int().nullable(), signal: z.string().max(64).nullable(),
  stdoutPreview: z.string().max(65536), stderrPreview: z.string().max(65536), logRef: id, truncated: z.boolean(), errorCode: RemoteErrorCodeSchema.optional(),
}).strict()
export type RemoteOperationResult = z.infer<typeof RemoteOperationResultSchema>
export const RemoteOperationRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exec"), command: text.min(1), cwd: RemotePosixPathSchema, timeoutSeconds: z.number().int().min(1).max(86400) }).strict(),
  z.object({ kind: z.literal("read_file"), path: RemotePosixPathSchema, offset: safeInteger, limit: z.number().int().min(1).max(65536) }).strict(),
  z.object({ kind: z.literal("list_directory"), path: RemotePosixPathSchema, limit: z.number().int().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal("write_file"), path: RemotePosixPathSchema, content: text, expectedHash: digest.nullable() }).strict(),
  z.object({ kind: z.literal("upload"), attachmentGrantId: id, remotePath: RemotePosixPathSchema }).strict(),
  z.object({ kind: z.literal("download"), remotePath: RemotePosixPathSchema, downloadGrantId: id }).strict(),
])
export type RemoteOperationRequest = z.infer<typeof RemoteOperationRequestSchema>
export const RemoteOperationGrantSchema = RemoteTaskIdentitySchema.extend({
  grantId: id, toolCallId: id, normalizedArgsHash: digest, permissionEpoch: safeInteger, expiresAt: safeInteger,
  scope: z.enum(["once", "task"]), basis: z.enum(["user", "persistent-policy", "bypass"]),
  operationKinds: z.array(z.enum(["exec", "read_file", "list_directory", "write_file", "upload", "download"])).min(1),
  paths: z.array(RemotePosixPathSchema).max(100),
}).strict()
export type RemoteOperationGrant = z.infer<typeof RemoteOperationGrantSchema>
export const RemoteOperationSnapshotSchema = RemoteTaskIdentitySchema.extend({
  operationId: id, toolCallId: id, normalizedArgsHash: digest, state: RemoteOperationStateSchema, revision: safeInteger,
  request: RemoteOperationRequestSchema, stdoutOffset: safeInteger, stderrOffset: safeInteger, deadline: safeInteger,
  exitCode: z.number().int().nullable(), signal: z.string().max(64).nullable(), errorCode: RemoteErrorCodeSchema.optional(),
  stdoutPreview: z.string().max(65536), stderrPreview: z.string().max(65536), logRef: id, truncated: z.boolean(),
  createdAt: safeInteger, updatedAt: safeInteger,
}).strict()
export type RemoteOperationSnapshot = z.infer<typeof RemoteOperationSnapshotSchema>
export const RemoteTaskSnapshotSchema = RemoteTaskIdentitySchema.extend({
  schemaVersion: z.literal(1), target: RemoteTargetSummarySchema, permissionMode: RemotePermissionModeSchema,
  permissionEpoch: safeInteger, revision: safeInteger, state: RemoteTaskStateSchema,
  operationIds: z.array(id), createdAt: safeInteger, updatedAt: safeInteger,
  trackingReleasedAt: safeInteger.optional(),
  instruction: text, runner: z.enum(["explicit-command", "local-agent"]), contextRef: id.optional(),
  resultText: z.string().max(65536).optional(),
  messageId: id.optional(),
  assistantMessages: z.array(RemoteAssistantMessageSchema).max(128)
    .refine(messages => messages.reduce((bytes, message) => bytes + new TextEncoder().encode(message.text).byteLength, 0) <= 262144, "Assistant transcript exceeds 256 KiB").optional(),
  assistantMessagesTruncated: z.boolean().optional(),
  error: RemoteErrorSchema.optional(), awaitingReason: z.enum(["credentials", "host-key", "operation-approval", "question"]).optional(),
}).strict()
export type RemoteTaskSnapshot = z.infer<typeof RemoteTaskSnapshotSchema>
export const RemoteDraftSchema = z.object({
  schemaVersion: z.literal(1), text, environmentRefs: z.array(EnvironmentRefSchema).max(8),
  // Retain legacy execution fields for reading saved drafts; new drafts contain references only.
  target: ExecutionTargetSchema.optional(), remotePermissionMode: RemotePermissionModeSchema.optional(),
  attachmentGrantIds: z.array(id).max(100).optional(),
  contextRef: id.optional(), continueTaskId: id.optional(),
}).strict()
export type RemoteDraft = z.infer<typeof RemoteDraftSchema>

const waitFields = {
  ...RemoteTaskIdentitySchema.shape, operationId: id, stdoutOffset: safeInteger, stderrOffset: safeInteger,
  stdout: z.string().max(65536), stderr: z.string().max(65536), truncated: z.boolean(),
}
export const RemoteWaitRequestSchema = z.object({ operationId: id,
  afterOffset: z.object({ stdout: safeInteger, stderr: safeInteger }).strict(),
  waitMs: z.number().int().min(1).max(20000),
}).strict()
export type RemoteWaitRequest = z.infer<typeof RemoteWaitRequestSchema>
export const RemoteWaitResponseSchema = z.discriminatedUnion("state", [
  z.object({ ...waitFields, state: z.literal("running") }).strict(),
  z.object({ ...waitFields, state: z.literal("awaiting_user"), reason: z.string().min(1).max(1024) }).strict(),
  z.object({ ...waitFields, state: z.literal("terminal"), result: RemoteOperationResultSchema }).strict(),
  z.object({ ...waitFields, state: z.literal("unknown"), error: RemoteErrorSchema }).strict(),
])
export type RemoteWaitResponse = z.infer<typeof RemoteWaitResponseSchema>
export const RemoteTransferDetailsSchema = z.object({
  direction: z.enum(["upload", "download"]),
  source: z.string().min(1).max(4096).refine(value => !value.includes("\0")),
  destination: z.string().min(1).max(4096).refine(value => !value.includes("\0")),
  size: safeInteger, hash: digest, overwrite: z.boolean(),
}).strict()
export type RemoteTransferDetails = z.infer<typeof RemoteTransferDetailsSchema>
const eventIdentity = { sessionId: id, taskId: id, revision: safeInteger }
export const RemoteTaskEventSchema = z.discriminatedUnion("type", [
  z.object({ ...eventIdentity, type: z.literal("remote_task_snapshot"), snapshot: RemoteTaskSnapshotSchema }).strict(),
  z.object({ ...eventIdentity, type: z.literal("remote_operation_snapshot"), snapshot: RemoteOperationSnapshotSchema }).strict(),
  z.object({ ...eventIdentity, type: z.literal("remote_log"), operationId: id, seq: safeInteger, stream: z.enum(["stdout", "stderr"]), offset: safeInteger, text: z.string().max(65536), truncated: z.boolean() }).strict(),
  z.object({ ...eventIdentity, type: z.literal("remote_approval"), requestId: id, operationId: id, toolCallId: id, permissionEpoch: safeInteger, operation: RemoteOperationRequestSchema, target: RemoteTargetSummarySchema, transferDetails: RemoteTransferDetailsSchema.optional() }).strict(),
  z.object({ ...eventIdentity, type: z.literal("remote_approval_resolved"), requestId: id, decision: z.enum(["allowed", "denied", "revoked"]) }).strict(),
])
export type RemoteTaskEvent = z.infer<typeof RemoteTaskEventSchema>

const terminal = new Set<RemoteTaskState>(["succeeded", "failed", "canceled", "timed_out"])
/** Terminal tasks cannot restart through a status update. A new attempt requires a new identity. */
export function canTransitionRemoteTask(from: RemoteTaskState, to: RemoteTaskState): boolean {
  if (from === to) return true
  if (terminal.has(from)) return false
  if (from === "unknown") return ["reconnecting", "cancel_requested", "succeeded", "failed", "canceled", "timed_out"].includes(to)
  if (from === "cancel_requested") return ["canceled", "unknown", "succeeded", "failed", "timed_out"].includes(to)
  const transitions: Partial<Record<RemoteTaskState, RemoteTaskState[]>> = {
    created: ["preparing", "cancel_requested", "failed"], preparing: ["awaiting_user", "running", "cancel_requested", "failed"],
    awaiting_user: ["preparing", "running", "cancel_requested", "failed", "unknown"],
    running: ["awaiting_user", "disconnected", "cancel_requested", "succeeded", "failed", "timed_out", "unknown"],
    disconnected: ["reconnecting", "cancel_requested", "unknown"],
    reconnecting: ["running", "awaiting_user", "cancel_requested", "succeeded", "failed", "canceled", "timed_out", "unknown"],
  }
  return transitions[from]?.includes(to) ?? false
}
