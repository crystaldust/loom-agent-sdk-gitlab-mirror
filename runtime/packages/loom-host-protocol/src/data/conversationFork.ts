import { z } from "zod"

/** A completed native turn. Paths remain owned by the host and kernel. */
export const ConversationForkCheckpointSchema = z.object({
  version: z.literal(1),
  engineSessionId: z.string().uuid(),
  turnId: z.string().min(1).max(200),
  leafMessageUuid: z.string().uuid(),
  anchorMessageId: z.string().min(1).max(500),
  transcriptBytes: z.number().int().positive().max(256 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict()
export type ConversationForkCheckpoint = z.infer<typeof ConversationForkCheckpointSchema>

export const ConversationForkRequestSchema = z.object({
  checkpoint: ConversationForkCheckpointSchema,
  operationId: z.string().uuid(),
}).strict()
export const ConversationResourceAliasSchema = z.object({ originalPath: z.string().min(1).max(4096), currentPath: z.string().min(1).max(4096) }).strict()
export type ConversationResourceAlias = z.infer<typeof ConversationResourceAliasSchema>
export const ConversationForkResultSchema = z.object({
  engineSessionId: z.string().uuid(),
  checkpoint: ConversationForkCheckpointSchema,
  ancestorCheckpoints: z.array(ConversationForkCheckpointSchema).max(2000).optional(),
  resourceAliases: z.array(ConversationResourceAliasSchema).max(4000).optional(),
}).strict()
export type ConversationForkResult = z.infer<typeof ConversationForkResultSchema>
export const ConversationForkFailureSchema = z.object({ code: z.enum(["UNSUPPORTED", "STALE", "INVALID", "IO"]), message: z.string() })
export type ConversationForkFailure = z.infer<typeof ConversationForkFailureSchema>
export const ConversationForkReplySchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: ConversationForkResultSchema }),
  z.object({ ok: z.literal(false), error: ConversationForkFailureSchema }),
])

export const SessionForkOriginSchema = z.object({
  sourceSessionId: z.string().min(1),
  sourceTitle: z.string(),
  sourceAnchorMessageId: z.string().min(1),
  forkedAt: z.string().min(1),
})
export type SessionForkOrigin = z.infer<typeof SessionForkOriginSchema>

export const SessionForkChildSummarySchema = z.object({
  childSessionId: z.string().min(1),
  title: z.string(),
  anchorMessageId: z.string().min(1),
  createdAt: z.string().min(1),
  forkNumber: z.number().int().positive(),
})
export type SessionForkChildSummary = z.infer<typeof SessionForkChildSummarySchema>
