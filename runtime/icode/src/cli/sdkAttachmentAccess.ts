import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { AttachmentIdSchema, AttachmentSelectionSchema, MAX_ATTACHMENT_RESPONSE_BYTES } from '../../../../src/attachmentProtocol.js'
import type {
  AttachmentContent, AttachmentReadReply, AttachmentReadRequest, AttachmentSelection,
} from '../../../../src/attachmentProtocol.js'

type Access = {
  threadId: string
  runId: string
  publish: (request: AttachmentReadRequest) => void
}

type MediaReference = { attachmentId: string; selection: AttachmentSelection; index: number }
const referencePrefix = 'loom-sdk-attachment:'
const active = new AsyncLocalStorage<Access & { media: Map<string, MediaReference> }>()
const pending = new Map<string, { threadId: string; resolve: (reply: AttachmentReadReply) => void }>()

export function withSdkAttachmentAccess<T>(access: Access, run: () => T): T {
  return active.run({ ...access, media: new Map() }, run)
}

export async function requestSdkAttachment(attachmentId: string, selection: AttachmentSelection, signal: AbortSignal): Promise<AttachmentContent[]> {
  const access = active.getStore()
  if (!access) throw new Error('Attachment is unavailable outside an SDK run')
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  bounded.throwIfAborted()
  const requestId = randomUUID()
  let abort: (() => void) | undefined
  try {
    const reply = await new Promise<AttachmentReadReply>((resolve, reject) => {
      abort = () => reject(bounded.reason)
      pending.set(requestId, { threadId: access.threadId, resolve })
      bounded.addEventListener('abort', abort, { once: true })
      access.publish({ requestId, runId: access.runId, attachmentId, selection })
    })
    bounded.throwIfAborted()
    if (!reply.ok) throw new Error(reply.error)
    reply.content.forEach((item, index) => {
      if (item.type !== 'text') access.media.set(item.data, { attachmentId, selection, index })
    })
    return reply.content
  } finally {
    pending.delete(requestId)
    if (abort) bounded.removeEventListener('abort', abort)
  }
}

// Preserve internal references at checkpoint boundaries. Only data returned
// by the host for this turn can become a managed media reference.
export function serializeSdkAttachmentMedia<T>(value: T): T {
  const media = active.getStore()?.media
  if (!media?.size) return value
  return transform(value, source => {
    const reference = media.get(source.data)
    if (reference) source.data = referencePrefix + JSON.stringify(reference)
  })
}

function transform<T>(value: T, visit: (source: { data: string }) => void): T {
  const copy = structuredClone(value)
  walk(copy, visit)
  return copy
}

function walk(value: unknown, visit: (source: { data: string }) => void): void {
  if (!value || typeof value !== 'object') return
  const record = value as Record<string, unknown>
  if (record.type === 'base64' && typeof record.data === 'string') {
    visit(record as { data: string })
    return
  }
  for (const child of Object.values(record)) walk(child, visit)
}

export async function restoreSdkAttachmentMedia(value: unknown, signal: AbortSignal): Promise<void> {
  const references = new Set<{ data: string }>()
  walk(value, source => {
    if (source.data.startsWith(referencePrefix)) references.add(source)
  })
  const replies = new Map<string, AttachmentContent[]>()
  let bytes = 0
  for (const source of references) {
    const ref = JSON.parse(source.data.slice(referencePrefix.length)) as MediaReference
    const attachmentId = AttachmentIdSchema.parse(ref.attachmentId)
    const selection = AttachmentSelectionSchema.parse(ref.selection)
    const key = JSON.stringify([attachmentId, selection])
    let content = replies.get(key)
    if (!content) {
      content = await requestSdkAttachment(attachmentId, selection, signal)
      replies.set(key, content)
    }
    const media = content[ref.index]
    if (!media || media.type === 'text') throw new Error('Cannot restore attachment media')
    bytes += Buffer.byteLength(media.data)
    if (bytes > MAX_ATTACHMENT_RESPONSE_BYTES) throw new Error('Restored attachments exceed the request budget')
    source.data = media.data
  }
}

export function resolveSdkAttachment(threadId: string, requestId: string, reply: AttachmentReadReply): boolean {
  const request = pending.get(requestId)
  if (request?.threadId !== threadId) return false
  pending.delete(requestId)
  request.resolve(reply)
  return true
}
