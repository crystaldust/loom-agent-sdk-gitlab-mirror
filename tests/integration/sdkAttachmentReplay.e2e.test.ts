import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createAgentSession, resumeAgentSession, type AgentSession } from '../../src/index.js'

it('resumes a visual conversation through a text-only model and recovers its images when visual input returns', async () => {
  const homeDir = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-attachment-replay-')))
  const workspaceRoot = join(homeDir, 'workspace')
  mkdirSync(workspaceRoot)
  const jpeg = readFileSync(join(process.cwd(), 'tests/fixtures/embedded-image.jpg'))
  const encodedImage = jpeg.toString('base64')
  const requests: string[] = []
  let session: AgentSession | undefined

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    requests.push(Buffer.concat(chunks).toString('utf8'))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const write = (type: string, data = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    write('message_start', { message: {
      id: `msg_attachment_replay_${requests.length}`, type: 'message', role: 'assistant', model: 'fixture',
      content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
    } })
    write('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    write('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Follow-up received.' } })
    write('content_block_stop', { index: 0 })
    write('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
    write('message_stop')
    res.end()
  })

  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', homeDir)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const textModel = {
      protocol: 'anthropic-messages' as const,
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      apiKey: 'fixture-key', model: 'fixture', maxContextTokens: 64_000, maxOutputTokens: 1024,
    }
    const visualModel = { ...textModel, inputCapabilities: { images: true } }
    const options = { workspaceRoot, sessionId: 'historical-attachment-replay', onEvent: () => {} }
    const completed = { status: 'completed', text: 'Follow-up received.' }
    session = await createAgentSession({ ...options, model: visualModel, persistence: 'create_or_resume' })
    await expect(session.run({ text: 'Look at this screenshot.', attachments: [
      { kind: 'bytes', bytes: jpeg, name: 'screenshot.jpg' },
    ] })).resolves.toMatchObject(completed)
    expect(requests.at(-1)).toContain(encodedImage)
    await session.dispose()

    session = (await resumeAgentSession({ ...options, model: textModel })).session
    await expect(session.run({ text: 'Continue using text only.' })).resolves.toMatchObject(completed)
    expect(requests.at(-1)).toContain('Historical image attachment was not included')
    expect(requests.at(-1)).not.toContain(encodedImage)
    await session.dispose()

    session = (await resumeAgentSession({ ...options, model: visualModel })).session
    await expect(session.run({ text: 'Continue with the original screenshot.' })).resolves.toMatchObject(completed)
    expect(requests.at(-1)).toContain(encodedImage)
    expect(requests).toHaveLength(3)
    expect(requests.join()).not.toContain('loom-sdk-attachment:')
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
}, 25_000)
