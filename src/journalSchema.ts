import { z } from 'zod'
import { AttachmentListSchema } from './attachmentProtocol.js'
import { ACCOUNT_KEY_PATTERN, PROJECT_KEY_PATTERN, SESSION_ID_PATTERN, WINDOWS_RESERVED_NAMES } from './internalDeps.js'

export const JOURNAL_FORMAT = 'loom-agent-sdk-journal' as const
export const JOURNAL_VERSION = 1 as const
export const CONTEXT_BASE_INTERVAL_TURNS = 16 as const
export const DEFAULT_LIST_SESSIONS_LIMIT = 30
export const MAX_LIST_SESSIONS_LIMIT = 100
export const DEFAULT_GET_MESSAGES_LIMIT_TURNS = 20
export const MAX_GET_MESSAGES_LIMIT_TURNS = 50

const SafeSessionIdSchema = z.string()
  .regex(SESSION_ID_PATTERN, 'Invalid sessionId format')
  .refine(id => !WINDOWS_RESERVED_NAMES.test(id), 'Reserved system name is not allowed')

export const JournalTextRefSchema = z.object({
  offset: z.number().int().positive(),
  recordType: z.enum(['turn.started', 'message.completed']),
  messageId: z.string().min(1),
}).strict()
export type JournalTextRef = z.infer<typeof JournalTextRefSchema>

export const SessionCreatedRecordSchema = z.object({
  type: z.literal('session.created'),
  format: z.literal(JOURNAL_FORMAT),
  version: z.literal(JOURNAL_VERSION),
  sessionId: SafeSessionIdSchema,
  threadId: z.string().min(1),
  logId: z.string().min(1),
  projectKey: z.string().regex(PROJECT_KEY_PATTERN),
  accountKey: z.string().regex(ACCOUNT_KEY_PATTERN).optional(),
  workspaceRoot: z.string().min(1),
  seq: z.number().int().positive(),
  ts: z.number().finite().nonnegative(),
}).strict()
export type SessionCreatedRecord = z.infer<typeof SessionCreatedRecordSchema>

export const TurnStartedRecordSchema = z.object({
  type: z.literal('turn.started'),
  runId: z.string().min(1),
  messageId: z.string().min(1),
  text: z.string(),
  attachments: AttachmentListSchema.optional(),
  seq: z.number().int().positive(),
  ts: z.number().finite().nonnegative(),
}).strict()
export type TurnStartedRecord = z.infer<typeof TurnStartedRecordSchema>

export const MessageCompletedRecordSchema = z.object({
  type: z.literal('message.completed'),
  runId: z.string().min(1),
  messageId: z.string().min(1),
  role: z.literal('assistant'),
  text: z.string(),
  seq: z.number().int().positive(),
  ts: z.number().finite().nonnegative(),
}).strict()
export type MessageCompletedRecord = z.infer<typeof MessageCompletedRecordSchema>

export const ContextBaseRecordSchema = z.object({
  type: z.literal('context.base'),
  runId: z.string().min(1),
  seq: z.number().int().positive(),
  ts: z.number().finite().nonnegative(),
  maxTurns: z.number().int().positive().optional(),
  messages: z.array(z.unknown()),
}).strict()
export type ContextBaseRecord = z.infer<typeof ContextBaseRecordSchema>

export const ContextPatchRecordSchema = z.object({
  type: z.literal('context.patch'),
  runId: z.string().min(1),
  seq: z.number().int().positive(),
  ts: z.number().finite().nonnegative(),
  prevFinishedOffset: z.number().int().positive(),
  keepPrefixCount: z.number().int().nonnegative(),
  appendMessages: z.array(z.unknown()),
  maxTurns: z.number().int().positive().optional(),
}).strict()
export type ContextPatchRecord = z.infer<typeof ContextPatchRecordSchema>

export const JournalFinishedStatusSchema = z.enum([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])
export type JournalFinishedStatus = z.infer<typeof JournalFinishedStatusSchema>

const TurnFinishedBaseSchema = z.object({
  type: z.literal('turn.finished'),
  runId: z.string().min(1),
  status: JournalFinishedStatusSchema,
  contextOffset: z.number().int().positive().optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  seq: z.number().int().positive(),
  ts: z.number().finite().nonnegative(),
}).strict()

function refineTurnFinished(
  rec: z.infer<typeof TurnFinishedBaseSchema>,
  ctx: z.RefinementCtx,
): void {
  if (rec.status === 'completed' && rec.contextOffset === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['contextOffset'],
      message: 'completed turn.finished must carry contextOffset',
    })
  }
  if (rec.status !== 'completed' && rec.contextOffset !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['contextOffset'],
      message: `${rec.status} turn.finished must not carry contextOffset`,
    })
  }
}

export const TurnFinishedRecordSchema = TurnFinishedBaseSchema.superRefine(refineTurnFinished)
export type TurnFinishedRecord = z.infer<typeof TurnFinishedRecordSchema>

export const JournalRecordSchema = z.discriminatedUnion('type', [
  SessionCreatedRecordSchema,
  TurnStartedRecordSchema,
  MessageCompletedRecordSchema,
  ContextBaseRecordSchema,
  ContextPatchRecordSchema,
  TurnFinishedBaseSchema,
]).superRefine((rec, ctx) => {
  if (rec.type === 'turn.finished') {
    refineTurnFinished(rec, ctx)
  }
})
export type JournalRecord = z.infer<typeof JournalRecordSchema>

export function serializeJournalRecord(record: JournalRecord): string {
  const { type, ...rest } = record
  return `${JSON.stringify({ type, ...rest })}\n`
}

export function isContextLineFast(line: string): boolean {
  return line.startsWith('{"type":"context.base"') || line.startsWith('{"type":"context.patch"')
}
