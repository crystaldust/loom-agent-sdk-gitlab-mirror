import { z } from "zod"
import { InitialMessageSchema, IntegrationDelegationPolicySchema, ServerEventSchema, TurnImageSchema } from "../../app-server/v1/index.js"
import { LinuxRemoteDirectoryIdentitySchema, RemoteAbsolutePathSchema, WindowsRemoteDirectoryIdentitySchema, WindowsSidSchema } from "../../data/remoteDirectory.js"
export { RemoteDirectoryIdentitySchema } from "../../data/remoteDirectory.js"
export type { RemoteDirectoryIdentity } from "../../data/remoteDirectory.js"

export const RUNNER_PROTOCOL_VERSION = "v1" as const

export const KNOWN_RUNNER_CAPABILITIES = [
  "git-bundle-v1",
  "auth-update-v1",
  "event-replay-v1",
  "permission-auto-bypass-v1",
  "diff-summary-v1",
  "remote-directory-v1",
  "windows-directory-v1",
  "auth-interruption-v1",
  // Announced only after daemon confirmation. Directory mode supports idle task.configure;
  // legacy Git mode keeps its existing lifecycle (changing policy requires a new thread).
  "integration-delegation-policy-v1",
] as const
export type KnownRunnerCapability = (typeof KNOWN_RUNNER_CAPABILITIES)[number]

export const RUNNER_METHODS = {
  hello: "runner.hello",
  authUpdate: "auth.update",
  workspaceQueryCache: "workspace.queryCache",
  workspacePrepare: "workspace.prepare",
  workspaceInspectDirectory: "workspace.inspectDirectory",
  taskCreate: "task.create",
  taskConfigure: "task.configure",
  taskAttach: "task.attach",
  taskList: "task.list",
  taskGet: "task.get",
  turnSend: "turn.send",
  turnInterrupt: "turn.interrupt",
  permissionRespond: "permission.respond",
  permissionSetMode: "permission.setMode",
  taskDiffSummary: "task.diffSummary",
  taskCollect: "task.collect",
  taskStop: "task.stop",
  taskArchive: "task.archive",
  eventNotification: "runner.event",
} as const
export type RunnerMethod = (typeof RUNNER_METHODS)[keyof typeof RUNNER_METHODS]

const nonEmptyId = z.string().min(1).max(256)
const nonNegativeInt = z.number().int().nonnegative()
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/i, "Expected a 64-character hex sha256 digest")
const gitCommitSha = z.string().regex(/^[0-9a-f]{40}$/i, "Expected a 40-character git commit SHA")
const remoteAbsolutePath = RemoteAbsolutePathSchema

export const RunnerNamespaceSchema = z.enum(["legacy", "directory-v1"])
export type RunnerNamespace = z.infer<typeof RunnerNamespaceSchema>

export const RunnerWorkspaceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("remote-directory"), remoteCwd: remoteAbsolutePath }).strict(),
  z.object({
    kind: z.literal("git-transfer"), worktreePath: remoteAbsolutePath,
    repoKey: nonEmptyId.optional(), baseCommit: gitCommitSha.optional(),
  }).strict(),
])
export type RunnerWorkspace = z.infer<typeof RunnerWorkspaceSchema>

/** Only non-sensitive, task-owned settings may be persisted in task state. */
export const RunnerExecutionContextSchema = z.object({
  // Request only; never copy this policy into account auth or process environment.
  integrationSubsessionDelegation: z.boolean().optional(),
  proxyUrl: z.string(),
  userId: z.string(),
  adeId: z.string(),
  workspaceId: z.string().min(1),
  serverUrl: z.string().optional(),
  adeResourceId: nonNegativeInt.optional(),
  adeRole: z.string().optional(),
  projectId: nonNegativeInt.optional(),
  acpSubsessionEndpoint: z.string().optional(),
  subsessionCreateMode: z.enum(["http", "acp"]).optional(),
  llmTunnelEndpoint: z.string().optional(),
  model: z.string().optional(),
  requireAutoModelRouting: z.boolean().optional(),
  routingRevision: z.string().optional(),
  expertMode: z.boolean().optional(),
  maxContextTokens: nonNegativeInt.optional(),
  maxOutputTokens: nonNegativeInt.optional(),
  enableStreamWatchdog: z.boolean().optional(),
  streamIdleTimeoutMs: nonNegativeInt.optional(),
  thinkingBudgetTokens: nonNegativeInt.optional(),
  maxConcurrentSubagents: nonNegativeInt.optional(),
  isolatedConfig: z.boolean().optional(),
  capturePayload: z.string().optional(),
  payloadAllowedHosts: z.array(z.string()).optional(),
  payloadMaxBytes: nonNegativeInt.optional(),
  subactivityTickMs: nonNegativeInt.optional(),
  skipTlsHostnameCheck: z.boolean().optional(),
  remoteExtraCaCertsPath: remoteAbsolutePath.optional(),
}).strict()
export type RunnerExecutionContext = z.infer<typeof RunnerExecutionContextSchema>

export const RunnerAccountAuthEnvSchema = z.object({
  LOOM_API_CUSTOM_HEADERS: z.string().optional(),
  LOOM_API_AUTH_TOKEN: z.string().optional(),
  LOOM_OAUTH_TOKEN: z.string().optional(),
  LOOM_INTERNAL_AUTH_BINDING: z.literal("").optional(),
  LOOM_INTERNAL_AUTH_SCOPE: z.literal("").optional(),
}).strict()
export type RunnerAccountAuthEnv = z.infer<typeof RunnerAccountAuthEnvSchema>

export const WorkspaceGitStateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("executable-missing") }).strict(),
  z.object({ kind: z.literal("not-repository") }).strict(),
  z.object({ kind: z.literal("probe-failed"), reason: z.string().min(1) }).strict(),
  z.object({
    kind: z.literal("repository"), repoRoot: remoteAbsolutePath,
    headCommit: gitCommitSha.nullable(), branch: z.string().nullable(), statusText: z.string(),
  }).strict(),
])
export type WorkspaceGitState = z.infer<typeof WorkspaceGitStateSchema>

export const RunnerPermissionModeSchema = z.enum([
  "plan",
  "default",
  "acceptEdits",
  "bypassPermissions",
])
export type RunnerPermissionMode = z.infer<typeof RunnerPermissionModeSchema>

export const OfflineApprovalPolicySchema = z.enum([
  "bypassPermissions",
  "waitForApproval",
])
export type OfflineApprovalPolicy = z.infer<typeof OfflineApprovalPolicySchema>

export const WorkspaceLocationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("local"),
    })
    .strict(),
  z
    .object({
      kind: z.literal("ssh-runner"),
      bindingId: nonEmptyId,
      bindingRevision: nonEmptyId,
      displayName: z.string().min(1).max(256).optional(),
      host: z.string().min(1).max(253).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      username: z.string().min(1).max(128).optional(),
      taskId: nonEmptyId.optional(),
      lastSeq: nonNegativeInt.optional(),
      runnerNamespace: RunnerNamespaceSchema.optional(),
      workspace: RunnerWorkspaceSchema.optional(),
      remoteWorktreePath: z.string().min(1).max(4096).optional(),
      baseCommit: gitCommitSha.optional(),
      offlineApprovalPolicy: OfflineApprovalPolicySchema.optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("ade-cloud"),
      environmentId: nonEmptyId,
      displayName: z.string().min(1).max(256).optional(),
      taskId: nonEmptyId.optional(),
      lastSeq: nonNegativeInt.optional(),
    })
    .strict(),
])
export type WorkspaceLocation = z.infer<typeof WorkspaceLocationSchema>

export const RunnerTaskStateSchema = z.enum([
  "preparing",
  "idle",
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "stopped",
])
export type RunnerTaskState = z.infer<typeof RunnerTaskStateSchema>

export const WorkspaceInspectDirectoryParamsSchema = z.object({ remoteCwd: remoteAbsolutePath }).strict()
export type WorkspaceInspectDirectoryParams = z.infer<typeof WorkspaceInspectDirectoryParamsSchema>
const directoryInspectionFields = {
  readable: z.boolean(),
  writable: z.boolean(),
  git: WorkspaceGitStateSchema,
  activeTasks: z.array(z.object({ taskId: nonEmptyId, state: RunnerTaskStateSchema }).strict()),
}
export const WorkspaceInspectDirectoryResultSchema = z.union([
  LinuxRemoteDirectoryIdentitySchema.extend(directoryInspectionFields).strict(),
  WindowsRemoteDirectoryIdentitySchema.extend(directoryInspectionFields).strict(),
])
export type WorkspaceInspectDirectoryResult = z.infer<typeof WorkspaceInspectDirectoryResultSchema>

export const RunnerRequestStateSchema = z.enum(["accepted", "completed", "failed", "interrupted"])
export type RunnerRequestState = z.infer<typeof RunnerRequestStateSchema>
export const RunnerRequestRecordSchema = z.object({
  requestId: nonEmptyId,
  method: z.string().min(1),
  semanticHash: sha256Hex,
  state: RunnerRequestStateSchema,
  createdAt: nonNegativeInt,
  updatedAt: nonNegativeInt,
  result: z.unknown().optional(),
  error: z.string().optional(),
}).strict()
export type RunnerRequestRecord = z.infer<typeof RunnerRequestRecordSchema>

export const RunnerPendingPermissionSchema = z
  .object({
    requestId: nonEmptyId,
    toolName: z.string().min(1),
    toolUseId: z.string().optional(),
    input: z.record(z.string(), z.unknown()),
    decisionReason: z.string().optional(),
    blockedPath: z.string().optional(),
    createdAt: nonNegativeInt,
  })
  .strict()
export type RunnerPendingPermission = z.infer<typeof RunnerPendingPermissionSchema>

export const RunnerAuthRevocationSchema = z.object({
  reason: z.enum(["logout", "invalidated", "credentials_changed", "store_changed", "authentication_unavailable", "unknown"]),
  message: z.string().min(1),
  clientId: nonEmptyId.optional(),
  occurredAt: nonNegativeInt.optional(),
}).strict()
export type RunnerAuthRevocation = z.infer<typeof RunnerAuthRevocationSchema>

export const RunnerAuthInterruptionSchema = z.object({
  revocation: RunnerAuthRevocationSchema,
  previousState: RunnerTaskStateSchema.optional(),
  recoveredAt: nonNegativeInt.optional(),
}).strict()
export type RunnerAuthInterruption = z.infer<typeof RunnerAuthInterruptionSchema>

export const RunnerTaskSnapshotSchema = z
  .object({
    integrationDelegationPolicy: IntegrationDelegationPolicySchema.optional(),
    // Legacy Git tasks have no executionContext. Persist their requested policy separately.
    integrationSubsessionDelegation: z.boolean().optional(),
    taskId: nonEmptyId,
    threadId: nonEmptyId,
    sessionId: z.string().optional(),
    state: RunnerTaskStateSchema,
    permissionMode: RunnerPermissionModeSchema,
    offlineApprovalPolicy: OfflineApprovalPolicySchema,
    worktreePath: z.string().min(1),
    runnerNamespace: RunnerNamespaceSchema.optional(),
    workspace: RunnerWorkspaceSchema.optional(),
    executionContext: RunnerExecutionContextSchema.optional(),
    initialMessages: z.array(InitialMessageSchema).optional(),
    maxTurns: nonNegativeInt.optional(),
    repoKey: z.string().optional(),
    baseCommit: z.string().optional(),
    model: z.string().optional(),
    lastSeq: nonNegativeInt,
    pendingPermissions: z.array(RunnerPendingPermissionSchema),
    logTruncated: z.boolean().optional(),
    progressCompacted: z.boolean().optional(),
    errorMessage: z.string().optional(),
    authInterruption: RunnerAuthInterruptionSchema.optional(),
    createdAt: nonNegativeInt,
    updatedAt: nonNegativeInt,
  })
  .strict()
export type RunnerTaskSnapshot = z.infer<typeof RunnerTaskSnapshotSchema>

export const RunnerHelloParamsSchema = z
  .object({
    protocolVersion: z.string().min(1),
    accountKey: nonEmptyId,
    clientName: z.string().min(1),
    clientVersion: z.string().min(1),
  })
  .strict()
export type RunnerHelloParams = z.infer<typeof RunnerHelloParamsSchema>

export const RunnerHelloResultSchema = z
  .object({
    protocolVersion: z.string().min(1),
    runnerVersion: z.string().min(1),
    accountKey: nonEmptyId,
    pid: z.number().int().positive(),
    capabilities: z.array(z.string()),
    uid: nonNegativeInt.optional(),
    platform: z.enum(["linux", "win32"]).optional(),
    sid: WindowsSidSchema.optional(),
    isRoot: z.boolean().optional(),
    runnerNamespace: RunnerNamespaceSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.platform === "win32" && (!value.sid || value.uid !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Windows Runner identity requires sid and cannot contain uid" })
    }
    if (value.platform !== "win32" && value.sid !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sid"], message: "sid requires the win32 platform" })
    }
  })
export type RunnerHelloResult = z.infer<typeof RunnerHelloResultSchema>

export const RunnerAuthUpdateParamsSchema = z
  .object({
    requestId: nonEmptyId.optional(),
    env: z.record(z.string(), z.string()).optional(),
    clear: z.boolean().optional(),
    revocation: RunnerAuthRevocationSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.revocation && !val.clear) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["revocation"], message: "revocation is only valid when clearing authentication" })
    }
    if (!val.clear && (!val.env || Object.keys(val.env).length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["env"],
        message: "auth.update requires non-empty env when clear is not true",
      })
    }
  })
export type RunnerAuthUpdateParams = z.infer<typeof RunnerAuthUpdateParamsSchema>

export const RunnerAuthUpdateResultSchema = z
  .object({
    ok: z.boolean(),
    updatedKeys: z.array(z.string()),
  })
  .strict()
export type RunnerAuthUpdateResult = z.infer<typeof RunnerAuthUpdateResultSchema>

export const WorkspaceQueryCacheParamsSchema = z
  .object({
    repoKey: nonEmptyId,
    baseCommit: gitCommitSha,
  })
  .strict()
export type WorkspaceQueryCacheParams = z.infer<typeof WorkspaceQueryCacheParamsSchema>

export const WorkspaceQueryCacheResultSchema = z
  .object({
    repoExists: z.boolean(),
    hasBaseCommit: z.boolean(),
    knownRefs: z.array(z.string()),
  })
  .strict()
export type WorkspaceQueryCacheResult = z.infer<typeof WorkspaceQueryCacheResultSchema>

export const WorkspacePrepareParamsSchema = z
  .object({
    requestId: nonEmptyId,
    taskId: nonEmptyId,
    repoKey: nonEmptyId,
    baseCommit: gitCommitSha,
    bundlePath: z.string().min(1).optional(),
    bundleSha256: sha256Hex.optional(),
    patchPath: z.string().min(1).optional(),
    patchSha256: sha256Hex.optional(),
    untrackedTarPath: z.string().min(1).optional(),
    untrackedTarSha256: sha256Hex.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if ((val.bundlePath === undefined) !== (val.bundleSha256 === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bundleSha256"],
        message: "bundlePath and bundleSha256 must be provided together",
      })
    }
    if ((val.patchPath === undefined) !== (val.patchSha256 === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["patchSha256"],
        message: "patchPath and patchSha256 must be provided together",
      })
    }
    if ((val.untrackedTarPath === undefined) !== (val.untrackedTarSha256 === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["untrackedTarSha256"],
        message: "untrackedTarPath and untrackedTarSha256 must be provided together",
      })
    }
  })
export type WorkspacePrepareParams = z.infer<typeof WorkspacePrepareParamsSchema>

export const WorkspacePrepareResultSchema = z
  .object({
    taskId: nonEmptyId,
    worktreePath: z.string().min(1),
    branchName: z.string().min(1),
    baseCommit: gitCommitSha,
  })
  .strict()
export type WorkspacePrepareResult = z.infer<typeof WorkspacePrepareResultSchema>

export const LegacyTaskCreateParamsSchema = z
  .object({
    integrationSubsessionDelegation: z.boolean().optional(),
    requestId: nonEmptyId,
    taskId: nonEmptyId,
    sessionId: z.string().optional(),
    worktreePath: z.string().min(1),
    baseCommit: gitCommitSha.optional(),
    repoKey: nonEmptyId.optional(),
    permissionMode: RunnerPermissionModeSchema.default("bypassPermissions"),
    offlineApprovalPolicy: OfflineApprovalPolicySchema.default("bypassPermissions"),
    model: z.string().optional(),
    env: z.record(z.string(), z.string()).optional(),
    initialMessages: z.array(InitialMessageSchema).optional(),
    maxTurns: nonNegativeInt.optional(),
  })
  .strict()
export const DirectoryTaskCreateParamsSchema = z.object({
  requestId: nonEmptyId,
  taskId: nonEmptyId,
  sessionId: z.string().optional(),
  workspace: z.object({ kind: z.literal("remote-directory"), remoteCwd: remoteAbsolutePath }).strict(),
  executionContext: RunnerExecutionContextSchema,
  permissionMode: RunnerPermissionModeSchema.default("bypassPermissions"),
  offlineApprovalPolicy: OfflineApprovalPolicySchema.default("bypassPermissions"),
  model: z.string().optional(),
  initialMessages: z.array(InitialMessageSchema).optional(),
  maxTurns: nonNegativeInt.optional(),
}).strict()
export type DirectoryTaskCreateParams = z.infer<typeof DirectoryTaskCreateParamsSchema>
export type LegacyTaskCreateParams = z.infer<typeof LegacyTaskCreateParamsSchema>
export const TaskCreateParamsSchema = z.union([DirectoryTaskCreateParamsSchema, LegacyTaskCreateParamsSchema])
export type TaskCreateParams = z.infer<typeof TaskCreateParamsSchema>

export const TaskCreateResultSchema = z
  .object({
    task: RunnerTaskSnapshotSchema,
  })
  .strict()
export type TaskCreateResult = z.infer<typeof TaskCreateResultSchema>

export const TaskConfigureParamsSchema = z.object({
  requestId: nonEmptyId,
  taskId: nonEmptyId,
  executionContext: RunnerExecutionContextSchema,
  model: z.string().optional(),
  // Omission preserves the existing limit; zero explicitly clears a recovered limit.
  maxTurns: nonNegativeInt.optional(),
}).strict()
export type TaskConfigureParams = z.infer<typeof TaskConfigureParamsSchema>

export const TaskConfigureResultSchema = z.object({ task: RunnerTaskSnapshotSchema }).strict()
export type TaskConfigureResult = z.infer<typeof TaskConfigureResultSchema>

export const TaskAttachParamsSchema = z
  .object({
    taskId: nonEmptyId,
    afterSeq: nonNegativeInt.default(0),
  })
  .strict()
export type TaskAttachParams = z.infer<typeof TaskAttachParamsSchema>

export const TaskAttachResultSchema = z
  .object({
    task: RunnerTaskSnapshotSchema,
    replayedCount: nonNegativeInt,
    lastSeq: nonNegativeInt,
    throughSeq: nonNegativeInt.optional(),
    earliestRetainedSeq: nonNegativeInt.optional(),
    progressCompacted: z.boolean().optional(),
    logTruncated: z.boolean().optional(),
  })
  .strict()
export type TaskAttachResult = z.infer<typeof TaskAttachResultSchema>

export const TaskListParamsSchema = z
  .object({
    includeArchived: z.boolean().optional(),
  })
  .strict()
export type TaskListParams = z.infer<typeof TaskListParamsSchema>

export const TaskListResultSchema = z
  .object({
    tasks: z.array(RunnerTaskSnapshotSchema),
  })
  .strict()
export type TaskListResult = z.infer<typeof TaskListResultSchema>

export const TaskGetParamsSchema = z
  .object({
    taskId: nonEmptyId,
  })
  .strict()
export type TaskGetParams = z.infer<typeof TaskGetParamsSchema>

export const TaskGetResultSchema = z
  .object({
    task: RunnerTaskSnapshotSchema,
  })
  .strict()
export type TaskGetResult = z.infer<typeof TaskGetResultSchema>

export const RunnerTurnSendParamsSchema = z
  .object({
    requestId: nonEmptyId,
    taskId: nonEmptyId,
    text: z.string(),
    messageId: z.string().optional(),
    images: z.array(TurnImageSchema).optional(),
  })
  .strict()
export type RunnerTurnSendParams = z.infer<typeof RunnerTurnSendParamsSchema>

export const RunnerTurnSendResultSchema = z
  .object({
    ok: z.boolean(),
    lastSeq: nonNegativeInt,
  })
  .strict()
export type RunnerTurnSendResult = z.infer<typeof RunnerTurnSendResultSchema>

export const RunnerTurnInterruptParamsSchema = z
  .object({
    taskId: nonEmptyId,
  })
  .strict()
export type RunnerTurnInterruptParams = z.infer<typeof RunnerTurnInterruptParamsSchema>

export const RunnerTurnInterruptResultSchema = z
  .object({
    ok: z.boolean(),
  })
  .strict()
export type RunnerTurnInterruptResult = z.infer<typeof RunnerTurnInterruptResultSchema>

export const RunnerPermissionRespondParamsSchema = z
  .object({
    taskId: nonEmptyId,
    requestId: nonEmptyId,
    decision: z.string().min(1),
    updatedInput: z.record(z.string(), z.unknown()).optional(),
    updatedPermissions: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .strict()
export type RunnerPermissionRespondParams = z.infer<typeof RunnerPermissionRespondParamsSchema>

export const RunnerPermissionRespondResultSchema = z
  .object({
    ok: z.boolean(),
  })
  .strict()
export type RunnerPermissionRespondResult = z.infer<typeof RunnerPermissionRespondResultSchema>

export const RunnerPermissionSetModeParamsSchema = z
  .object({
    taskId: nonEmptyId,
    mode: RunnerPermissionModeSchema,
    offlineApprovalPolicy: OfflineApprovalPolicySchema.optional(),
  })
  .strict()
export type RunnerPermissionSetModeParams = z.infer<typeof RunnerPermissionSetModeParamsSchema>

export const RunnerPermissionSetModeResultSchema = z
  .object({
    ok: z.boolean(),
    mode: RunnerPermissionModeSchema,
    offlineApprovalPolicy: OfflineApprovalPolicySchema,
  })
  .strict()
export type RunnerPermissionSetModeResult = z.infer<typeof RunnerPermissionSetModeResultSchema>

export const TaskDiffSummaryParamsSchema = z
  .object({
    taskId: nonEmptyId,
  })
  .strict()
export type TaskDiffSummaryParams = z.infer<typeof TaskDiffSummaryParamsSchema>

export const LegacyTaskDiffSummaryResultSchema = z
  .object({
    taskId: nonEmptyId,
    baseCommit: gitCommitSha,
    headCommit: gitCommitSha,
    aheadCount: nonNegativeInt,
    dirtyFilesCount: nonNegativeInt,
    statText: z.string(),
  })
  .strict()
export const DirectoryTaskDiffSummaryResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("repository"), taskId: nonEmptyId, git: WorkspaceGitStateSchema }).strict(),
  z.object({ kind: z.literal("unavailable"), taskId: nonEmptyId, reason: z.string().min(1) }).strict(),
])
export type DirectoryTaskDiffSummaryResult = z.infer<typeof DirectoryTaskDiffSummaryResultSchema>
export const TaskDiffSummaryResultSchema = z.union([DirectoryTaskDiffSummaryResultSchema, LegacyTaskDiffSummaryResultSchema])
export type TaskDiffSummaryResult = z.infer<typeof TaskDiffSummaryResultSchema>

export const TaskCollectParamsSchema = z
  .object({
    requestId: nonEmptyId,
    taskId: nonEmptyId,
  })
  .strict()
export type TaskCollectParams = z.infer<typeof TaskCollectParamsSchema>

export const TaskCollectResultSchema = z
  .object({
    taskId: nonEmptyId,
    baseCommit: gitCommitSha,
    headCommit: gitCommitSha,
    hasNewCommits: z.boolean(),
    bundlePath: z.string().min(1).optional(),
    bundleSha256: sha256Hex.optional(),
    bundleBytes: nonNegativeInt.optional(),
    hasDirtyChanges: z.boolean(),
    patchPath: z.string().min(1).optional(),
    patchSha256: sha256Hex.optional(),
    patchBytes: nonNegativeInt.optional(),
    statText: z.string(),
  })
  .strict()
export type TaskCollectResult = z.infer<typeof TaskCollectResultSchema>

export const TaskStopParamsSchema = z
  .object({
    taskId: nonEmptyId,
  })
  .strict()
export type TaskStopParams = z.infer<typeof TaskStopParamsSchema>

export const TaskStopResultSchema = z
  .object({
    ok: z.boolean(),
    state: RunnerTaskStateSchema,
  })
  .strict()
export type TaskStopResult = z.infer<typeof TaskStopResultSchema>

export const TaskArchiveParamsSchema = z
  .object({
    taskId: nonEmptyId,
  })
  .strict()
export type TaskArchiveParams = z.infer<typeof TaskArchiveParamsSchema>

export const TaskArchiveResultSchema = z
  .object({
    ok: z.boolean(),
  })
  .strict()
export type TaskArchiveResult = z.infer<typeof TaskArchiveResultSchema>

export const RunnerEventEnvelopeSchema = z
  .object({
    taskId: nonEmptyId,
    threadId: nonEmptyId,
    seq: z.number().int().positive(),
    timestamp: nonNegativeInt,
    replayed: z.boolean().optional(),
    event: ServerEventSchema,
  })
  .strict()
export type RunnerEventEnvelope = z.infer<typeof RunnerEventEnvelopeSchema>
