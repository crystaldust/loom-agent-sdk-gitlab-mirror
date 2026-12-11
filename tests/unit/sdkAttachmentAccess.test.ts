import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { requestSdkAttachment, resolveSdkAttachment, restoreSdkAttachmentMedia, serializeSdkAttachmentMedia, withSdkAttachmentAccess } from '../../runtime/icode/src/cli/sdkAttachmentAccess.js'
import { NATIVE_PDF_HOST_REFERENCE, type AttachmentReadRequest } from '../../src/attachmentProtocol.js'

it('restores a shared media source once when the checkpoint preserves object identity', async () => {
  const threadId = randomUUID()
  const runId = randomUUID()
  const attachmentId = randomUUID()
  const data = Buffer.from('fixture scan image').toString('base64')
  const publish = vi.fn((request: AttachmentReadRequest) => {
    resolveSdkAttachment(threadId, request.requestId, {
      ok: true,
      content: [{ type: 'image', mediaType: 'image/jpeg', data }],
    })
  })
  const signal = new AbortController().signal
  const selection = { pages: '2', pdf_mode: 'image' } as const
  const checkpoint = await withSdkAttachmentAccess({ threadId, runId, publish }, async () => {
    await requestSdkAttachment(attachmentId, selection, signal)
    const source = { type: 'base64', data }
    return serializeSdkAttachmentMedia([{ source }, { source }])
  })
  expect(checkpoint[0]?.source).toBe(checkpoint[1]?.source)
  expect(checkpoint[0]?.source.data).not.toBe(data)

  publish.mockClear()
  await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, () => restoreSdkAttachmentMedia(checkpoint, signal, { images: true }))
  expect(publish).toHaveBeenCalledTimes(1)
  expect(checkpoint.map(block => block.source.data)).toEqual([data, data])
})

it('keeps historical media references when a text-only model uses valid text placeholders', async () => {
  const threadId = randomUUID()
  const attachmentId = randomUUID()
  const signal = new AbortController().signal
  const data = Buffer.from('fixture screenshot').toString('base64')
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }
  const publish = vi.fn((request: AttachmentReadRequest) => {
    resolveSdkAttachment(threadId, request.requestId, {
      ok: true,
      content: [{ type: 'image', mediaType: 'image/jpeg', data }],
    })
  })
  const checkpoint = await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, async () => {
    await requestSdkAttachment(attachmentId, {}, signal)
    return serializeSdkAttachmentMedia([image, { type: 'tool_result', tool_use_id: 'read-attachment', content: [image] }])
  })
  publish.mockClear()
  const working = structuredClone(checkpoint)
  const saved = await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, async () => {
    await restoreSdkAttachmentMedia(working, signal, {})
    expect(publish).not.toHaveBeenCalled()
    const placeholder = { type: 'text', text: expect.stringContaining('Historical image attachment') }
    expect(working).toEqual([placeholder, { type: 'tool_result', tool_use_id: 'read-attachment', content: [placeholder] }])
    expect(JSON.stringify(working)).not.toContain('loom-sdk-attachment:')
    return serializeSdkAttachmentMedia(working)
  })
  expect(saved).toEqual(checkpoint)
  await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, () => restoreSdkAttachmentMedia(saved, signal, { images: true }))
  expect(saved).toEqual([image, { type: 'tool_result', tool_use_id: 'read-attachment', content: [image] }])
})

it.each([false, true])('bounds historical PDFs and propagates cancellation (Docker references: %s)', async (throughBridge) => {
  const threadId = randomUUID()
  const firstId = randomUUID()
  const secondId = randomUUID()
  const selection = { pdf_mode: 'native' } as const
  const bytes = 13 * 1024 * 1024
  const mediaById = new Map([
    [firstId, throughBridge ? NATIVE_PDF_HOST_REFERENCE + firstId : 'A'.repeat(bytes)],
    [secondId, throughBridge ? NATIVE_PDF_HOST_REFERENCE + secondId : 'B'.repeat(bytes)],
  ])
  const controller = new AbortController()
  let unavailable = false
  let encodedBytes = bytes
  const publish = (request: AttachmentReadRequest) => {
    resolveSdkAttachment(threadId, request.requestId, unavailable
      ? { ok: false, error: 'Snapshot unavailable' }
      : { ok: true, content: [{ type: 'document', data: mediaById.get(request.attachmentId)!,
        ...(throughBridge ? { encodedBytes } : {}) }] })
  }
  const checkpoint = await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, async () => {
    for (const id of mediaById.keys()) await requestSdkAttachment(id, selection, controller.signal)
    return serializeSdkAttachmentMedia([...mediaById.values()].map(data => ({
      type: 'document', source: { type: 'base64', media_type: 'application/pdf', data },
    })))
  })
  const working = structuredClone(checkpoint)
  await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, async () => {
    await restoreSdkAttachmentMedia(working, controller.signal, { nativePdf: true })
    expect(working.map(block => block.type)).toEqual(['text', 'document'])
    expect(serializeSdkAttachmentMedia(working)).toEqual(checkpoint)
  })
  if (throughBridge) {
    encodedBytes = 1024 * 1024
    const fitsBudget = structuredClone(checkpoint)
    await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, () =>
      restoreSdkAttachmentMedia(fitsBudget, controller.signal, { nativePdf: true }))
    expect(fitsBudget.map(block => block.type)).toEqual(['document', 'document'])
  }
  unavailable = true
  const withoutMedia = structuredClone(checkpoint)
  await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, () => restoreSdkAttachmentMedia(withoutMedia, controller.signal, { nativePdf: true }))
  expect(withoutMedia.map(block => block.type)).toEqual(['text', 'text'])
  const cancelDuringFetch = () => controller.abort()
  await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish: cancelDuringFetch }, () =>
    expect(restoreSdkAttachmentMedia(structuredClone(checkpoint), controller.signal, { nativePdf: true })).rejects.toMatchObject({ name: 'AbortError' }))
})
