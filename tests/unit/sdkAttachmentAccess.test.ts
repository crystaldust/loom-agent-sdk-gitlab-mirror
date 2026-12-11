import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { requestSdkAttachment, resolveSdkAttachment, restoreSdkAttachmentMedia, serializeSdkAttachmentMedia, withSdkAttachmentAccess } from '../../runtime/icode/src/cli/sdkAttachmentAccess.js'
import type { AttachmentReadRequest } from '../../src/attachmentProtocol.js'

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
  await withSdkAttachmentAccess({ threadId, runId: randomUUID(), publish }, () => restoreSdkAttachmentMedia(checkpoint, signal))
  expect(publish).toHaveBeenCalledTimes(1)
  expect(checkpoint.map(block => block.source.data)).toEqual([data, data])
})
