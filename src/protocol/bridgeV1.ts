import { z } from 'zod'
import { WorkspaceBindingInputSchema, WorkspaceHistoryBindingSchema } from './workspaceScope.js'
import { ArtifactVerifyCandidateFileSchema, ModelConfigSchema, SessionRuntimeTimeoutsSchema } from './v1.js'
import { MAX_SKILLS_DIRS } from '../skillsStore.js'
import { AttachmentListSchema, AttachmentReadReplySchema, AttachmentReadRequestSchema } from '../attachmentProtocol.js'
import { WebToolNamesSchema, WebToolReplySchema, WebToolRequestSchema } from '../webTools.js'

export const BRIDGE_PROTOCOL_VERSION = 'v1' as const
export const BRIDGE_CAPABILITY_WEB_TOOLS = 'web-tools-v1' as const
export const MAX_BRIDGE_FRAME_BYTES = 64 * 1024 * 1024
export const MAX_LLM_REQUEST_BODY_BYTES = 32 * 1024 * 1024
export const MAX_CONCURRENT_LLM_REQUESTS = 4
export const LLM_STREAM_CHUNK_BYTES = 64 * 1024
export const DEFAULT_ARTIFACT_VERIFY_TIMEOUT_MS = 10_000
export const DEFAULT_BRIDGE_INIT_TIMEOUT_MS = 30_000
export const DEFAULT_SETUP_SCRIPT_TIMEOUT_MS = 15_000

export const BRIDGE_METHODS = {
  initialize: 'bridge/initialize',
  workspaceCheck: 'workspace/check',
  sessionCreate: 'session/create',
  sessionResume: 'session/resume',
  sessionSend: 'session/send',
  attachmentStatus: 'session/attachmentStatus',
  sessionRespond: 'session/respond',
  sessionCancel: 'session/cancel',
  sessionGetState: 'session/getState',
  sessionDispose: 'session/dispose',
  historyList: 'history/list',
  historyMessages: 'history/messages',
  historyHas: 'history/has',
  historyAttachmentIdentity: 'history/attachmentIdentity',
  historyDelete: 'history/delete',
  skillsList: 'skills/list',
} as const

export type BridgeMethod = (typeof BRIDGE_METHODS)[keyof typeof BRIDGE_METHODS]

const PosixAbsolutePathSchema = z.string().min(1).refine(
  (val) => val.startsWith('/') && !val.includes('\0') && !val.includes('\n') && !val.includes('\r'),
  'Expected a POSIX absolute path without control characters',
)

export const BridgeWorkspaceBindingInputSchema = WorkspaceBindingInputSchema
export type BridgeWorkspaceBindingInput = z.infer<typeof BridgeWorkspaceBindingInputSchema>

const HistoryBindingParamsSchema = z.object({
  userId: z.string().optional(),
  workspaceBinding: WorkspaceHistoryBindingSchema,
}).strict()
export const BridgeHistoryListParamsSchema = HistoryBindingParamsSchema.extend({
  limit: z.number().optional(),
  cursor: z.string().optional(),
})
export const BridgeHistorySessionParamsSchema = HistoryBindingParamsSchema.extend({
  sessionId: z.string().min(1),
})
export const BridgeHistoryDeleteParamsSchema = BridgeHistorySessionParamsSchema.extend({
  expectedLogId: z.string().min(1).max(256).nullable().optional(),
})
export const BridgeHistoryAttachmentIdentityResultSchema = z.strictObject({
  logId: z.string().min(1).max(256).nullable(),
  inScope: z.boolean(),
})
export const BridgeAttachmentStatusResultSchema = z.discriminatedUnion('present', [
  z.strictObject({ present: z.literal(false) }),
  z.strictObject({ present: z.literal(true), status: z.enum(['completed', 'failed', 'cancelled', 'interrupted']).optional() }),
])
export const BridgeHistoryMessagesParamsSchema = BridgeHistorySessionParamsSchema.extend({
  before: z.string().optional(),
  limitTurns: z.number().optional(),
})

export const BridgeInitializeParamsSchema = z.object({
  protocolVersion: z.literal(BRIDGE_PROTOCOL_VERSION),
  sdkVersion: z.string().min(1),
  networkMode: z.enum(['host-proxy', 'direct']),
  setupScript: PosixAbsolutePathSchema.optional(),
}).strict()
export type BridgeInitializeParams = z.infer<typeof BridgeInitializeParamsSchema>

export const BridgeInitializeResultSchema = z.object({
  protocolVersion: z.literal(BRIDGE_PROTOCOL_VERSION),
  sdkVersion: z.string().min(1),
  capabilities: z.array(z.string()),
  platform: z.string(),
  arch: z.string(),
  uid: z.number().int().optional(),
}).strict()
export type BridgeInitializeResult = z.infer<typeof BridgeInitializeResultSchema>

export const BridgeWorkspaceCheckParamsSchema = z.object({
  workspaceRoot: PosixAbsolutePathSchema,
  workingDirectory: PosixAbsolutePathSchema.optional(),
  outputDir: PosixAbsolutePathSchema.optional(),
}).strict()
export type BridgeWorkspaceCheckParams = z.infer<typeof BridgeWorkspaceCheckParamsSchema>

export const BridgeWorkspaceCheckResultSchema = z.object({
  ok: z.literal(true),
}).strict()

export const BridgeSessionCreateParamsSchema = z.object({
  workspaceRoot: PosixAbsolutePathSchema,
  workingDirectory: PosixAbsolutePathSchema.optional(),
  outputDir: PosixAbsolutePathSchema.optional(),
  model: ModelConfigSchema,
  instructions: z.string().optional(),
  domainKnowledgeDir: PosixAbsolutePathSchema.optional(),
  domainKnowledgeMode: z.enum(['hybrid', 'strict']).optional(),
  skillsDirs: z.array(PosixAbsolutePathSchema).min(1).max(MAX_SKILLS_DIRS).optional(),
  webTools: WebToolNamesSchema.optional(),
  sessionId: z.string().min(1).optional(),
  userId: z.string().optional(),
  persistence: z.enum(['disabled', 'create_or_resume', 'resume_only']).optional(),
  permissionMode: z.enum(['default', 'bypassPermissions']).optional(),
  runtimeTimeouts: SessionRuntimeTimeoutsSchema.optional(),
  workspaceBinding: BridgeWorkspaceBindingInputSchema.optional(),
}).strict()
export type BridgeSessionCreateParams = z.infer<typeof BridgeSessionCreateParamsSchema>

export const BridgeSessionResumeParamsSchema = z.object({
  workspaceRoot: PosixAbsolutePathSchema,
  workingDirectory: PosixAbsolutePathSchema.optional(),
  outputDir: PosixAbsolutePathSchema.optional(),
  model: ModelConfigSchema,
  instructions: z.string().optional(),
  domainKnowledgeDir: PosixAbsolutePathSchema.optional(),
  domainKnowledgeMode: z.enum(['hybrid', 'strict']).optional(),
  skillsDirs: z.array(PosixAbsolutePathSchema).min(1).max(MAX_SKILLS_DIRS).optional(),
  webTools: WebToolNamesSchema.optional(),
  sessionId: z.string().min(1),
  userId: z.string().optional(),
  permissionMode: z.enum(['default', 'bypassPermissions']).optional(),
  runtimeTimeouts: SessionRuntimeTimeoutsSchema.optional(),
  historyLimitTurns: z.number().int().optional(),
  workspaceBinding: BridgeWorkspaceBindingInputSchema,
}).strict()
export type BridgeSessionResumeParams = z.infer<typeof BridgeSessionResumeParamsSchema>

export const BridgeAttachmentSendParamsSchema = z.strictObject({
  runId: z.string().uuid(),
  text: z.string().min(1),
  skill: z.union([z.string(), z.strictObject({ name: z.string(), args: z.string().optional() })]).optional(),
  attachments: AttachmentListSchema,
})

export const BridgeRequestFrameSchema = z.object({
  kind: z.literal('req'),
  id: z.number().int().positive().safe(),
  method: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
}).strict()
export type BridgeRequestFrame = z.infer<typeof BridgeRequestFrameSchema>

export const BridgeResponseFrameSchema = z.object({
  kind: z.literal('res'),
  id: z.number().int().positive().safe(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    timeout: z.object({
      phase: z.string(),
      elapsedMs: z.number(),
      budgetMs: z.number(),
    }).optional(),
  }).strict().optional(),
}).strict()
export type BridgeResponseFrame = z.infer<typeof BridgeResponseFrameSchema>

const ThinkingEventBaseSchema = z.object({
  sessionId: z.string().min(1),
  sessionInstanceId: z.string().min(1),
  sequence: z.number().int().positive(),
  runId: z.string().min(1),
  timestamp: z.number().int().nonnegative(),
})

const BridgeThinkingEventSchema = z.discriminatedUnion('type', [
  ThinkingEventBaseSchema.extend({ type: z.literal('thinking.delta'), blockId: z.string().min(1), delta: z.string() }).strict(),
  ThinkingEventBaseSchema.extend({ type: z.literal('thinking.completed'), blockId: z.string().min(1), text: z.string() }).strict(),
  ThinkingEventBaseSchema.extend({ type: z.literal('thinking.discarded'), blockIds: z.array(z.string().min(1)).min(1) }).strict(),
])

export const BridgeEventFrameSchema = z.object({
  kind: z.literal('evt'),
  channel: z.enum(['agent.event', 'startup.progress']),
  payload: z.unknown(),
}).strict()
export type BridgeEventFrame = z.infer<typeof BridgeEventFrameSchema>

export const BridgeArtifactVerifyReqFrameSchema = z.object({
  kind: z.literal('artifact.verify.req'),
  reqId: z.string().min(1),
  sessionId: z.string().min(1),
  files: z.array(ArtifactVerifyCandidateFileSchema).min(1),
}).strict()
export type BridgeArtifactVerifyReqFrame = z.infer<typeof BridgeArtifactVerifyReqFrameSchema>

export const BridgeArtifactVerifyResFrameSchema = z.object({
  kind: z.literal('artifact.verify.res'),
  reqId: z.string().min(1),
  ok: z.boolean(),
  error: z.string().optional(),
}).strict()
export type BridgeArtifactVerifyResFrame = z.infer<typeof BridgeArtifactVerifyResFrameSchema>

export const BridgeAttachmentReadReqFrameSchema = z.strictObject({
  kind: z.literal('attachment.read.req'),
  sessionId: z.string().min(1),
  request: AttachmentReadRequestSchema,
})
export type BridgeAttachmentReadReqFrame = z.infer<typeof BridgeAttachmentReadReqFrameSchema>
export const BridgeAttachmentReadResFrameSchema = z.strictObject({
  kind: z.literal('attachment.read.res'),
  requestId: z.string().uuid(),
  reply: AttachmentReadReplySchema,
})
export type BridgeAttachmentReadResFrame = z.infer<typeof BridgeAttachmentReadResFrameSchema>
export const BridgeAttachmentReadCancelFrameSchema = z.strictObject({
  kind: z.literal('attachment.read.cancel'),
  requestId: z.string().uuid(),
})

export const BridgeLlmReqFrameSchema = z.object({
  kind: z.literal('llm.req'),
  reqId: z.string().min(1),
  method: z.literal('POST'),
  path: z.string().min(1),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
}).strict()
export type BridgeLlmReqFrame = z.infer<typeof BridgeLlmReqFrameSchema>

export const BridgeLlmAbortFrameSchema = z.object({
  kind: z.literal('llm.abort'),
  reqId: z.string().min(1),
}).strict()
export type BridgeLlmAbortFrame = z.infer<typeof BridgeLlmAbortFrameSchema>

export const BridgeLlmResHeadFrameSchema = z.object({
  kind: z.literal('llm.res.head'),
  reqId: z.string().min(1),
  status: z.number().int().min(100).max(599),
  headers: z.record(z.string(), z.string()),
}).strict()
export type BridgeLlmResHeadFrame = z.infer<typeof BridgeLlmResHeadFrameSchema>

export const BridgeLlmResChunkFrameSchema = z.object({
  kind: z.literal('llm.res.chunk'),
  reqId: z.string().min(1),
  encoding: z.enum(['utf8', 'base64']),
  data: z.string(),
}).strict()
export type BridgeLlmResChunkFrame = z.infer<typeof BridgeLlmResChunkFrameSchema>

export const BridgeLlmResEndFrameSchema = z.object({
  kind: z.literal('llm.res.end'),
  reqId: z.string().min(1),
}).strict()
export type BridgeLlmResEndFrame = z.infer<typeof BridgeLlmResEndFrameSchema>

export const BridgeLlmResErrFrameSchema = z.object({
  kind: z.literal('llm.res.err'),
  reqId: z.string().min(1),
  code: z.string().min(1),
  message: z.string(),
}).strict()
export type BridgeLlmResErrFrame = z.infer<typeof BridgeLlmResErrFrameSchema>

export const BridgeWebToolRequestSchema = z.object({
  kind: z.literal('webTool.req'), reqId: z.string().uuid(), sessionId: z.string().min(1),
  runId: z.string().min(1), request: WebToolRequestSchema,
}).strict()
export type BridgeWebToolRequest = z.infer<typeof BridgeWebToolRequestSchema>

const BridgeWebToolResponseSchema = z.object({
  kind: z.literal('webTool.res'), reqId: z.string().uuid(), result: WebToolReplySchema,
}).strict()

export const BridgeContainerToHostFrameSchema = z.discriminatedUnion('kind', [
  BridgeResponseFrameSchema,
  BridgeEventFrameSchema,
  BridgeArtifactVerifyReqFrameSchema,
  BridgeAttachmentReadReqFrameSchema,
  BridgeAttachmentReadCancelFrameSchema,
  BridgeWebToolRequestSchema,
  BridgeLlmReqFrameSchema,
  BridgeLlmAbortFrameSchema,
]).superRefine((frame, ctx) => {
  // 公开思考帧到达宿主前先校验载荷，避免非法块 ID 或数组污染运行快照。
  if (frame.kind !== 'evt' || frame.channel !== 'agent.event') return
  const { payload } = frame
  if (!payload || typeof payload !== 'object' || !('type' in payload)) return
  if (payload.type === 'thinking.delta' || payload.type === 'thinking.completed' || payload.type === 'thinking.discarded') {
    const parsed = BridgeThinkingEventSchema.safeParse(payload)
    if (!parsed.success) ctx.addIssue({ code: 'custom', path: ['payload'], message: 'Malformed thinking event' })
  }
})
export type BridgeContainerToHostFrame = z.infer<typeof BridgeContainerToHostFrameSchema>

export const BridgeHostToContainerFrameSchema = z.discriminatedUnion('kind', [
  BridgeRequestFrameSchema,
  BridgeArtifactVerifyResFrameSchema,
  BridgeAttachmentReadResFrameSchema,
  BridgeWebToolResponseSchema,
  BridgeLlmResHeadFrameSchema,
  BridgeLlmResChunkFrameSchema,
  BridgeLlmResEndFrameSchema,
  BridgeLlmResErrFrameSchema,
])
export type BridgeHostToContainerFrame = z.infer<typeof BridgeHostToContainerFrameSchema>
