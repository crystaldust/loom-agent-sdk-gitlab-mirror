import { z } from 'zod'
import { WEB_TOOL_NAMES, WebToolNamesSchema, WebToolReplySchema, WebToolRequestSchema, type WebToolName } from '../webTools.js'
import { WorkspaceBindingInputSchema, WorkspaceHistoryBindingSchema } from './workspaceScope.js'
import { normalizeBaseUrl } from '../env.js'
import { MAX_SKILL_ARGS_BYTES, MAX_SKILLS_DIRS, SKILL_NAME_PATTERN } from '../skillsStore.js'
import { AttachmentListSchema, AttachmentReadReplySchema, AttachmentReadRequestSchema } from '../attachmentProtocol.js'

export const APP_SERVER_PROTOCOL_VERSION = 'v1' as const

export const APP_SERVER_METHODS = {
  initialize: 'initialize',
  threadStart: 'thread/start',
  threadStop: 'thread/stop',
  turnSend: 'turn/send',
  turnInterrupt: 'turn/interrupt',
  permissionRespond: 'permission/respond',
  artifactVerifyRespond: 'artifact/verifyRespond',
  attachmentReadRespond: 'attachment/readRespond',
  webToolRespond: 'webTool/respond',
  sessionDelete: 'session/delete',
} as const

export const SDK_SERVER_CAPABILITY_JOURNAL = 'session-journal-v1' as const
export const SDK_SERVER_CAPABILITY_SKILLS = 'sdk-skills-v1' as const
export const SDK_SERVER_CAPABILITY_OBSERVABILITY = 'sdk-observability-v1' as const
export const SDK_SERVER_CAPABILITY_THINKING = 'sdk-thinking-v1' as const
export const SDK_SERVER_CAPABILITY_WEB_TOOLS = 'sdk-web-tools-v1' as const
export const SDK_SERVER_CAPABILITY_SUBMISSION_VALIDATION = 'sdk-submission-validation-v1' as const

export type AppServerMethod = (typeof APP_SERVER_METHODS)[keyof typeof APP_SERVER_METHODS]

export const DEFAULT_INITIALIZE_TIMEOUT_MS = 30_000
export const DEFAULT_CONTROL_RPC_TIMEOUT_MS = 10_000
export const DEFAULT_THREAD_START_TIMEOUT_MS = 10_000
export const DEFAULT_SESSION_RESUME_TIMEOUT_MS = 30_000
export const DEFAULT_STARTUP_SLOW_THRESHOLD_MS = 5_000
export const DEFAULT_PERMISSION_RESPOND_TIMEOUT_MS = 5_000
export const DEFAULT_SESSION_DELETE_TIMEOUT_MS = 30_000
export const DEFAULT_TURN_ADMISSION_TIMEOUT_MS = 10_000
export const DEFAULT_TERMINAL_ACK_TIMEOUT_MS = 5_000
export const DEFAULT_TURN_INTERRUPT_TIMEOUT_MS = 5_000
export const DEFAULT_CANCEL_SETTLE_TIMEOUT_MS = 15_000
export const DEFAULT_GRACEFUL_SHUTDOWN_WAIT_MS = 5_000

export const SDK_ALLOWED_TOOLS = [
  'Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'AskUserQuestion', 'submit_result',
] as const

export const SDK_SKILL_TOOL = 'Skill' as const

export const SDK_ALL_ALLOWED_TOOLS = [...SDK_ALLOWED_TOOLS, SDK_SKILL_TOOL] as const

export function getSdkAllowedTools(skillsEnabled: boolean, webTools: readonly WebToolName[] = []) {
  return [...(skillsEnabled ? SDK_ALL_ALLOWED_TOOLS : SDK_ALLOWED_TOOLS), ...webTools]
}

const AbsolutePathSchema = z.string().min(1).refine(
  value => !/^[\\/]{2}/.test(value) && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)),
  'Expected an absolute local path',
)

const TimeoutMsSchema = z.number().int().min(1).max(2_147_483_647)

export const SessionRuntimeTimeoutsSchema = z.object({
  initializeMs: TimeoutMsSchema.optional(),
  threadStartMs: TimeoutMsSchema.optional(),
  resumeMs: TimeoutMsSchema.optional(),
}).strict()

export const ModelConfigSchema = z.object({
  protocol: z.literal('anthropic-messages'),
  baseUrl: z.string().trim().refine(value => {
    try {
      normalizeBaseUrl(value)
      return true
    } catch { return false }
  }, 'Expected an http(s) API root without credentials, query, fragment, or /v1/messages'),
  model: z.string().trim().min(1),
  apiKey: z.string().trim().min(1),
  maxContextTokens: z.number().int().positive(),
  maxOutputTokens: z.number().int().positive(),
  thinking: z.boolean().optional(),
  inputCapabilities: z.strictObject({ images: z.boolean().optional(), nativePdf: z.boolean().optional() }).optional(),
  requestTimeoutMs: TimeoutMsSchema.optional(),
  timeouts: z.object({
    responseHeadersMs: TimeoutMsSchema.optional(),
    firstContentMs: TimeoutMsSchema.optional(),
    streamIdleMs: TimeoutMsSchema.optional(),
    retryBudgetMs: TimeoutMsSchema.optional(),
  }).strict().optional(),
}).strict()
export type WireModelConfig = z.infer<typeof ModelConfigSchema>

export const ClientInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  host: z.string(),
}).strict()
export type ClientInfo = z.infer<typeof ClientInfoSchema>

export const InitializeParamsSchema = z.object({
  protocolVersion: z.literal(APP_SERVER_PROTOCOL_VERSION),
  clientInfo: ClientInfoSchema,
  capabilities: z.array(z.literal('thread-api')).length(1),
}).strict()
export type InitializeParams = z.infer<typeof InitializeParamsSchema>

export const ServerInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
})
export type ServerInfo = z.infer<typeof ServerInfoSchema>

export const InitializeResultSchema = z.object({
  protocolVersion: z.string(),
  serverInfo: ServerInfoSchema,
  capabilities: z.array(z.string()),
})
export type InitializeResult = z.infer<typeof InitializeResultSchema>

export const ThreadStartParamsSchema = z.object({
  cwd: AbsolutePathSchema,
  workspaceRoot: AbsolutePathSchema.optional(),
  threadId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  modelConfig: ModelConfigSchema,
  permissionMode: z.enum(['default', 'bypassPermissions']).default('default'),
  instructions: z.string().optional(),
  domainKnowledgeDir: AbsolutePathSchema.optional(),
  domainKnowledgeMode: z.enum(['hybrid', 'strict']).optional(),
  skillsDirs: z.array(AbsolutePathSchema).min(1).max(MAX_SKILLS_DIRS).optional(),
  outputDir: AbsolutePathSchema.optional(),
  verifySubmittedFiles: z.boolean().optional(),
  validateSubmittedResult: z.boolean().optional(),
  persistenceMode: z.enum(['disabled', 'create_or_resume', 'resume_only']).default('disabled'),
  journalFile: AbsolutePathSchema.optional(),
  lockFile: AbsolutePathSchema.optional(),
  artifactsDir: AbsolutePathSchema.optional(),
  projectKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  accountKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  workspaceBinding: WorkspaceBindingInputSchema.optional(),
  disablePersistence: z.boolean().default(true),
  webTools: WebToolNamesSchema.optional(),
  allowedTools: z.array(z.enum([...SDK_ALL_ALLOWED_TOOLS, ...WEB_TOOL_NAMES])).optional(),
}).strict().superRefine((params, ctx) => {
  const expectedTools = getSdkAllowedTools(Boolean(params.skillsDirs), params.webTools)
  if (params.webTools && new Set(params.webTools).size !== params.webTools.length) {
    ctx.addIssue({ code: 'custom', path: ['webTools'], message: 'Duplicate web tool' })
  }
  const actualTools = params.allowedTools ?? [...expectedTools]
  if (
    actualTools.length !== expectedTools.length ||
    new Set(actualTools).size !== expectedTools.length ||
    !expectedTools.every((tool) => actualTools.includes(tool))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowedTools'],
      message: 'allowedTools must contain the base SDK tools and exactly the configured optional tools',
    })
  }
  if (params.domainKnowledgeMode !== undefined && params.domainKnowledgeDir === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['domainKnowledgeMode'],
      message: 'domainKnowledgeMode requires domainKnowledgeDir to be configured',
    })
  }
  if (params.model !== undefined && params.model !== params.modelConfig.model) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['model'], message: 'Must match modelConfig.model' })
  }
  if (params.disablePersistence) {
    if (params.persistenceMode !== 'disabled') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['persistenceMode'],
        message: 'persistenceMode must be "disabled" when disablePersistence is true',
      })
    }
    if (params.journalFile !== undefined || params.lockFile !== undefined || params.projectKey !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['disablePersistence'],
        message: 'journalFile, lockFile, and projectKey cannot be provided when persistence is disabled',
      })
    }
  } else {
    if (params.persistenceMode === 'disabled') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['persistenceMode'],
        message: 'persistenceMode cannot be "disabled" when disablePersistence is false',
      })
    }
    for (const requiredKey of ['sessionId', 'journalFile', 'lockFile', 'artifactsDir', 'projectKey'] as const) {
      if (params[requiredKey] === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [requiredKey],
          message: `${requiredKey} is required when persistence is enabled`,
        })
      }
    }
  }
}).transform(params => ({
  ...params,
  model: params.modelConfig.model,
  allowedTools: params.allowedTools ?? getSdkAllowedTools(Boolean(params.skillsDirs), params.webTools),
}))
export type ThreadStartParams = z.input<typeof ThreadStartParamsSchema>

export const ThreadStartResultSchema = z.object({
  threadId: z.string().min(1),
  logId: z.string().min(1).optional(),
  restored: z.boolean().optional(),
  restoredMessageCount: z.number().int().nonnegative().optional(),
  permissionMode: z.enum(['default', 'bypassPermissions']).optional(),
}).strict()
export type ThreadStartResult = z.infer<typeof ThreadStartResultSchema>

export const ThreadStopParamsSchema = z.object({
  threadId: z.string().min(1),
}).strict()
export type ThreadStopParams = z.infer<typeof ThreadStopParamsSchema>

export const TurnSendParamsSchema = z.object({
  threadId: z.string().min(1),
  text: z.string().refine(value => value.trim().length > 0, 'Expected non-empty text'),
  messageId: z.string().min(1),
  attachments: AttachmentListSchema.optional(),
  skill: z.string().regex(SKILL_NAME_PATTERN).optional(),
  skillArgs: z.string().refine(value => Buffer.byteLength(value, 'utf8') <= MAX_SKILL_ARGS_BYTES, 'skillArgs too large').optional(),
}).strict().superRefine((params, ctx) => {
  if (params.skillArgs !== undefined && params.skill === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['skillArgs'],
      message: 'skillArgs requires skill to be specified',
    })
  }
})
export type TurnSendParams = z.infer<typeof TurnSendParamsSchema>

export const TurnInterruptParamsSchema = z.object({
  threadId: z.string().min(1),
  runId: z.string().min(1).optional(),
}).strict()
export type TurnInterruptParams = z.infer<typeof TurnInterruptParamsSchema>

export const SessionDeleteParamsSchema = z.object({
  sessionId: z.string().min(1),
  accountKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  workspaceBinding: WorkspaceHistoryBindingSchema.optional(),
  expectedLogId: z.string().min(1).max(256).nullable().optional(),
}).strict()
export type SessionDeleteParams = z.infer<typeof SessionDeleteParamsSchema>

export const SessionDeleteResultSchema = z.object({
  deleted: z.boolean(),
}).strict()
export type SessionDeleteResult = z.infer<typeof SessionDeleteResultSchema>

export const PermissionRespondParamsSchema = z.object({
  threadId: z.string().min(1),
  requestId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  updatedInput: z.record(z.string(), z.unknown()).optional(),
}).strict()
export type PermissionRespondParams = z.infer<typeof PermissionRespondParamsSchema>

export const ArtifactVerifyRespondParamsSchema = z.object({
  threadId: z.string().min(1),
  requestId: z.string().min(1),
  ok: z.boolean(),
  error: z.string().optional(),
}).strict()
export type ArtifactVerifyRespondParams = z.infer<typeof ArtifactVerifyRespondParamsSchema>

export const AttachmentReadRespondParamsSchema = z.strictObject({
  threadId: z.string().min(1),
  requestId: z.string().uuid(),
  reply: AttachmentReadReplySchema,
})
export type AttachmentReadRespondParams = z.infer<typeof AttachmentReadRespondParamsSchema>
export const AttachmentReadRequestEventSchema = AttachmentReadRequestSchema.extend({
  type: z.literal('attachment_read_request'),
})
export const WebToolRespondParamsSchema = z.object({
  threadId: z.string().min(1),
  requestId: z.string().uuid(),
  result: WebToolReplySchema,
}).strict()
export type WebToolRespondParams = z.infer<typeof WebToolRespondParamsSchema>

export const OkResultSchema = z.object({
  ok: z.boolean(),
})
export type OkResult = z.infer<typeof OkResultSchema>

// ---------- ServerNotification Events ----------

export const AssistantTextEventSchema = z.object({
  type: z.literal('assistant_text'),
  text: z.string(),
  messageId: z.string(),
})

export const PartialAssistantTextEventSchema = z.object({
  type: z.literal('partial_assistant_text'),
  messageId: z.string(),
  blockIndex: z.number(),
  delta: z.string(),
  accumulated: z.string(),
})

const AssistantThinkingEventSchema = z.object({
  type: z.literal('sdk_thinking_completed'),
  blockId: z.string().min(1),
  text: z.string(),
})

const PartialAssistantThinkingEventSchema = z.object({
  type: z.literal('sdk_thinking_delta'),
  blockId: z.string().min(1),
  delta: z.string(),
})

const ThinkingDiscardedEventSchema = z.object({
  type: z.literal('sdk_thinking_discarded'),
  blockIds: z.array(z.string().min(1)).min(1),
})

export const ToolUseEventSchema = z.object({
  type: z.literal('tool_use'),
  toolUseId: z.string(),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
  parentToolUseId: z.string().optional(),
})

export const ToolExecutionOutcomeSchema = z.object({
  exitCode: z.number().int().nullable().optional(),
  signal: z.string().nullable().optional(),
  timedOut: z.boolean().optional(),
  cancelled: z.boolean().optional(),
}).strict()

export const ToolResultEventSchema = z.object({
  type: z.literal('tool_result'),
  toolUseId: z.string(),
  result: z.string(),
  isError: z.boolean(),
  execution: ToolExecutionOutcomeSchema.optional(),
})

export const ToolProgressEventSchema = z.object({
  type: z.literal('tool_progress'),
  toolUseId: z.string(),
  chunk: z.string(),
  toolName: z.string().optional(),
  elapsedTimeSeconds: z.number().optional(),
  totalBytes: z.number().optional(),
  totalLines: z.number().optional(),
  truncated: z.boolean().optional(),
})

export const ResultEventSchema = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  durationMs: z.number(),
  isError: z.boolean(),
  numTurns: z.number().optional(),
  errorMessage: z.string().optional(),
  errorCode: z.string().optional(),
})

export const ApiRetryEventSchema = z.object({
  type: z.literal('api_retry'),
  attempt: z.number().optional(),
  maxRetries: z.number().optional(),
  retryDelayMs: z.number().optional(),
  errorStatus: z.number().nullable().optional(),
  errorCategory: z.string().optional(),
})

export const TurnErrorEventSchema = z.object({
  type: z.literal('error'),
  code: z.string(),
  message: z.string(),
  fatal: z.boolean(),
})

export const PermissionRequestEventSchema = z.object({
  type: z.literal('permission_request'),
  requestId: z.string(),
  toolName: z.string(),
  toolUseId: z.string(),
  input: z.record(z.string(), z.unknown()),
  reason: z.string().optional(),
})

export const PermissionCancelEventSchema = z.object({
  type: z.literal('permission_cancel'),
  requestId: z.string(),
  reason: z.string(),
})

export const SystemInitEventSchema = z.object({
  type: z.literal('system_init'),
  sessionId: z.string(),
  model: z.string(),
  tools: z.array(z.string()),
  slashCommands: z.array(z.unknown()).optional(),
})

export const SessionStatusEventSchema = z.object({
  type: z.literal('session_status'),
  status: z.string().nullable(),
  permissionMode: z.string().optional(),
})

export const ApiUsageEventSchema = z.object({
  type: z.literal('api_usage'),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadInputTokens: z.number().optional(),
    cacheCreationInputTokens: z.number().optional(),
  }),
  model: z.string().optional(),
})

export const TokenUsageEventSchema = z.object({
  type: z.literal('token_usage'),
  data: z.record(z.string(), z.unknown()),
})

export const DomainKnowledgeStatusEventSchema = z.object({
  type: z.literal('domain_knowledge_status'),
  directory: z.string(),
  status: z.enum(['loaded', 'empty', 'error']),
  entryFiles: z.array(z.string()),
  totalMarkdownFiles: z.number(),
  truncated: z.boolean(),
  errorMessage: z.string().optional(),
})

export const DomainKnowledgeReadEventSchema = z.object({
  type: z.literal('domain_knowledge_read'),
  filePath: z.string(),
})

export const SkillWarningSchema = z.object({
  code: z.enum(['duplicate_skill', 'invalid_skill', 'unsupported_frontmatter', 'inline_shell_disabled', 'truncated']),
  message: z.string(),
  skillName: z.string().optional(),
  path: z.string().optional(),
})

export const SkillSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  sourceDir: z.string(),
  skillDir: z.string(),
  skillFile: z.string(),
  userInvocable: z.boolean(),
  disableModelInvocation: z.boolean(),
  whenToUse: z.string().optional(),
  argumentHint: z.string().optional(),
  version: z.string().optional(),
})

export const SkillsStatusEventSchema = z.object({
  type: z.literal('skills_status'),
  directories: z.array(z.string()),
  status: z.enum(['loaded', 'empty', 'error']),
  skills: z.array(SkillSummarySchema),
  totalSkills: z.number(),
  truncated: z.boolean(),
  warnings: z.array(SkillWarningSchema),
  errorMessage: z.string().optional(),
})

export const SkillInvokedEventSchema = z.object({
  type: z.literal('skill_invoked'),
  name: z.string(),
  skillDir: z.string(),
  skillFile: z.string(),
  trigger: z.enum(['model', 'explicit']),
})

export const SubmitResultCandidateEventSchema = z.object({
  type: z.literal('submit_result_candidate'),
  data: z.unknown().optional(),
  files: z.array(
    z.object({
      path: z.string(),
      name: z.string(),
      mimeType: z.string().optional(),
    }),
  ),
})

export const SubmitResultFailedEventSchema = z.object({
  type: z.literal('submit_result_failed'),
  reason: z.string(),
})

export const ArtifactVerifyCandidateFileSchema = z.object({
  path: z.string().min(1),
  realPath: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().optional(),
  size: z.number().int().nonnegative(),
})
export type ArtifactVerifyCandidateFile = z.infer<typeof ArtifactVerifyCandidateFileSchema>

export const ArtifactVerifyRequestEventSchema = z.object({
  type: z.literal('artifact_verify_request'),
  requestId: z.string().min(1),
  files: z.array(ArtifactVerifyCandidateFileSchema).min(1),
})

export const WebToolRequestEventSchema = z.strictObject({
  type: z.literal('web_tool_request'),
  requestId: z.string().uuid(),
  request: WebToolRequestSchema,
})

export const SubmissionValidateRequestEventSchema = z.strictObject({
  type: z.literal('submission_validate_request'),
  requestId: z.string().min(1),
  data: z.unknown().optional(),
  filesCount: z.number().int().nonnegative(),
})

export const TurnAcceptedEventSchema = z.object({
  type: z.literal('turn_accepted'),
  logId: z.string().min(1),
  runId: z.string().min(1),
})

export const TurnFinishedEventSchema = z.object({
  type: z.literal('turn_finished'),
  runId: z.string().min(1),
  status: z.enum(['completed', 'failed', 'cancelled', 'interrupted']),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  persistenceFailed: z.boolean().optional(),
  persistenceError: z.string().optional(),
})

export const CompactionStatusEventSchema = z.object({
  type: z.literal('compaction_status'),
  phase: z.enum(['started', 'completed', 'failed', 'skipped']),
  trigger: z.enum(['auto', 'manual']),
  preTokens: z.number().optional(),
  postTokens: z.number().optional(),
  ptlTruncatedAttempts: z.number().int().nonnegative().optional(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadInputTokens: z.number().optional(),
    cacheCreationInputTokens: z.number().optional(),
  }).optional(),
  reason: z.enum(['circuit_breaker_open', 'not_enough_messages', 'cancelled']).optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  consecutiveFailures: z.number().int().nonnegative().optional(),
  circuitBroken: z.boolean().optional(),
})

export const MessageDiscardedEventSchema = z.object({
  type: z.literal('message_discarded'),
  messageIds: z.array(z.string().min(1)).min(1),
  reason: z.enum(['stream_retry', 'content_refusal']),
})

export const ToolInputStartedEventSchema = z.object({
  type: z.literal('tool_input_started'),
  toolUseId: z.string(),
  toolName: z.string(),
})

export const ToolInputProgressEventSchema = z.object({
  type: z.literal('tool_input_progress'),
  toolUseId: z.string(),
  toolName: z.string(),
  inputBytes: z.number().int().nonnegative(),
})

export const RunRecoveryEventSchema = z.object({
  type: z.literal('run_recovery'),
  kind: z.enum(['max_output_tokens', 'empty_response']),
  attempt: z.number().int().positive(),
  maxAttempts: z.number().int().positive(),
})

export const ServerEventSchema = z.discriminatedUnion('type', [
  AssistantTextEventSchema,
  PartialAssistantTextEventSchema,
  AssistantThinkingEventSchema,
  PartialAssistantThinkingEventSchema,
  ThinkingDiscardedEventSchema,
  ToolUseEventSchema,
  ToolResultEventSchema,
  ToolProgressEventSchema,
  ResultEventSchema,
  ApiRetryEventSchema,
  TurnErrorEventSchema,
  PermissionRequestEventSchema,
  PermissionCancelEventSchema,
  SystemInitEventSchema,
  SessionStatusEventSchema,
  ApiUsageEventSchema,
  TokenUsageEventSchema,
  DomainKnowledgeStatusEventSchema,
  DomainKnowledgeReadEventSchema,
  SkillsStatusEventSchema,
  SkillInvokedEventSchema,
  SubmitResultCandidateEventSchema,
  SubmitResultFailedEventSchema,
  ArtifactVerifyRequestEventSchema,
  AttachmentReadRequestEventSchema,
  SubmissionValidateRequestEventSchema,
  WebToolRequestEventSchema,
  TurnAcceptedEventSchema,
  TurnFinishedEventSchema,
  CompactionStatusEventSchema,
  MessageDiscardedEventSchema,
  ToolInputStartedEventSchema,
  ToolInputProgressEventSchema,
  RunRecoveryEventSchema,
])

export type ServerEvent = z.infer<typeof ServerEventSchema>

export const ServerNotificationSchema = z.object({
  threadId: z.string(),
  event: ServerEventSchema,
})
export type ServerNotification = z.infer<typeof ServerNotificationSchema>

export const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number().int().positive().safe(),
  method: z.string(),
  params: z.unknown().optional(),
}).strict()

export const JsonRpcNotificationSchema = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string(),
  params: z.unknown().optional(),
})

export const JsonRpcResponseSchema = z.object({
  jsonrpc: z.literal('2.0').optional(),
  id: z.union([z.string(), z.number()]),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.union([z.string(), z.number()]),
      message: z.string(),
      data: z.unknown().optional(),
    })
    .optional(),
}).refine(value => (value.result !== undefined) !== (value.error !== undefined), {
  message: 'RPC response must contain exactly one of result or error',
})
