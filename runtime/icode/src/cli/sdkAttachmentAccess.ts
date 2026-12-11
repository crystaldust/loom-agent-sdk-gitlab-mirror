import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import {
  AttachmentIdSchema, AttachmentSelectionSchema, MAX_ATTACHMENT_RESPONSE_BYTES, NATIVE_PDF_HOST_REFERENCE,
} from '../../../../src/attachmentProtocol.js'
import type {
  AttachmentContent, AttachmentReadReply, AttachmentReadRequest, AttachmentSelection,
} from '../../../../src/attachmentProtocol.js'

type Access = {
  threadId: string
  runId: string
  publish: (request: AttachmentReadRequest) => void
}

type MediaReference = { attachmentId: string; selection: AttachmentSelection; index: number }
type RecordValue = Record<string, unknown>
type Base64Source = RecordValue & { data: string }
type InputCapabilities = { images?: boolean; nativePdf?: boolean }
const referencePrefix = 'loom-sdk-attachment:'
const attachmentReadTimeoutMs = 30_000
const active = new AsyncLocalStorage<Access & {
  media: Map<string, MediaReference>
  placeholders: Map<RecordValue, RecordValue>
}>()
const pending = new Map<string, { threadId: string; resolve: (reply: AttachmentReadReply) => void }>()

export function withSdkAttachmentAccess<T>(access: Access, run: () => T): T {
  return active.run({ ...access, media: new Map(), placeholders: new Map() }, run)
}

export async function requestSdkAttachment(attachmentId: string, selection: AttachmentSelection, signal: AbortSignal): Promise<AttachmentContent[]> {
  const content = await readSdkAttachment(attachmentId, selection, signal)
  const media = active.getStore()?.media
  content.forEach((item, index) => {
    if (item.type !== 'text') media?.set(item.data, { attachmentId, selection, index })
  })
  return content
}

async function readSdkAttachment(attachmentId: string, selection: AttachmentSelection, signal: AbortSignal): Promise<AttachmentContent[]> {
  const access = active.getStore()
  if (!access) throw new Error('Attachment is unavailable outside an SDK run')
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(attachmentReadTimeoutMs)])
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
    return reply.content
  } finally {
    pending.delete(requestId)
    if (abort) bounded.removeEventListener('abort', abort)
  }
}

// Preserve internal references at checkpoint boundaries. Only data returned
// by the host for this turn can become a managed media reference.
export function serializeSdkAttachmentMedia<T>(value: T): T {
  const access = active.getStore()
  if (!access || (!access.media.size && !access.placeholders.size)) return value

  const copy = structuredClone(value)
  const seen = new WeakSet<RecordValue>()
  const restoreReferences = (original: unknown, cloned: unknown) => {
    if (!isRecord(original) || !isRecord(cloned) || seen.has(original)) return
    seen.add(original)
    const mediaBlock = access.placeholders.get(original)
    if (mediaBlock) {
      // Only the original placeholder object can carry a deferred media block.
      // The provider receives an ordinary text block with no internal fields.
      delete cloned.text
      Object.assign(cloned, mediaBlock)
      return
    }
    if (isBase64Source(original)) {
      const reference = access.media.get(original.data)
      if (reference) cloned.data = referencePrefix + JSON.stringify(reference)
      return
    }
    for (const [key, child] of Object.entries(original)) restoreReferences(child, cloned[key])
  }
  restoreReferences(value, copy)
  return copy
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null
}

function isBase64Source(value: RecordValue): value is Base64Source {
  return value.type === 'base64' && typeof value.data === 'string'
}

export async function restoreSdkAttachmentMedia(
  value: unknown, signal: AbortSignal, capabilities: InputCapabilities = {},
): Promise<void> {
  signal.throwIfAborted()
  const access = active.getStore()
  const references = new Map<Base64Source, RecordValue[]>()
  const collectReferences = (record: unknown, mediaBlock?: RecordValue) => {
    if (!isRecord(record)) return
    if (isBase64Source(record)) {
      if (record.data.startsWith(referencePrefix)) {
        const blocks = references.get(record)
        if (blocks) blocks.push(mediaBlock ?? record)
        else references.set(record, [mediaBlock ?? record])
      }
      return
    }
    for (const [key, child] of Object.entries(record)) {
      const isMediaSource = key === 'source' && (record.type === 'image' || record.type === 'document')
      collectReferences(child, isMediaSource ? record : undefined)
    }
  }
  collectReferences(value)
  if (references.size === 0) return

  // One deadline and one budget cover all historical reads in this turn.
  const replay = AbortSignal.any([signal, AbortSignal.timeout(attachmentReadTimeoutMs)])
  const replies = new Map<string, AttachmentContent[] | undefined>()
  let cachedBytes = 0
  let restoredBytes = 0
  // Prefer the latest attachments when the full history exceeds the budget.
  for (const [source, blocks] of [...references].reverse()) {
    signal.throwIfAborted()
    const kind = source.media_type === 'application/pdf' ? 'document' : 'image'
    const enabled = kind === 'document' ? capabilities.nativePdf === true : capabilities.images === true
    if (enabled && !replay.aborted && restoredBytes < MAX_ATTACHMENT_RESPONSE_BYTES) {
      try {
        const ref = JSON.parse(source.data.slice(referencePrefix.length)) as MediaReference
        const attachmentId = AttachmentIdSchema.parse(ref.attachmentId)
        const selection = AttachmentSelectionSchema.parse(ref.selection)
        const key = JSON.stringify([attachmentId, selection])
        let content = replies.get(key)
        if (!replies.has(key)) {
          // Cache failures so every block of a missing document does not retry.
          replies.set(key, undefined)
          content = await readSdkAttachment(attachmentId, selection, replay)
          const size = content.reduce((sum, item) => sum + (item.type === 'text' ? 0 : Buffer.byteLength(item.data)), 0)
          if (cachedBytes + size <= MAX_ATTACHMENT_RESPONSE_BYTES) {
            cachedBytes += size
            replies.set(key, content)
          } else {
            replies.delete(key)
          }
        }
        const media = content?.[ref.index]
        if (media?.type === kind && (media.type !== 'image' || !source.media_type || media.mediaType === source.media_type)) {
          // The Docker host expands this reference outside of the Runtime. Charge
          // the encoded size reported by the host, with a conservative fallback.
          const encodedSize = media.type === 'document' && media.data.startsWith(NATIVE_PDF_HOST_REFERENCE)
            ? media.encodedBytes ?? MAX_ATTACHMENT_RESPONSE_BYTES : Buffer.byteLength(media.data)
          const bytes = encodedSize * blocks.length
          if (restoredBytes + bytes <= MAX_ATTACHMENT_RESPONSE_BYTES) {
            restoredBytes += bytes
            access?.media.set(media.data, { attachmentId, selection, index: ref.index })
            source.data = media.data
            continue
          }
        }
      } catch {
        // Missing history is optional for this turn. User cancellation is not.
        signal.throwIfAborted()
      }
    }
    for (const block of new Set(blocks)) {
      access?.placeholders.set(block, { ...block })
      for (const key of Object.keys(block)) delete block[key]
      block.type = 'text'
      block.text = `[Historical ${kind} attachment was not included in this turn.]`
    }
  }
  signal.throwIfAborted()
}

export function resolveSdkAttachment(threadId: string, requestId: string, reply: AttachmentReadReply): boolean {
  const request = pending.get(requestId)
  if (request?.threadId !== threadId) return false
  pending.delete(requestId)
  request.resolve(reply)
  return true
}
