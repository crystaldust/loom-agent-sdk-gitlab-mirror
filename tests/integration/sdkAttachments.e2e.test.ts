import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AttachmentListSchema } from '../../src/attachmentProtocol.js'
import { createAgentSession, deletePersistedSession, getSessionMessages, resumeAgentSession, type AgentSession } from '../../src/index.js'
import { computeProjectKey, deriveSdkStoragePaths, getSessionJournalPath } from '../../src/internalDeps.js'
import { SessionOwner } from '../../src/sessionOwner.js'

type ModelBlock = {
  type: string
  text?: string
  content?: unknown
  tool_use_id?: string
  is_error?: boolean
  source?: { type: string; media_type: string; data: string }
}

function reply(res: ServerResponse, requestNumber: number, tool?: { id: string; attachmentId: string }) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type: string, data = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', { message: {
    id: `msg_sdk_attachment_${requestNumber}`, type: 'message', role: 'assistant', model: 'fixture',
    content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
  } })
  if (tool) {
    event('content_block_start', { index: 0, content_block: { type: 'tool_use', id: tool.id, name: 'Read', input: {} } })
    event('content_block_delta', { index: 0, delta: {
      type: 'input_json_delta', partial_json: JSON.stringify({ attachment_id: tool.attachmentId }),
    } })
  } else {
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Read the attached document.' } })
  }
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
  event('message_stop')
  res.end()
}

it('reads mixed SDK snapshots across restart and rejects their IDs after session replacement', async () => {
  const homeDir = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-attachments-e2e-')))
  const workspaceRoot = join(homeDir, 'workspace')
  mkdirSync(workspaceRoot)
  const selectedFile = join(homeDir, 'private-document-source.docx')
  copyFileSync(join(process.cwd(), 'examples/electron/tests/fixtures/到货 验收.docx'), selectedFile)
  const jpeg = readFileSync(join(process.cwd(), 'tests/fixtures/embedded-image.jpg'))
  const jpegBase64 = jpeg.toString('base64')
  const docxMarker = '青松仓库'
  const sessionId = 'mixed-sdk-attachments'
  const history = () => getSessionMessages({ sessionId })
  let session: AgentSession | undefined
  let modelError: unknown
  let requestCount = 0
  let attachmentId: string | undefined
  let descriptors: ReturnType<typeof AttachmentListSchema.parse> | undefined

  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const serialized = Buffer.concat(chunks).toString('utf8')
      expect(serialized).not.toContain(selectedFile)
      const { messages } = JSON.parse(serialized) as { messages: { role: string; content: string | ModelBlock[] }[] }
      const blocks = messages.flatMap(message => Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }])
      const count = ++requestCount
      const originalImage = expect.objectContaining({
        type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpegBase64 },
      })
      if (count <= 4) expect(blocks).toContainEqual(originalImage)
      else expect(blocks).not.toContainEqual(originalImage)
      if (count === 1) {
        expect(serialized).not.toContain(docxMarker)
        const metadata = blocks.find(block => block.text?.includes('SDK attachments: '))
          ?.text?.match(/SDK attachments: ([^\r\n]+)/)?.[1]
        descriptors = AttachmentListSchema.parse(JSON.parse(metadata ?? 'null'))
        expect(descriptors.map(value => [value.name, value.mediaType])).toEqual([
          ['photo.jpg', 'image/jpeg'],
          ['验收.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ])
        attachmentId = descriptors[1]!.id
        const pending = await history()
        expect(pending.turns[0]?.messages[0]?.attachments).toEqual(descriptors.map(value => ({ ...value, available: false })))
        rmSync(selectedFile)
        reply(res, count, { id: 'tool_read_initial', attachmentId })
        return
      }
      if (count === 3) {
        expect(serialized).toContain('Read the same document again.')
        expect(attachmentId).toBeDefined()
        reply(res, count, { id: 'tool_read_resumed', attachmentId: attachmentId! })
        return
      }
      if (count === 5) {
        expect(serialized).toContain('Try reading the attachment from the deleted session.')
        expect(attachmentId).toBeDefined()
        reply(res, count, { id: 'tool_read_replacement', attachmentId: attachmentId! })
        return
      }
      const resultIds = new Map([[2, 'tool_read_initial'], [4, 'tool_read_resumed'], [6, 'tool_read_replacement']])
      const result = blocks.find(block => block.tool_use_id === resultIds.get(count) && block.type === 'tool_result')
      expect(result).toMatchObject({ type: 'tool_result' })
      if (count === 6) {
        expect(result?.is_error).toBe(true)
        expect(JSON.stringify(result)).not.toContain(docxMarker)
      } else {
        expect(result?.is_error).not.toBe(true)
        expect(JSON.stringify(result)).toContain(docxMarker)
      }
      reply(res, count)
    } catch (error) {
      modelError = error
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
        error: { type: 'invalid_request_error', message: String(error) },
      }))
    }
  })

  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', homeDir)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const options = {
      workspaceRoot, sessionId, onEvent: () => {},
      model: {
        protocol: 'anthropic-messages' as const,
        baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        apiKey: 'fixture-key', model: 'fixture', maxContextTokens: 64_000, maxOutputTokens: 1024,
        inputCapabilities: { images: true },
      },
    }
    const run = async (input: Parameters<AgentSession['run']>[0]) => {
      const result = await session!.run(input, { signal: AbortSignal.timeout(25_000) })
      if (modelError) throw modelError
      expect(result).toMatchObject({ status: 'completed', text: 'Read the attached document.' })
    }
    session = await createAgentSession({ ...options, persistence: 'create_or_resume' })
    await run({
      text: 'Use the photo and read the document.',
      attachments: [{ kind: 'bytes', bytes: jpeg, name: 'photo.jpg' }, { kind: 'file', path: selectedFile, name: '验收.docx' }],
    })
    expect(requestCount).toBe(2)
    expect(descriptors).toBeDefined()
    const committed = descriptors!.map(value => ({ ...value, available: true }))
    expect((await history()).turns[0]?.messages[0]?.attachments).toEqual(committed)
    const journal = getSessionJournalPath(deriveSdkStoragePaths(homeDir), computeProjectKey(workspaceRoot), sessionId)
    expect(readFileSync(journal, 'utf8')).not.toContain(jpegBase64)
    await session.dispose()
    session = undefined

    const resumed = await resumeAgentSession(options)
    session = resumed.session
    expect(resumed.turns[0]?.messages[0]?.attachments).toEqual(committed)
    await run({ text: 'Read the same document again.' })
    expect(requestCount).toBe(4)
    const originalJournal = readFileSync(journal, 'utf8')
    expect(originalJournal).not.toContain(jpegBase64)
    const originalLogId = JSON.parse(originalJournal.split('\n')[0]!).logId
    expect(originalLogId).toEqual(expect.any(String))
    await session.dispose()
    session = undefined
    const previousRuntime = process.env.LOOM_TEST_PREVIOUS_RUNTIME
    if (previousRuntime) {
      const { inputCapabilities: _inputCapabilities, ...legacyModel } = options.model
      await expect(SessionOwner.resume({ ...options, model: legacyModel }, { homeDir, runtimePath: previousRuntime }))
        .rejects.toMatchObject({ code: 'session_recovery_failed', message: expect.stringContaining('Invalid journal record') })
      expect(readFileSync(journal, 'utf8')).toBe(originalJournal)
    }
    expect(await deletePersistedSession({ sessionId })).toBe(true)
    expect(existsSync(journal)).toBe(false)

    session = await createAgentSession({ ...options, persistence: 'create_or_resume' })
    await run({ text: 'Try reading the attachment from the deleted session.' })
    expect(requestCount).toBe(6)
    expect(JSON.parse(readFileSync(journal, 'utf8').split('\n')[0]!).logId).not.toBe(originalLogId)
    expect((await history()).turns[0]?.messages[0]?.attachments).toBeUndefined()
  } finally {
    try {
      await session?.dispose()
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      vi.unstubAllEnvs()
      rmSync(homeDir, { recursive: true, force: true })
    }
  }
}, 65_000)
