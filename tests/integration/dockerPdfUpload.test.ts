import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AttachmentListSchema, NATIVE_PDF_HOST_REFERENCE } from '../../src/attachmentProtocol.js'
import { createAgentSession, deletePersistedSession, getContainerMountSpecs, resumeAgentSession, type AgentSession } from '../../src/index.js'
import { computeProjectKey, deriveSdkStoragePathsFromLoomRoot, getSessionJournalPath, resolveAccountKeyFromUserId } from '../../src/internalDeps.js'

const image = process.env.LOOM_TEST_PDF_DOCKER_IMAGE
const samples = ['文字 样本.pdf', '到货 验收.docx'] as const
const pdfMarker = 'NATIVE-PDF-7319 page 1'
const docxMarker = '青松仓库'

type ModelBlock = {
  type: string; text?: string; content?: unknown; tool_use_id?: string; is_error?: boolean
  source?: { type?: string; media_type?: string; data?: string }
}

function reply(res: ServerResponse, text: string, reads: Array<{ id: string; attachmentId: string; pdfMode?: 'native' }> = []) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type: string, data = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', { message: {
    id: 'fixture-message', type: 'message', role: 'assistant', model: 'fixture', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
  } })
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  event('content_block_stop', { index: 0 })
  for (const [position, read] of reads.entries()) {
    const index = position + 1
    event('content_block_start', { index, content_block: { type: 'tool_use', id: read.id, name: 'Read', input: {} } })
    const selection = { attachment_id: read.attachmentId, ...(read.pdfMode ? { pdf_mode: read.pdfMode } : {}) }
    event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(selection) } })
    event('content_block_stop', { index })
  }
  event('message_delta', { delta: { stop_reason: reads.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
  event('message_stop')
  res.end()
}

// Opt in with a local Linux x64 image containing a shell and coreutils, and a built SDK bundle.
it.skipIf(!image)('reads host snapshots through the Docker Bridge across resume and denies a different account', async () => {
  const root = realpathSync(mkdtempSync(join(process.cwd(), 'dist', 'docker-attachment-')))
  const workspace = join(root, 'workspace')
  const hostStateDir = join(root, 'state')
  const inputDir = join(root, 'inputs')
  for (const path of [workspace, hostStateDir, inputDir]) mkdirSync(path)
  const paths = samples.map(name => join(inputDir, name))
  samples.forEach((name, i) => copyFileSync(join(process.cwd(), 'examples/electron/tests/fixtures', name), paths[i]!))
  const originalPdf = readFileSync(paths[0]!)
  const stateHomeDir = '/tmp'
  const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`
  const docker = (...args: string[]) => execFileSync('docker', args).toString().trim()
  let containerId: string | undefined
  let session: AgentSession | undefined
  let ownerAttachmentId: string | undefined
  let modelError: unknown
  const owner = `fixture-owner-${randomUUID()}`
  const other = `fixture-other-${randomUUID()}`
  const createdSessions: Parameters<typeof deletePersistedSession>[0][] = []
  const observed = new Map<string, ModelBlock>()

  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const serialized = Buffer.concat(chunks).toString('utf8')
      expect(serialized).not.toContain(inputDir)
      expect(serialized).not.toContain(hostStateDir)
      expect(serialized).not.toContain(NATIVE_PDF_HOST_REFERENCE)
      const { messages } = JSON.parse(serialized) as { messages: { role: string; content: string | ModelBlock[] }[] }
      const last = messages.at(-1)
      expect(last?.role).toBe('user')
      const blocks: ModelBlock[] = Array.isArray(last?.content) ? last.content : [{ type: 'text', text: last?.content }]
      // Resumption can merge historical tool results into the current user message.
      const results = blocks.filter(block => block.type === 'tool_result' && block.tool_use_id && !observed.has(block.tool_use_id))
      if (results.length) {
        for (const result of results) if (result.tool_use_id) observed.set(result.tool_use_id, result)
        const nativeResult = results.find(block => block.tool_use_id === 'tool_fixture_native')
        if (nativeResult) {
          const nested = Array.isArray(nativeResult.content) ? nativeResult.content as ModelBlock[] : []
          const document = [...blocks, ...nested].find(block => block.type === 'document')
          expect(document?.source).toMatchObject({ type: 'base64', media_type: 'application/pdf' })
          expect(Buffer.from(document?.source?.data ?? '', 'base64')).toEqual(originalPdf)
        }
        reply(res, 'Finished attachment checks.')
        return
      }
      const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')
      if (text.includes('Read this PDF and DOCX.')) {
        expect(text).not.toContain(pdfMarker)
        expect(text).not.toContain(docxMarker)
        const metadata = text.match(/SDK attachments: ([^\r\n]+)/)?.[1]
        const descriptors = AttachmentListSchema.parse(JSON.parse(metadata ?? 'null'))
        expect(descriptors.map(value => value.name)).toEqual(samples)
        ownerAttachmentId = descriptors[0]!.id
        // The snapshot has already been admitted and must survive removal of the selected files.
        for (const path of paths) rmSync(path)
        reply(res, 'Reading snapshots.', descriptors.map((value, i) => ({ id: `tool_fixture_initial_${i}`, attachmentId: value.id })))
        return
      }
      expect(ownerAttachmentId).toBeDefined()
      if (text.includes('Send a native PDF to the model.')) {
        reply(res, 'Reading the native PDF.', [{ id: 'tool_fixture_native', attachmentId: ownerAttachmentId!, pdfMode: 'native' }])
        return
      }
      const id = text.includes('Read my PDF again.') ? 'tool_fixture_resume' : 'tool_fixture_other_account'
      reply(res, 'Reading by ID.', [{ id, attachmentId: ownerAttachmentId! }])
    } catch (error) {
      modelError = error
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { type: 'invalid_request_error', message: String(error) } }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const mountArgs = getContainerMountSpecs({ hostStateDir, stateHomeDir }).flatMap(mount => [
      '--mount', `type=bind,source=${mount.source},target=${mount.target}${mount.readOnly ? ',readonly' : ''}`,
    ])
    containerId = docker('run', '-d', '--platform', 'linux/amd64', '--pull=never', '--network=none', '--cap-drop=ALL', '--user', user,
      ...mountArgs, '--mount', `type=bind,source=${workspace},target=/workspace`, '--entrypoint', 'sleep', '--', image!, '180')
    const options = {
      sessionId: 'docker_attachment_fixture',
      workspaceRoot: '/workspace',
      onEvent: () => {},
      permissionMode: 'bypassPermissions' as const,
      model: {
        protocol: 'anthropic-messages' as const, baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64_000, maxOutputTokens: 1024,
        inputCapabilities: { nativePdf: true },
      },
      executionTarget: {
        kind: 'docker' as const, containerId, networkMode: 'host-proxy' as const, stateHomeDir, hostStateDir, user,
        mounts: [{ hostPath: workspace, containerPath: '/workspace' }],
      },
    }
    const run = async (input: Parameters<AgentSession['run']>[0]) => {
      const result = await session!.run(input, { signal: AbortSignal.timeout(30_000) })
      expect(modelError).toBeUndefined()
      expect(result).toMatchObject({ status: 'completed', text: 'Finished attachment checks.' })
    }
    const open = async (userId: string) => {
      const { sessionId, executionTarget, workspaceRoot } = options
      const session = await createAgentSession({ ...options, userId, persistence: 'create_or_resume' })
      createdSessions.push({ sessionId, executionTarget, workspaceRoot, userId })
      return session
    }
    session = await open(owner)
    await run({ text: 'Read this PDF and DOCX.', attachments: paths.map(path => ({ kind: 'file', path })) })
    expect(observed.get('tool_fixture_initial_0')?.is_error).not.toBe(true)
    expect(JSON.stringify(observed.get('tool_fixture_initial_0') ?? null)).toContain(pdfMarker)
    expect(observed.get('tool_fixture_initial_1')?.is_error).not.toBe(true)
    expect(JSON.stringify(observed.get('tool_fixture_initial_1') ?? null)).toContain(docxMarker)
    await session.dispose()
    session = undefined

    const resumed = await resumeAgentSession({ ...options, userId: owner })
    session = resumed.session
    await run({ text: 'Read my PDF again.' })
    expect(observed.get('tool_fixture_resume')?.is_error).not.toBe(true)
    expect(JSON.stringify(observed.get('tool_fixture_resume') ?? null)).toContain(pdfMarker)
    await run({ text: 'Send a native PDF to the model.' })
    expect(observed.get('tool_fixture_native')).toBeDefined()
    expect(observed.get('tool_fixture_native')?.is_error).not.toBe(true)
    await session.dispose()
    session = undefined
    const storage = deriveSdkStoragePathsFromLoomRoot(hostStateDir, resolveAccountKeyFromUserId(owner))
    const journal = readFileSync(getSessionJournalPath(storage, computeProjectKey(options.workspaceRoot), options.sessionId), 'utf8')
    expect(journal).toContain('tool_fixture_native')
    expect(journal).not.toContain(originalPdf.toString('base64'))

    session = await open(other)
    await run({ text: 'Read the other account attachment.' })
    expect(observed.get('tool_fixture_other_account')).toMatchObject({ is_error: true })
    expect(JSON.stringify(observed.get('tool_fixture_other_account'))).not.toContain(pdfMarker)
    expect(readdirSync(workspace)).toEqual([])
    await session.dispose()
    session = undefined
    for (const options of createdSessions) await expect(deletePersistedSession(options)).resolves.toBe(true)
    createdSessions.length = 0
  } finally {
    await session?.dispose().catch(() => {})
    await Promise.allSettled(createdSessions.map(options => deletePersistedSession(options)))
    server.closeAllConnections()
    server.close()
    try {
      if (containerId) docker('rm', '-f', containerId)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}, 120_000)
