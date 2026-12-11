import { z } from 'zod'

export const SDK_ATTACHMENT_CAPABILITY = 'sdk-attachments-v1'
export const MAX_RUN_ATTACHMENTS = 12
export const MAX_CONCURRENT_ATTACHMENT_READS = 4
export const MAX_ATTACHMENT_RESPONSE_BYTES = 24 * 1024 * 1024
export const MAX_NATIVE_PDF_ATTACHMENT_BYTES = Math.floor((MAX_ATTACHMENT_RESPONSE_BYTES - 1024) / 4) * 3
export const NATIVE_PDF_HOST_REFERENCE = 'loom-sdk-native-pdf:'

export const AttachmentIdSchema = z.string().uuid()
export const AttachmentDescriptorSchema = z.strictObject({
  id: AttachmentIdSchema,
  name: z.string().min(1).max(255).refine(name => !/[\u0000-\u001f\u007f]/.test(name)),
  mediaType: z.enum([
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]),
  size: z.number().int().positive().max(100 * 1024 * 1024),
})
export const AttachmentListSchema = z.array(AttachmentDescriptorSchema).min(1).max(MAX_RUN_ATTACHMENTS)
  .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate attachment ID')

export const AttachmentSelectionSchema = z.strictObject({
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
  pages: z.string().max(64).optional(),
  pdf_mode: z.enum(['text', 'image', 'native']).optional(),
  docx_image: z.number().int().positive().optional(),
})
export type AttachmentSelection = z.infer<typeof AttachmentSelectionSchema>

const BoundedData = z.string().min(1).max(MAX_ATTACHMENT_RESPONSE_BYTES)
export const AttachmentContentSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text'), text: z.string().max(600_000) }),
  z.strictObject({
    type: z.literal('image'),
    mediaType: z.enum(['image/jpeg', 'image/png', 'image/gif', 'image/webp']),
    data: BoundedData,
  }),
  z.strictObject({ type: z.literal('document'), data: BoundedData,
    encodedBytes: z.number().int().positive().max(MAX_ATTACHMENT_RESPONSE_BYTES).optional() }),
])
export type AttachmentContent = z.infer<typeof AttachmentContentSchema>

export const AttachmentReadRequestSchema = z.strictObject({
  requestId: z.string().uuid(),
  runId: z.string().uuid(),
  attachmentId: AttachmentIdSchema,
  selection: AttachmentSelectionSchema,
})
export type AttachmentReadRequest = z.infer<typeof AttachmentReadRequestSchema>
export const AttachmentReadReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), content: z.array(AttachmentContentSchema).min(1).max(20) }),
  z.strictObject({ ok: z.literal(false), error: z.string().min(1).max(2048) }),
]).refine(result => Buffer.byteLength(JSON.stringify(result)) <= MAX_ATTACHMENT_RESPONSE_BYTES)
export type AttachmentReadReply = z.infer<typeof AttachmentReadReplySchema>
