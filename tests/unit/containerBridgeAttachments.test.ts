import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { MAX_CONCURRENT_ATTACHMENT_READS, SDK_ATTACHMENT_CAPABILITY } from '../../src/attachmentProtocol.js'
import { ContainerBridgeServer } from '../../src/container/bridgeServer.js'
import { BRIDGE_METHODS, BridgeContainerToHostFrameSchema, type BridgeContainerToHostFrame } from '../../src/protocol/bridgeV1.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { SDK_VERSION } from '../../src/version.js'

it('sends scoped reads and cancellations and hands only validated descriptors to the session', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-bridge-attachments-')))
  const input = new PassThrough()
  const output = new PassThrough()
  const frames: BridgeContainerToHostFrame[] = []
  output.on('data', chunk => frames.push(BridgeContainerToHostFrameSchema.parse(JSON.parse(chunk.toString()))))
  const server = new ContainerBridgeServer({ input, output, homeDir: root, runtimePathOverride: process.execPath, ripgrepPathOverride: process.execPath })
  const session = {
    sessionId: 'fixture-session',
    getAttachmentLogId: () => 'fixture-log',
    getState: () => ({}),
    getAttachmentRunStatus: vi.fn(() => ({ present: true, status: 'completed' })),
    sendWithAttachmentDescriptors: vi.fn(async (_input, runId: string) => ({ runId })),
    send: vi.fn(async () => ({ runId: 'text-only' })),
    dispose: vi.fn(async () => {}),
  }
  const createSession = vi.spyOn(SessionOwner, 'create').mockResolvedValue(session as unknown as SessionOwner)
  const emit = (frame: object) => input.write(JSON.stringify(frame) + '\n')
  let nextId = 0
  const call = async (method: string, params: object) => {
    const id = ++nextId
    emit({ id, kind: 'req', method, params })
    return vi.waitFor(() => {
      const response = frames.find(frame => frame.kind === 'res' && frame.id === id)
      expect(response).toBeDefined()
      return response
    })
  }
  server.start()
  try {
    expect(await call(BRIDGE_METHODS.initialize, { sdkVersion: SDK_VERSION, protocolVersion: 'v1', networkMode: 'direct' }))
      .toMatchObject({ ok: true, result: { capabilities: expect.arrayContaining([SDK_ATTACHMENT_CAPABILITY]) } })
    expect(await call(BRIDGE_METHODS.sessionCreate, {
      workspaceRoot: root,
      model: { protocol: 'anthropic-messages', baseUrl: 'https://model.invalid', apiKey: 'fixture', model: 'fixture', maxContextTokens: 64_000, maxOutputTokens: 4096 },
    })).toMatchObject({ ok: true, result: { sessionId: session.sessionId, logId: 'fixture-log' } })

    const runId = randomUUID()
    const attachment = { id: randomUUID(), name: 'report.pdf', mediaType: 'application/pdf', size: 64 }
    expect(await call(BRIDGE_METHODS.sessionSend, { text: 'Read report', runId, attachments: [{ ...attachment, path: '/raw/report.pdf' }] }))
      .toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } })
    expect(await call(BRIDGE_METHODS.sessionSend, { text: 'Read report', runId, attachments: [attachment] }))
      .toMatchObject({ ok: true, result: { runId } })
    expect(session.sendWithAttachmentDescriptors.mock.calls).toEqual([[{ text: 'Read report' }, runId, [attachment]]])
    expect(await call(BRIDGE_METHODS.sessionSend, { text: 'Only text' })).toMatchObject({ ok: true })
    expect(session.send.mock.calls).toEqual([[{ text: 'Only text' }]])
    expect(await call(BRIDGE_METHODS.attachmentStatus, { runId })).toMatchObject({ ok: true, result: { present: true, status: 'completed' } })
    expect(session.getAttachmentRunStatus).toHaveBeenCalledWith(runId)
    const workspaceBinding = { containerWorkspaceRoot: root, hostWorkspaceSourceHash: 'a'.repeat(64) }
    expect(await call(BRIDGE_METHODS.historyAttachmentIdentity, { workspaceBinding, sessionId: session.sessionId }))
      .toMatchObject({ ok: true, result: { logId: null, inScope: true } })
    expect(await call(BRIDGE_METHODS.historyAttachmentIdentity, { workspaceBinding, sessionId: 'invalid session id' }))
      .toMatchObject({ ok: false, error: { code: 'invalid_config' } })

    const read = createSession.mock.calls[0]![1]!.readAttachment!
    const controller = new AbortController()
    const request = { requestId: randomUUID(), runId, attachmentId: attachment.id, selection: { pages: '1' } }
    const cancelled = read(request, controller.signal)
    expect(frames).toContainEqual({ kind: 'attachment.read.req', sessionId: session.sessionId, request })
    controller.abort()
    expect(frames).toContainEqual({ kind: 'attachment.read.cancel', requestId: request.requestId })
    await expect(cancelled).resolves.toEqual({ ok: false, error: 'Attachment read was cancelled' })

    const active = { ...request, requestId: randomUUID() }
    const result = read(active, new AbortController().signal)
    emit({ kind: 'attachment.read.res', requestId: request.requestId, reply: { ok: false, error: 'old reply' } })
    const reply = { ok: true, content: [{ type: 'text', text: 'Report contents' }] }
    emit({ kind: 'attachment.read.res', requestId: active.requestId, reply })
    await expect(result).resolves.toEqual(reply)

    const pending = Array.from({ length: MAX_CONCURRENT_ATTACHMENT_READS }, () =>
      read({ ...request, requestId: randomUUID() }, new AbortController().signal))
    await expect(read({ ...request, requestId: randomUUID() }, new AbortController().signal)).resolves.toEqual({
      ok: false, error: 'Too many concurrent attachment reads. Try again.',
    })
    await server.shutdown()
    await expect(Promise.all(pending)).resolves.toEqual(pending.map(() => ({ ok: false, error: 'Bridge shutting down' })))
  } finally {
    createSession.mockRestore()
    await server.shutdown()
    input.destroy()
    output.destroy()
    rmSync(root, { recursive: true, force: true })
  }
})
