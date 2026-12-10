import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { APP_DESIGN_SKILL, parseAppDesign } from '../../examples/electron/app-design.js'
import { readDiagramSkillRestrictions } from '../../examples/electron/diagram-availability.js'
import { mockAppDesign } from '../../examples/electron/diagram-mock.js'
import { readHostActionResult } from '../../examples/electron/host-actions.js'
import { exampleKnowledgeOptions, loadHostActionGuide, loadSceneInstructions } from '../../examples/electron/platform-knowledge.js'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { createDirectoryLink } from '../helpers/directoryLink.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function sendAnthropicSseText(res: ServerResponse, text: string, inputTokens = 100): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 12 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseEmptyEndTurn(res: ServerResponse, messageId = 'msg_empty'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 90, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseThinkingOnlyEndTurn(res: ServerResponse, thinking: string, messageId = 'msg_think'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 90, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'thinking', thinking: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 8 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseTextAndToolUse(
  res: ServerResponse,
  text: string,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_text_tool',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  tools.forEach((t, idx) => {
    const blockIdx = idx + 1
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: blockIdx,
      content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: blockIdx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: blockIdx })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseToolUse(
  res: ServerResponse,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_tool',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  })
  tools.forEach((t, idx) => {
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: idx })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

async function waitForEvent(
  events: AgentEvent[],
  pred: (e: AgentEvent) => boolean,
  timeoutMs = 15000,
): Promise<AgentEvent> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = events.find(pred)
    if (found) return found
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`Timed out waiting for event. Received: ${events.map((e) => e.type).join(', ')}`)
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Real compiled Runtime E2E with controllable Anthropic SSE server', () => {
  it('sends DeepSeek file document references in the current, follow-up and resumed requests', async () => {
    const root = realpathSync(makeTempDir('e2e-document-attachments-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const requests: Array<{ beta: string | undefined; messages: unknown }> = []
    const server = createServer(async (req, res) => {
      const body = await readJsonBody(req)
      requests.push({ beta: req.headers['anthropic-beta'] as string | undefined, messages: body.messages })
      sendAnthropicSseText(res, 'Document reply')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const options = {
      workspaceRoot,
      sessionId: 'document-test',
      onEvent: () => {},
      persistence: 'create_or_resume' as const,
      model: {
        protocol: 'anthropic-messages' as const, model: 'deepseek-flash', apiKey: 'fixture-key',
        baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 1_024_000, maxOutputTokens: 8192,
      },
    }
    const dependencies = { homeDir, runtimePath: HOST_RUNTIME }
    const ids = ['file-api-pdf_fixture', 'file-api-docx_fixture']
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create(options, dependencies)
      expect(await session.run({ text: 'Plain request' })).toMatchObject({ status: 'completed' })
      await expect(session.run({ text: 'Invalid duplicate', documentFileIds: [ids[0]!, ids[0]!] }))
        .rejects.toMatchObject({ code: 'invalid_config' })
      expect(await session.run({
        text: 'Compare attached files', documentFileIds: ids,
        documentFileExpirations: { [ids[0]!]: Date.now() + 86_400_000 },
      })).toMatchObject({ status: 'completed' })
      expect(await session.run({ text: 'Check again' })).toMatchObject({ status: 'completed' })
      await session.dispose()
      session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
      expect(await session.run({ text: 'Check after reopening' })).toMatchObject({ status: 'completed' })
      expect(requests).toHaveLength(4)
      expect(requests[0]?.beta ?? '').not.toContain('files-api-2025-04-14')
      for (const request of requests.slice(1)) {
        expect(request.beta?.split(',')).toContain('files-api-2025-04-14')
        expect(JSON.stringify(request.messages)).not.toMatch(/loomExpiresAt|loomDocumentProviderScope|loomFileDocumentUsageFingerprint/)
        expect(request.messages).toContainEqual(expect.objectContaining({
          role: 'user',
          content: expect.arrayContaining(ids.map(file_id => expect.objectContaining({
            type: 'document', source: { type: 'file', file_id },
          }))),
        }))
      }
      await session.dispose()
      for (const change of [
        { model: 'deepseek-v4-pro' },
        { apiKey: 'other-model-account' },
        { baseUrl: `http://127.0.0.1:${port}/other-provider` },
      ]) {
        session = await SessionOwner.create({
          ...options, persistence: 'resume_only', model: { ...options.model, ...change },
        }, dependencies)
        expect(await session.run({ text: 'Continue with another model configuration' })).toMatchObject({ status: 'completed' })
        const request = requests.at(-1)!
        const messages = JSON.stringify(request.messages)
        for (const id of ids) expect(messages).not.toContain(id)
        expect(messages).toContain('模型配置已变更')
        expect(request.beta ?? '').not.toContain('files-api-2025-04-14')
        await session.dispose()
      }
      session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
      expect(await session.run({ text: 'Continue with the original model configuration' })).toMatchObject({ status: 'completed' })
      for (const id of ids) expect(JSON.stringify(requests.at(-1)?.messages)).toContain(id)
      const newIds = Array.from({ length: 20 }, (_, index) => `file-api-new_${index}`)
      expect(await session.run({ text: 'Use latest attachments', documentFileIds: newIds })).toMatchObject({ status: 'completed' })
      const latest = JSON.stringify(requests.at(-1)?.messages)
      for (const id of ids) expect(latest).not.toContain(id)
      expect(latest).toContain('附件已超出')
      const expired = 'file-api-expired'
      expect(await session.run({
        text: 'Continue with expired history', documentFileIds: [expired],
        documentFileExpirations: { [expired]: Date.now() - 1000 },
      })).toMatchObject({ status: 'completed' })
      const afterExpiry = JSON.stringify(requests.at(-1)?.messages)
      expect(afterExpiry).not.toContain(expired)
      expect(afterExpiry).toContain('附件已过期')
      for (const id of newIds) expect(afterExpiry).toContain(id)
      await session.dispose()
      const compactEvents: AgentEvent[] = []
      session = await SessionOwner.create({
        ...options,
        sessionId: 'document-compaction-test',
        onEvent: event => compactEvents.push(event),
        model: { ...options.model, maxContextTokens: 64_000 },
      }, dependencies)
      const activeFiles = newIds.map(id => id + '_current')
      expect(await session.run({
        text: 'Analyze the current batch after compaction', documentFileIds: activeFiles,
      })).toMatchObject({ status: 'completed' })
      expect(compactEvents).toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'completed' }))
      const finalRequest = JSON.stringify(requests.at(-1)?.messages)
      expect(finalRequest).toContain('Analyze the current batch after compaction')
      for (const id of activeFiles) expect(finalRequest).toContain(id)
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('continues the same session after clearing unavailable historical documents', async () => {
    const root = realpathSync(makeTempDir('e2e-clear-historical-documents-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const original = 'file-api-original_document'
    const replacement = 'file-api-replacement_document'
    const requests: string[] = []
    let originalAvailable = true
    let nextRequestFails = false
    const server = createServer(async (req, res) => {
      const body = await readJsonBody(req)
      const messages = JSON.stringify(body.messages)
      requests.push(messages)
      if (nextRequestFails || (!originalAvailable && messages.includes(original))) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Fixture cannot answer' } }))
      } else {
        sendAnthropicSseText(res, 'Document reply')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const options = {
      workspaceRoot,
      sessionId: 'clear-historical-documents',
      onEvent: () => {},
      persistence: 'create_or_resume' as const,
      model: {
        protocol: 'anthropic-messages' as const, model: 'deepseek-flash', apiKey: 'fixture-key',
        baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 1_024_000, maxOutputTokens: 8192,
      },
    }
    const dependencies = { homeDir, runtimePath: HOST_RUNTIME }
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create(options, dependencies)
      expect(await session.run({ text: 'Original conversation text', documentFileIds: [original] }))
        .toMatchObject({ status: 'completed' })
      originalAvailable = false
      expect(await session.run({ text: 'Blocked by stale document' })).toMatchObject({ status: 'failed' })

      nextRequestFails = true
      expect(await session.run({ text: 'Clear attempt fails', clearHistoricalDocuments: true }))
        .toMatchObject({ status: 'failed' })
      expect(requests.at(-1)).not.toContain(original)
      nextRequestFails = false
      expect(await session.run({ text: 'Stale document was not yet cleared' })).toMatchObject({ status: 'failed' })

      expect(await session.run({
        text: 'Continue with replacement', clearHistoricalDocuments: true, documentFileIds: [replacement],
      })).toMatchObject({ status: 'completed' })
      expect(requests.at(-1)).not.toContain(original)
      expect(requests.at(-1)).toContain(replacement)
      expect(requests.at(-1)).toContain('Original conversation text')
      expect(requests.at(-1)).toContain('历史附件引用已清除')

      await session.dispose()
      session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
      expect(await session.run({ text: 'Continue after reopening' })).toMatchObject({ status: 'completed' })
      expect(requests.at(-1)).not.toContain(original)
      expect(requests.at(-1)).toContain(replacement)
      expect(requests.at(-1)).toContain('Original conversation text')
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('does not compact the initial prompt because of expired document references', async () => {
    const root = realpathSync(makeTempDir('e2e-expired-documents-compaction-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const events: AgentEvent[] = []
    const requests: Array<{ beta: string | undefined; messages: unknown }> = []
    const server = createServer(async (req, res) => {
      const body = await readJsonBody(req)
      requests.push({ beta: req.headers['anthropic-beta'] as string | undefined, messages: body.messages })
      sendAnthropicSseText(res, 'Document reply')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const ids = Array.from({ length: 20 }, (_, index) => `file-api-expired_${index}`)
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot, sessionId: 'expired-documents-compaction', persistence: 'disabled',
        onEvent: event => events.push(event),
        model: {
          protocol: 'anthropic-messages', model: 'deepseek-flash', apiKey: 'fixture-key',
          baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 64_000, maxOutputTokens: 8192,
        },
      }, { homeDir, runtimePath: HOST_RUNTIME })
      expect(await session.run({
        text: 'Short prompt with expired attachments', documentFileIds: ids,
        documentFileExpirations: Object.fromEntries(ids.map(id => [id, Date.now() - 1_000])),
      })).toMatchObject({ status: 'completed' })
      expect(requests).toHaveLength(1)
      expect(events).not.toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'started' }))
      expect(requests[0]?.beta ?? '').not.toContain('files-api-2025-04-14')
      const messages = JSON.stringify(requests[0]?.messages)
      expect(messages).toContain('附件已过期')
      for (const id of ids) expect(messages).not.toContain(id)
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it.each(['expiry', 'partial expiry', 'clear', 'credentials'] as const)(
    'estimates context usage when historical documents change through %s',
    async (change) => {
      const root = realpathSync(makeTempDir('e2e-stale-document-usage-'))
      const workspaceRoot = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspaceRoot)
      mkdirSync(homeDir)
      const fileId = 'file-api-historical_usage_fixture'
      const retainedFileId = 'file-api-historical_large_fixture'
      const partialExpiry = change === 'partial expiry'
      const expires = change === 'expiry' || partialExpiry
      const priorInputTokens = 52_000
      const events: AgentEvent[] = []
      const requests: string[] = []
      const server = createServer(async (req, res) => {
        const body = await readJsonBody(req)
        const messages = JSON.stringify(body.messages)
        requests.push(messages)
        const hasDocument = messages.includes(fileId) || messages.includes(retainedFileId)
        sendAnthropicSseText(res, 'Document reply', hasDocument ? priorInputTokens : 1_500)
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      const options = {
        workspaceRoot, sessionId: 'stale-document-usage',
        persistence: 'create_or_resume' as const, onEvent: (event: AgentEvent) => events.push(event),
        model: {
          protocol: 'anthropic-messages' as const, model: 'deepseek-flash', apiKey: 'fixture-key',
          baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: partialExpiry ? 1_024_000 : 64_000, maxOutputTokens: 8192,
        },
      }
      const dependencies = { homeDir, runtimePath: HOST_RUNTIME }
      let session: AgentSession | undefined
      try {
        session = await SessionOwner.create(options, dependencies)
        const expiresAt = Date.now() + 5_000
        expect(await session.run({
          text: 'First prompt with a valid attachment', documentFileIds: partialExpiry ? [fileId, retainedFileId] : [fileId],
          ...(expires && { documentFileExpirations: { [fileId]: expiresAt } }),
        })).toMatchObject({ status: 'completed' })
        expect(requests).toHaveLength(1)
        expect(requests[0]).toContain(fileId)

        if (expires) await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt - Date.now())))
        if (change === 'credentials') {
          await session.dispose()
          session = await SessionOwner.create({
            ...options, persistence: 'resume_only', model: { ...options.model, apiKey: 'changed-key' },
          }, dependencies)
        }
        events.length = 0
        expect(await session.run({
          text: 'Short follow-up', ...(change === 'clear' && { clearHistoricalDocuments: true }),
        })).toMatchObject({ status: 'completed' })
        expect(events).not.toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'started' }))
        expect(requests).toHaveLength(2)
        expect(requests[1]).not.toContain(fileId)
        expect(requests[1]).toContain('First prompt with a valid attachment')
        if (partialExpiry) {
          expect(requests[0]).toContain(retainedFileId)
          expect(requests[1]).toContain(retainedFileId)
          const usage = events.find(event => event.type === 'usage.updated' && event.phase === 'pre_call')
          expect(usage?.type === 'usage.updated' ? usage.estimatedContextTokens : 0)
            .toBeGreaterThanOrEqual(priorInputTokens)
        }

        events.length = 0
        expect(await session.run({ text: 'Another short follow-up' })).toMatchObject({ status: 'completed' })
        const usage = events.find(event => event.type === 'usage.updated' && event.phase === 'pre_call')
        expect(usage).toMatchObject({ type: 'usage.updated' })
        if (usage?.type === 'usage.updated') expect(usage.estimatedContextTokens).toBeGreaterThanOrEqual(1_500)
      } finally {
        await session?.dispose()
        server.closeAllConnections()
        await new Promise<void>(resolve => server.close(() => resolve()))
      }
    },
  )

  it('allows a 64k follow-up after a large historical attachment expires with automatic compaction disabled', async () => {
    const root = realpathSync(makeTempDir('e2e-document-blocking-limit-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const longDocument = 'file-api-blocking_long_document'
    const shortDocument = 'file-api-blocking_short_document'
    const requests: string[] = []
    const server = createServer(async (req, res) => {
      const { messages } = await readJsonBody(req)
      const serialized = JSON.stringify(messages)
      requests.push(serialized)
      sendAnthropicSseText(res, 'Document reply', serialized.includes(longDocument) ? 54_000 : 3_500)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot, sessionId: 'historical-document-blocking-limit', persistence: 'disabled', onEvent: () => {},
        model: {
          protocol: 'anthropic-messages', model: 'deepseek-flash', apiKey: 'fixture-key',
          baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 64_000, maxOutputTokens: 8192,
        },
      }, { homeDir, runtimePath: HOST_RUNTIME, baseEnv: { ...process.env, DISABLE_AUTO_COMPACT: '1' } })
      const expiresAt = Date.now() + 5_000
      expect(await session.run({
        text: 'Read both documents', documentFileIds: [longDocument, shortDocument],
        documentFileExpirations: { [longDocument]: expiresAt },
      })).toMatchObject({ status: 'completed' })
      expect(requests).toHaveLength(1)
      expect(requests[0]).toContain(longDocument)
      expect(requests[0]).toContain(shortDocument)

      expect(await session.run({ text: 'Follow up while both attachments are still valid' }))
        .toMatchObject({ status: 'failed', error: { code: 'context_length_exceeded' } })
      expect(requests).toHaveLength(1)
      await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt - Date.now())))

      expect(await session.run({ text: 'Continue with the remaining document' })).toMatchObject({ status: 'completed' })
      expect(requests).toHaveLength(2)
      expect(requests[1]).toContain(shortDocument)
      expect(requests[1]).not.toContain(longDocument)
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it.each(['partial expiry', 'unchanged attachments', 'baseline one token below threshold'] as const)(
    'keeps valid historical documents in the final 64k generation request after automatic compaction: %s',
    async (scenario) => {
      const root = realpathSync(makeTempDir('e2e-document-compaction-'))
      const workspaceRoot = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspaceRoot)
      mkdirSync(homeDir)
      const longDocument = 'file-api-compaction_long_document'
      const shortDocument = 'file-api-compaction_short_document'
      const partialExpiry = scenario === 'partial expiry'
      const events: AgentEvent[] = []
      const requests: Array<{ beta: string; messages: unknown }> = []
      let rejectNextRequest = false
      let longDocumentInputTokens = 52_000
      const server = createServer(async (req, res) => {
        const { messages } = await readJsonBody(req)
        requests.push({ beta: String(req.headers['anthropic-beta'] ?? ''), messages })
        if (rejectNextRequest) {
          rejectNextRequest = false
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            type: 'error', error: { type: 'invalid_request_error', message: 'Fixture refuses the clear attempt' },
          }))
          return
        }
        const serialized = JSON.stringify(messages)
        const inputTokens = serialized.includes(longDocument) ? longDocumentInputTokens : serialized.includes(shortDocument) ? 3_500 : 1_500
        sendAnthropicSseText(res, 'Document reply', inputTokens)
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      const options = {
        workspaceRoot, sessionId: 'historical-document-compaction', persistence: 'create_or_resume' as const,
        onEvent: (event: AgentEvent) => events.push(event),
        model: {
          protocol: 'anthropic-messages' as const, model: 'deepseek-flash', apiKey: 'fixture-key',
          baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 64_000, maxOutputTokens: 8192,
        },
      }
      const dependencies = { homeDir, runtimePath: HOST_RUNTIME }
      let session: AgentSession | undefined
      try {
        session = await SessionOwner.create(options, dependencies)
        const expiresAt = Date.now() + 5_000
        expect(await session.run({
          text: 'Compare these two documents', documentFileIds: [longDocument, shortDocument],
          ...(partialExpiry && { documentFileExpirations: { [longDocument]: expiresAt } }),
        })).toMatchObject({ status: 'completed' })
        expect(requests).toHaveLength(1)
        expect(JSON.stringify(requests[0]?.messages)).toContain(longDocument)
        expect(JSON.stringify(requests[0]?.messages)).toContain(shortDocument)
        if (partialExpiry) await new Promise(resolve => setTimeout(resolve, Math.max(0, expiresAt - Date.now())))

        // The fixture adds 12 output tokens, so the first compacted reply totals 42,807.
        if (scenario === 'baseline one token below threshold') longDocumentInputTokens = 42_795
        events.length = 0
        expect(await session.run({ text: 'Continue analyzing the documents' })).toMatchObject({ status: 'completed' })
        expect(events).toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'completed', trigger: 'auto' }))
        expect(requests).toHaveLength(3)
        const expectedIds = partialExpiry ? [shortDocument] : [longDocument, shortDocument]
        const final = requests.at(-1)!
        expect(final.messages).toContainEqual(expect.objectContaining({
          role: 'user',
          content: expect.arrayContaining(expectedIds.map(file_id => expect.objectContaining({
            type: 'document', source: { type: 'file', file_id },
          }))),
        }))
        expect(final.beta.split(',')).toContain('files-api-2025-04-14')
        expect(JSON.stringify(final.messages)).not.toContain('documentFingerprint')
        const postCompact = events.find(event => event.type === 'usage.updated' && event.phase === 'post_compact')
        expect(postCompact).toMatchObject({ type: 'usage.updated', phase: 'post_compact' })
        if (postCompact?.type === 'usage.updated') {
          expect(postCompact.estimatedContextTokens).toBeGreaterThanOrEqual(2_000 * expectedIds.length)
        }
        if (partialExpiry) {
          expect(JSON.stringify(final.messages)).not.toContain(longDocument)
          await session.dispose()
          session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
          expect(await session.run({ text: 'Continue after reopening' })).toMatchObject({ status: 'completed' })
          expect(JSON.stringify(requests.at(-1)?.messages)).toContain(shortDocument)

          rejectNextRequest = true
          expect(await session.run({ text: 'Clear attempt fails', clearHistoricalDocuments: true }))
            .toMatchObject({ status: 'failed' })
          expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain(shortDocument)
          await session.dispose()
          session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
          expect(await session.run({ text: 'Continue after failed clear' })).toMatchObject({ status: 'completed' })
          expect(JSON.stringify(requests.at(-1)?.messages)).toContain(shortDocument)

          expect(await session.run({ text: 'Continue without documents', clearHistoricalDocuments: true }))
            .toMatchObject({ status: 'completed' })
          expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain(shortDocument)
          await session.dispose()
          session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
          expect(await session.run({ text: 'Continue after successful clear' })).toMatchObject({ status: 'completed' })
          const afterClear = requests.at(-1)!
          expect(JSON.stringify(afterClear.messages)).not.toContain(shortDocument)
          expect(JSON.stringify(afterClear.messages)).toContain('历史附件引用已清除')
          expect(afterClear.beta.split(',')).not.toContain('files-api-2025-04-14')
        } else {
          for (const { text, reopen } of [
            { text: 'First short follow-up' },
            { text: 'Second short follow-up' },
            { text: 'Short follow-up after reopening', reopen: true },
          ]) {
            if (reopen) {
              await session.dispose()
              session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
            }
            events.length = 0
            const requestCount = requests.length
            expect(await session.run({ text })).toMatchObject({ status: 'completed' })
            if (scenario === 'baseline one token below threshold') {
              const preCall = events.find(event => event.type === 'usage.updated' && event.phase === 'pre_call')
              expect(preCall).toMatchObject({ autoCompactThresholdTokens: 42_808 })
              if (preCall?.type === 'usage.updated') expect(preCall.estimatedContextTokens).toBeGreaterThanOrEqual(42_808)
            }
            expect(events).not.toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'started' }))
            expect(requests).toHaveLength(requestCount + 1)
            const messages = JSON.stringify(requests.at(-1)?.messages)
            expect(messages).toContain(longDocument)
            expect(messages).toContain(shortDocument)
          }

          // Cross the hard blocking limit using the measured context size.
          longDocumentInputTokens = 53_000
          expect(await session.run({ text: 'Measure context after it grows' })).toMatchObject({ status: 'completed' })
          events.length = 0
          expect(await session.run({ text: 'Continue at the blocking limit' }))
            .toMatchObject({ status: 'completed' })
          expect(events).toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'completed' }))
        }
      } finally {
        await session?.dispose()
        server.closeAllConnections()
        await new Promise<void>(resolve => server.close(() => resolve()))
      }
    },
  )

  it.each([
    { scenario: 'summary only', status: 400, currentDocument: false, summaryOnly: true },
    { scenario: 'summary and generation, 400', status: 400, currentDocument: false, summaryOnly: false },
    { scenario: 'summary and generation, 413', status: 413, currentDocument: true, summaryOnly: false },
  ])('handles 64k historical attachment overflow and reopening: $scenario', async ({
    status, currentDocument, summaryOnly,
  }) => {
    const root = realpathSync(makeTempDir('e2e-document-compaction-overflow-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const documentId = 'file-api-overflow_history'
    const newDocumentId = 'file-api-current_document'
    const events: AgentEvent[] = []
    const requests: { messages: string; summary: boolean; hasHistoricalDocument: boolean; hasCurrentDocument: boolean; beta: string }[] = []
    const beforeGeneration: Array<{ phase?: string; usage?: number; postTokens?: number; postCompact?: number }> = []
    let rejectDocument = false
    const server = createServer(async (req, res) => {
      const body = await readJsonBody(req)
      const messages = JSON.stringify(body.messages)
      const summary = messages.includes('Your task is to create a detailed summary')
      const hasHistoricalDocument = messages.includes(documentId)
      const hasCurrentDocument = messages.includes(newDocumentId)
      requests.push({ messages, summary, hasHistoricalDocument, hasCurrentDocument, beta: String(req.headers['anthropic-beta'] ?? '') })
      if (rejectDocument && !summary) {
        await new Promise(resolve => setTimeout(resolve, 100))
        const state = session?.getState()
        const latestPostCompact = events.findLast(event => event.type === 'usage.updated' && event.phase === 'post_compact')
        beforeGeneration.push({
          phase: state?.activeRun?.phase,
          usage: state?.usage?.estimatedContextTokens,
          postTokens: state?.lastCompaction?.postTokens,
          postCompact: latestPostCompact?.type === 'usage.updated' ? latestPostCompact.estimatedContextTokens : undefined,
        })
      }
      if (rejectDocument && hasHistoricalDocument && (!summaryOnly || summary)) {
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          type: 'error', error: { type: 'invalid_request_error', message: 'Prompt is too long: 66000 tokens > 64000 maximum' },
        }))
        return
      }
      sendAnthropicSseText(res, 'Document reply', hasHistoricalDocument ? 52_000 : 1_500)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    const options = {
      workspaceRoot, sessionId: 'historical-document-overflow', persistence: 'create_or_resume' as const,
      onEvent: (event: AgentEvent) => events.push(event),
      model: {
        protocol: 'anthropic-messages' as const, model: 'deepseek-flash', apiKey: 'fixture-key',
        baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 64_000, maxOutputTokens: 8192,
      },
    }
    const dependencies = { homeDir, runtimePath: HOST_RUNTIME }
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create(options, dependencies)
      expect(await session.run({ text: 'Read the historical document', documentFileIds: [documentId] }))
        .toMatchObject({ status: 'completed' })
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({ hasHistoricalDocument: true })

      rejectDocument = true
      const continuation = await session.run({
        text: 'Continue the conversation',
        ...(currentDocument && { documentFileIds: [newDocumentId] }),
      })
      const completed = events.filter(event => event.type === 'context.compaction' && event.phase === 'completed')
      expect(completed).toHaveLength(1)
      const postCompact = events.flatMap(event => event.type === 'usage.updated' && event.phase === 'post_compact'
        ? [event.estimatedContextTokens] : [])
      expect(postCompact).toHaveLength(summaryOnly ? 1 : 2)
      expect(completed[0]).toMatchObject({ postTokens: postCompact[0] })
      expect(beforeGeneration).toEqual(postCompact.map(estimated => ({
        phase: 'waiting_model', usage: estimated, postTokens: estimated, postCompact: estimated,
      })))
      if (!summaryOnly) expect(postCompact[1]).toBeLessThan(postCompact[0]!)
      expect(session.getState().lastCompaction?.postTokens).toBe(postCompact.at(-1))
      expect(requests[1]).toMatchObject({ hasHistoricalDocument: true, summary: true })
      expect(continuation).toMatchObject({ status: 'completed' })
      const generation = requests.slice(1).filter(request => !request.summary)
      expect(generation.map(request => request.hasHistoricalDocument)).toEqual(summaryOnly ? [true] : [true, false])
      expect(generation.at(-1)).toMatchObject({ hasHistoricalDocument: summaryOnly, hasCurrentDocument: currentDocument })
      expect(generation.at(-1)?.messages.includes('历史附件因超出上下文预算已移除')).toBe(!summaryOnly)
      expect(generation.at(-1)?.beta.split(',').includes('files-api-2025-04-14')).toBe(summaryOnly || currentDocument)

      await session.dispose()
      session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
      const requestCount = requests.length
      expect(await session.run({ text: 'Continue after reopening' })).toMatchObject({ status: 'completed' })
      expect(requests.slice(requestCount)).toEqual([
        expect.objectContaining({ summary: false, hasHistoricalDocument: summaryOnly, hasCurrentDocument: currentDocument }),
      ])
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it.each(['deferred compaction', 'HTTP error code', 'HTTP error text', 'SSE empty block', 'SSE visible output'] as const)(
    'handles 64k generation overflow without replaying output: %s', async (scenario) => {
      const root = realpathSync(makeTempDir('e2e-document-generation-overflow-'))
      const workspaceRoot = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspaceRoot)
      mkdirSync(homeDir)
      const documentId = 'file-api-overflow_generation_history'
      const events: AgentEvent[] = []
      const requests: Array<{ summary: boolean; document: boolean; omitted: boolean }> = []
      let rejectDocument = false
      let rejectReducedRequest = false
      const server = createServer(async (req, res) => {
        const { messages } = await readJsonBody(req)
        const serialized = JSON.stringify(messages)
        const summary = serialized.includes('Your task is to create a detailed summary')
        const document = serialized.includes(documentId)
        requests.push({ summary, document, omitted: serialized.includes('历史附件因超出上下文预算已移除') })
        if (summary || !(document ? rejectDocument : rejectReducedRequest)) {
          sendAnthropicSseText(res, 'Document reply', document ? 52_000 : 1_500)
          return
        }

        const overflow = { type: 'invalid_request_error', message: 'Prompt is too long: 66000 tokens > 64000 maximum' }
        if (scenario === 'SSE empty block' || scenario === 'SSE visible output') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
          writeSseEvent(res, 'message_start', { type: 'message_start', message: {
            id: 'msg_overflow', type: 'message', role: 'assistant', model: 'deepseek-flash', content: [],
            stop_reason: null, stop_sequence: null, usage: { input_tokens: 52_000, output_tokens: 0 },
          } })
          writeSseEvent(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
          if (scenario === 'SSE visible output') {
            writeSseEvent(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Already visible' } })
          }
          writeSseEvent(res, 'error', { type: 'error', error: overflow })
          res.end()
          return
        }
        const error = scenario === 'HTTP error code'
          ? { ...overflow, code: 'context_length_exceeded', message: 'Model token budget exceeded' }
          : scenario === 'HTTP error text'
            ? { ...overflow, message: 'This model has a maximum context length of 64000 tokens' }
            : overflow
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error }))
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      const options = {
        workspaceRoot, sessionId: 'historical-document-generation-overflow', persistence: 'create_or_resume' as const,
        onEvent: (event: AgentEvent) => events.push(event),
        model: {
          protocol: 'anthropic-messages' as const, model: 'deepseek-flash', apiKey: 'fixture-key',
          baseUrl: `http://127.0.0.1:${port}/anthropic`, maxContextTokens: 64_000, maxOutputTokens: 8192,
        },
      }
      const dependencies = { homeDir, runtimePath: HOST_RUNTIME }
      let session: AgentSession | undefined
      try {
        session = await SessionOwner.create(options, dependencies)
        expect(await session.run({ text: 'Read the document', documentFileIds: [documentId] })).toMatchObject({ status: 'completed' })
        if (scenario === 'deferred compaction') {
          expect(await session.run({ text: 'Continue and compact first' })).toMatchObject({ status: 'completed' })
          expect(events).toContainEqual(expect.objectContaining({ type: 'context.compaction', phase: 'completed' }))
          rejectDocument = true
          rejectReducedRequest = true
          const beforeFailure = requests.length
          expect(await session.run({ text: 'Continue while both requests fail' }))
            .toMatchObject({ status: 'failed', error: { code: 'context_length_exceeded' } })
          expect(requests.slice(beforeFailure)).toEqual([
            { summary: false, document: true, omitted: false }, { summary: false, document: false, omitted: true },
          ])
          await session.dispose()
          session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
          rejectReducedRequest = false
        }

        events.length = 0
        const requestCount = requests.length
        rejectDocument = true
        const result = await session.run({ text: 'Short follow-up' })
        const followUp = requests.slice(requestCount)
        if (scenario === 'deferred compaction') expect(followUp.every(request => !request.summary)).toBe(true)
        if (scenario === 'SSE visible output') {
          expect(result).toMatchObject({ status: 'failed', error: { code: 'context_length_exceeded' } })
          expect(followUp.filter(request => !request.summary)).toEqual([{ summary: false, document: true, omitted: false }])
          return
        }
        expect(result).toMatchObject({ status: 'completed' })
        expect(followUp.filter(request => !request.summary)).toEqual([
          { summary: false, document: true, omitted: false }, { summary: false, document: false, omitted: true },
        ])

        await session.dispose()
        session = await SessionOwner.create({ ...options, persistence: 'resume_only' }, dependencies)
        expect(await session.run({ text: 'Continue after reopening' })).toMatchObject({ status: 'completed' })
        expect(requests.at(-1)).toEqual({ summary: false, document: false, omitted: true })
      } finally {
        await session?.dispose()
        server.closeAllConnections()
        await new Promise<void>(resolve => server.close(() => resolve()))
      }
    },
  )

  it.each([
    ['assistant', '常驻助手'],
    ['drawing', '业务项目绘图'],
    ['hardware-skill-development', '开发模组技能'],
  ] as const)('uses the scoped action guide in the first model request for %s', async (scene, sceneLabel) => {
    const root = realpathSync(makeTempDir('e2e-electron-action-scope-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const example = join(process.cwd(), 'examples/electron')
    const domainKnowledgeDir = join(example, 'domainKnowledge')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const sceneInstructions = loadSceneInstructions(join(example, 'scene-instructions.md'))
    const projectRestrictions = JSON.stringify(sceneInstructions.project).slice(1, -1)
    const { instructions, allowedHostActions } = exampleKnowledgeOptions(
      loadHostActionGuide(join(example, 'host-actions.md')), scene, sceneInstructions,
    )
    const listPrompt = '列出当前场景可用的宿主 actions，只列可点击入口，不列 SDK 工具，也不要提交动作。'
    const listProjectsPrompt = '列出项目'
    const createPrompt = '我想创建一个项目'
    const deletePrompt = '删除项目'
    const currentProjectId = 'scope-test-project'
    const unsupportedText = '当前场景不支持该项目管理动作。'
    const create = { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } }
    const remove = { kind: 'host-action.delete-project', schemaVersion: 1, payload: { projectId: currentProjectId } }
    const requests = new Map<string, Record<string, unknown>>()
    const events: AgentEvent[] = []
    let prompt = listPrompt
    const designPath = join(workspaceRoot, 'app-design.json')
    const drawingSkill = scene === 'drawing'
      ? { skill: { name: APP_DESIGN_SKILL, args: JSON.stringify({ designPath }) } } : {}
    const designContent = JSON.stringify(mockAppDesign)
    writeFileSync(designPath, designContent)
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
        res.writeHead(404).end()
        return
      }
      const body = await readJsonBody(req)
      if (!requests.has(prompt)) requests.set(prompt, body)
      const messages = body.messages as Array<{ content: unknown }>
      const latest = JSON.stringify(messages.at(-1)?.content ?? '')
      const systemText = JSON.stringify(body.system)
      const guide = /<host_action_guide>([\s\S]*?)<\/host_action_guide>/.exec(systemText)?.[1] ?? ''
      const visibleActions = [...guide.matchAll(/## (host-action\.[a-z-]+)/g)].map(match => match[1])
      if (prompt === listPrompt) {
        sendAnthropicSseText(res, JSON.stringify(visibleActions))
        return
      }
      if (prompt === listProjectsPrompt) {
        sendAnthropicSseText(res, systemText.includes(projectRestrictions) ? unsupportedText : '项目列表不可用。')
        return
      }
      const action = prompt === createPrompt ? create : remove
      if (!visibleActions.includes(action.kind)) {
        sendAnthropicSseText(res, unsupportedText)
        return
      }
      const toolId = prompt === createPrompt ? 'tu_scoped_create' : 'tu_scoped_delete'
      if (latest.includes('"tool_use_id":"' + toolId + '"')) {
        sendAnthropicSseText(res, '已提供操作入口，尚未执行。')
      } else {
        sendAnthropicSseToolUse(res, [{ id: toolId, name: 'submit_result', input: { data: action } }])
      }
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        domainKnowledgeDir,
        instructions: instructions + '\n当前项目 ID：' + currentProjectId,
        workspaceRoot, persistence: 'disabled',
        ...(scene === 'drawing' ? { skillsDirs: [join(process.cwd(), 'examples/electron/skills')] } : {}),
        model: {
          protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1:' + port + '/anthropic',
          model: 'deepseek-chat', apiKey: 'e2e-local', maxContextTokens: 64000, maxOutputTokens: 8192,
        },
        onEvent: event => events.push(event),
      }, { homeDir, runtimePath: HOST_RUNTIME })

      const listed = await session.run({ text: listPrompt })
      expect(listed.status).toBe('completed')
      expect(listed.data).toBeUndefined()
      expect(listed.referenceFiles).toEqual([])
      const resourceActions = [
        'host-action.import-module', 'host-action.delete-module', 'host-action.import-skill',
        'host-action.delete-skill', 'host-action.create-skill', 'host-action.edit-skill',
      ]
      const expected = scene === 'assistant'
        ? [create.kind, 'host-action.enter-project', remove.kind, ...resourceActions] : resourceActions
      expect(JSON.parse(listed.text)).toEqual(expected)
      if (scene !== 'assistant') {
        prompt = listProjectsPrompt
        const result = await session.run({ text: prompt, ...drawingSkill })
        expect(result).toMatchObject({ status: 'completed', text: unsupportedText, files: [] })
        expect(result.data).toBeUndefined()
      }
      for (const [userText, action] of [[createPrompt, create], [deletePrompt, remove]] as const) {
        prompt = userText
        const result = await session.run({ text: userText, ...drawingSkill })
        expect(result.status).toBe('completed')
        if (scene === 'assistant') {
          expect(result.data).toEqual(action)
          expect(readHostActionResult(result.data, allowedHostActions)).toEqual(action)
          expect(result.text).toBe('已提供操作入口，尚未执行。')
        } else {
          expect(result.data).toBeUndefined()
          expect(result.text).toBe(unsupportedText)
          expect(readHostActionResult(action, allowedHostActions)).toBeUndefined()
          expect(events.filter(event => event.type === 'tool.started')).toEqual([])
        }
      }
      expect(events.some(event => event.type === 'interaction.requested')).toBe(false)
      expect(readFileSync(designPath, 'utf8')).toBe(designContent)
      for (const userText of [listPrompt, ...(scene === 'assistant' ? [] : [listProjectsPrompt]), createPrompt, deletePrompt]) {
        const received = requests.get(userText)
        const system = JSON.stringify(received?.system)
        expect(system).toContain('当前场景为' + sceneLabel)
        expect(system).toContain(JSON.stringify(sceneInstructions.common).slice(1, -1))
        expect(system).toContain('host-action.edit-skill')
        const domainReference = /<domain_knowledge_reference>[\s\S]*?<\/domain_knowledge_reference>/.exec(system)?.[0]
        expect(domainReference).toContain('群衍万象知识入口')
        expect(domainReference).not.toContain('host-actions.md')
        expect(domainReference).not.toContain('scene-instructions.md')
        if (scene !== 'assistant') {
          expect(system).toContain(projectRestrictions)
          expect(system).toContain('列出或删除群衍万象平台项目')
          expect(system).toContain('不要调用工具、询问目标或提交任何宿主动作及成果')
          expect(system).not.toContain('host-action.delete-project')
        } else {
          expect(system).not.toContain(projectRestrictions)
        }
        expect(JSON.stringify(received?.messages)).toContain(userText)
      }
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it.each(['consultation', 'assistant-action', 'project-action', 'drawing'] as const)(
    'loads the Electron knowledge view and checks the host result for %s',
    async scenario => {
      const root = realpathSync(makeTempDir('e2e-electron-knowledge-'))
      const workspace = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspace)
      mkdirSync(homeDir)
      const example = join(process.cwd(), 'examples', 'electron')
      const domainKnowledgeDir = join(example, 'domainKnowledge')
      const drawing = scenario === 'drawing'
      const project = drawing || scenario === 'project-action'
      const { instructions, allowedHostActions } = exampleKnowledgeOptions(
        loadHostActionGuide(join(example, 'host-actions.md')), project ? 'drawing' : 'assistant',
        loadSceneInstructions(join(example, 'scene-instructions.md')),
      )
      const events: AgentEvent[] = []
      const requests: Record<string, unknown>[] = []
      const lookupPath = join(domainKnowledgeDir, 'cethik_skills_cascade.json')
      const action = { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } }
      const designPath = join(workspace, 'app-design.json')
      const designArgs = JSON.stringify({ designPath })
      const existingDesign = { ...mockAppDesign, title: '用户在界面保存的标题' }
      const updatedDesign = {
        ...existingDesign,
        workflow: {
          ...existingDesign.workflow,
          nodes: existingDesign.workflow.nodes.map(node =>
            node.id === 'dispatch' ? { ...node, data: { ...node.data, label: '复核后分派维修工单' } } : node),
        },
      }
      if (drawing) writeFileSync(designPath, JSON.stringify(existingDesign))
      const readKnowledge = { id: 'tu_electron_read', name: 'Read', input: { file_path: lookupPath } }
      const tools = drawing ? [
        { id: 'tu_design_read', name: 'Read', input: { file_path: designPath } },
        readKnowledge,
        { id: 'tu_design_write', name: 'Write', input: { file_path: designPath, content: JSON.stringify(updatedDesign) } },
        { id: 'tu_design_verify', name: 'Read', input: { file_path: designPath } },
        { id: 'tu_electron_submit', name: 'submit_result', input: { files: [{ path: designPath, mimeType: 'application/json' }] } },
      ] : scenario === 'consultation' ? [] : [
        { id: 'tu_electron_submit', name: 'submit_result', input: { data: action } },
      ]
      const server = createServer(async (req, res) => {
        if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
          res.writeHead(404).end()
          return
        }
        requests.push(await readJsonBody(req))
        const tool = tools[requests.length - 1]
        if (tool) {
          sendAnthropicSseToolUse(res, [tool])
        } else {
          sendAnthropicSseText(res, 'Mock response')
        }
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      let session: AgentSession | undefined
      try {
        session = await SessionOwner.create({
          domainKnowledgeDir, instructions,
          workspaceRoot: workspace,
          skillsDirs: [join(example, 'skills')],
          persistence: 'disabled',
          model: {
            protocol: 'anthropic-messages',
            baseUrl: `http://127.0.0.1:${port}/anthropic`,
            model: 'deepseek-chat',
            apiKey: 'e2e-local',
            maxContextTokens: 64000,
            maxOutputTokens: 8192,
          },
          onEvent: event => events.push(event),
        }, { homeDir, runtimePath: HOST_RUNTIME })
        const result = await session.run(drawing
          ? { text: '将分派维修工单这一步改为「复核后分派维修工单」', skill: { name: APP_DESIGN_SKILL, args: designArgs } }
          : { text: scenario === 'consultation' ? '模组是什么？' : '帮我创建一个项目。' })

        expect(result.status).toBe('completed')
        expect(session.getState().domainKnowledge?.entryFiles).toEqual([join(domainKnowledgeDir, 'README.md')])
        const initialPrompt = JSON.stringify(requests[0]?.system)
        expect(initialPrompt).toContain('群衍万象知识入口')
        expect(initialPrompt).not.toContain('操控小型、中型、大型')
        if (project) expect(initialPrompt).not.toContain('host-action.create-project')
        else expect(initialPrompt).toContain('host-action.create-project')
        if (scenario === 'consultation') {
          expect(result.data).toBeUndefined()
          expect(result.referenceFiles).toEqual([])
          expect(result.invokedSkills).toEqual([])
          expect(events.some(event => event.type === 'tool.started')).toBe(false)
        } else {
          if (drawing) {
            expect(result.referenceFiles).toEqual([])
            expect(result.invokedSkills).toContainEqual(expect.objectContaining({ name: APP_DESIGN_SKILL, trigger: 'explicit' }))
            expect(initialPrompt.replaceAll('\\\\', '/')).toContain(workspace.replaceAll('\\', '/'))
            expect(JSON.stringify(requests[0]?.messages)).not.toContain('Arguments:')
            expect(JSON.stringify(requests[0]?.messages)).toContain(JSON.stringify(designArgs).slice(1, -1))
            expect(JSON.stringify(requests[1]?.messages)).toContain(existingDesign.title)
            expect(JSON.stringify(requests[2]?.messages)).toContain('uav.patrol')
            expect(JSON.stringify(requests[4]?.messages)).toContain('复核后分派维修工单')
            expect(events.filter(event => event.type === 'tool.completed').map(event => [event.toolUseId, event.isError]))
              .toEqual(tools.map(tool => [tool.id, false]))
            expect(result.data).toBeUndefined()
            expect(result.files).toEqual([{ path: designPath, name: 'app-design.json', mimeType: 'application/json' }])
            expect(parseAppDesign(JSON.parse(readFileSync(designPath, 'utf8')))).toEqual(updatedDesign)
            expect(readDiagramSkillRestrictions(domainKnowledgeDir)).toEqual({})
          } else {
            expect(result.referenceFiles).toEqual([])
            expect(result.data).toEqual(action)
            expect(initialPrompt).toContain('host-action.edit-skill')
            expect(readHostActionResult(result.data, allowedHostActions)).toEqual(project ? undefined : action)
          }
        }
      } finally {
        await session?.dispose()
        server.close()
      }
    },
  )

  it.each(['create', 'replace', 'disjoint-edit', 'overlapping-edit'] as const)(
    'protects a shared project diagram after another session saves first (%s)',
    async scenario => {
      const root = realpathSync(makeTempDir('e2e-shared-diagram-'))
      const workspace = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspace)
      mkdirSync(homeDir)
      const path = join(workspace, 'app-design.json')
      const baseline = mockAppDesign
      if (scenario !== 'create') writeFileSync(path, JSON.stringify(baseline))

      const bDesign = structuredClone(baseline)
      const bNode = scenario === 'overlapping-edit' ? 'complete' : 'end'
      bDesign.workflow.nodes.find(node => node.id === bNode)!.data.label =
        scenario === 'overlapping-edit' ? '是否需要人工复核？' : '上报派单结果并通知申请人'
      const withReviewBranch = (source: typeof baseline) => {
        const design = structuredClone(source)
        design.workflow.nodes.push({
          id: 'review', position: { x: 440, y: 330 }, data: { kind: 'task', label: '人工复检' },
        })
        design.workflow.edges.push(
          { id: 'review-needed', source: 'complete', target: 'review', label: '需要复检' },
          { id: 'review-dispatch', source: 'review', target: 'dispatch' },
        )
        return design
      }
      const aDesign = withReviewBranch(baseline)
      const merged = withReviewBranch(bDesign)
      const read = (id: string) => ({ id, name: 'Read', input: { file_path: path } })
      const skillsDir = join(process.cwd(), 'examples', 'electron', 'skills')
      const examples = join(skillsDir, APP_DESIGN_SKILL, 'references', 'authoring.md')
      const drawingSkill = { name: APP_DESIGN_SKILL, args: JSON.stringify({ designPath: path }) }
      const readExamples = { id: 'a-read-examples', name: 'Read', input: { file_path: examples } }
      const write = (id: string, design: typeof baseline) => ({
        id, name: 'Write', input: { file_path: path, content: JSON.stringify(design) },
      })
      const submit = (id: string) => ({ id, name: 'submit_result', input: { files: [{ path }] } })
      const confirm = {
        id: 'confirm-a-replacement', name: 'AskUserQuestion', input: { questions: [{
          header: '替换当前图', question: '是否用新增复检分支的候选图替换当前报修派单应用图？',
          multiSelect: false,
          options: [
            { label: '替换此版本', description: '按刚才看到的版本进行整图替换' },
            { label: '保留当前图', description: '放弃本次替换' },
          ],
        }] },
      }
      const staleWrite = write('a-stale-write', aDesign)
      const aTools = [
        read('a-read-baseline'), ...(scenario === 'replace' ? [readExamples, confirm] : []), staleWrite, read('a-read-latest'),
        ...(scenario === 'disjoint-edit' ? [write('a-rebased-write', merged), read('a-verify'), submit('a-submit')] : []),
      ]
      const bTools = [read('b-read-baseline'), write('b-write', bDesign), read('b-verify'), submit('b-submit')]
      let releaseWrite!: () => void
      // B lands a save after A reads (and, for replacement, confirms), but before A attempts its write.
      const bSaved = new Promise<void>(resolve => { releaseWrite = resolve })
      let aCalls = 0
      let bCalls = 0
      let aInitialPrompt = ''
      const server = createServer(async (req, res) => {
        const side = /^\/([ab])\/v1\/messages/.exec(req.url ?? '')?.[1]
        if (req.method !== 'POST' || !side) {
          res.writeHead(404).end()
          return
        }
        const body = await readJsonBody(req)
        if (side === 'a' && aCalls === 0) aInitialPrompt = JSON.stringify(body.messages)
        const tool = side === 'a' ? aTools[aCalls++] : bTools[bCalls++]
        if (tool === staleWrite) await bSaved
        if (tool) sendAnthropicSseToolUse(res, [tool])
        else sendAnthropicSseText(res, '处理完成。')
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      const open = (side: 'a' | 'b', events: AgentEvent[]) => SessionOwner.create({
        workspaceRoot: workspace, persistence: 'disabled',
        skillsDirs: [skillsDir],
        model: {
          protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${port}/${side}`, model: 'deepseek-chat',
          apiKey: 'e2e-local', maxContextTokens: 64000, maxOutputTokens: 8192,
        },
        onEvent: event => events.push(event),
      }, { homeDir, runtimePath: HOST_RUNTIME })
      const aEvents: AgentEvent[] = []
      const bEvents: AgentEvent[] = []
      let a: AgentSession | undefined
      let b: AgentSession | undefined
      try {
        a = await open('a', aEvents)
        b = await open('b', bEvents)
        expect(a.sessionId).not.toEqual(b.sessionId)
        const aText = scenario === 'create' ? '新建报修派单图'
          : scenario === 'replace' ? '用带复检分支的版本替换整张图' : '给完整性检查增加复检分支'
        await a.send({ text: aText, skill: drawingSkill })
        const aRead = await waitForEvent(aEvents, event => event.type === 'tool.completed' && event.toolUseId === 'a-read-baseline')
        expect(aRead).toMatchObject({ isError: scenario === 'create' })
        if (scenario === 'replace') {
          const request = await waitForEvent(aEvents, event => event.type === 'interaction.requested')
          expect(aInitialPrompt).toContain('references/authoring.md')
          expect(aEvents).toContainEqual(expect.objectContaining({
            type: 'tool.completed', toolUseId: readExamples.id, isError: false,
          }))
          if (request.type !== 'interaction.requested' || request.interaction.kind !== 'question') {
            throw new Error('Expected confirmation of the replacement baseline')
          }
          const { interactionId, questions } = request.interaction
          await expect(a.respond({ interactionId, kind: 'question', answers: { [questions[0].id]: '替换此版本' } }))
            .resolves.toMatchObject({ status: 'applied' })
        }
        const bResult = await b.run({
          text: scenario === 'create' ? '新建维修工单图' : '保存我对现有图的修改', skill: drawingSkill,
        })
        expect(bResult).toMatchObject({ status: 'completed', files: [{ path }] })
        expect(bEvents).toContainEqual(expect.objectContaining({
          type: 'tool.completed', toolUseId: 'b-read-baseline', isError: scenario === 'create',
        }))
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(bDesign)
        releaseWrite()

        const aResult = await waitForEvent(aEvents, event => event.type === 'run.completed')
        expect(aEvents).toContainEqual(expect.objectContaining({
          type: 'tool.completed', toolUseId: 'a-stale-write', isError: true,
        }))
        expect(aEvents).toContainEqual(expect.objectContaining({
          type: 'tool.completed', toolUseId: 'a-read-latest', isError: false,
        }))
        const rebased = scenario === 'disjoint-edit'
        expect(aResult).toMatchObject({ result: { status: 'completed', files: rebased ? [{ path }] : [] } })
        expect(aEvents.filter(event => event.type === 'tool.completed' && event.toolName === 'Write')).toHaveLength(rebased ? 2 : 1)
        expect(parseAppDesign(JSON.parse(readFileSync(path, 'utf8')))).toEqual(rebased ? merged : bDesign)
      } finally {
        releaseWrite()
        await Promise.allSettled([a?.dispose(), b?.dispose()])
        server.close()
      }
    },
  )

  it('completes tool loop, domain knowledge read, submit_result, symlink rejection, and zero JSONL persistence', async () => {
    const root = makeTempDir('e2e-main-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    const outsideDir = join(root, 'outside')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    writeFileSync(join(dkDir, 'README.md'), '# Robotics Spec\nSee `protocol.md` for frame rules.')
    writeFileSync(join(dkDir, 'protocol.md'), '# Frame Protocol\nUse magic header 0xAA55.')
    const secretPath = join(outsideDir, 'secret.txt')
    writeFileSync(secretPath, 'TOP_SECRET_OUTSIDE_FILE')
    createDirectoryLink(outsideDir, join(dkDir, 'escape'))

    const capturedRequests: Array<{ url: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }> = []
    let turnCall = 0

    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        const body = await readJsonBody(req)
        capturedRequests.push({ url: req.url, headers: req.headers, body })
        turnCall++
        if (turnCall === 1) {
          // 1st model call: read domain doc + attempt symlink escape + write workspace artifact
          sendAnthropicSseToolUse(res, [
            { id: 'tu_read_ok', name: 'Read', input: { file_path: join(dkDir, 'protocol.md') } },
            { id: 'tu_read_esc', name: 'Read', input: { file_path: join(dkDir, 'escape', 'secret.txt') } },
            { id: 'tu_write_ok', name: 'Write', input: { file_path: join(workspace, 'out.json'), content: '{"header":"0xAA55"}' } },
          ])
        } else if (turnCall === 2) {
          // 2nd model call: submit_result
          sendAnthropicSseToolUse(res, [
            {
              id: 'tu_submit',
              name: 'submit_result',
              input: { data: { header: '0xAA55' }, files: [{ path: 'out.json' }] },
            },
          ])
        } else {
          sendAnthropicSseText(res, 'All verified and submitted.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      instructions: 'Always follow robotics spec.',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-secret-memory-only',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 30000,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const { runId } = await session.send({ text: 'Generate out.json following the domain protocol.' })
      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(completed.type).toBe('run.completed')

      // Verify sanitized outbound request
      expect(capturedRequests.length).toBeGreaterThanOrEqual(3)
      const firstReq = capturedRequests[0]!
      expect(firstReq.url).toMatch(/^\/anthropic\/v1\/messages/)
      expect(firstReq.headers['x-api-key']).toBe('sk-e2e-secret-memory-only')
      expect(firstReq.headers['authorization']).toBe('Bearer sk-e2e-secret-memory-only')
      expect(firstReq.body.model).toBe('deepseek-chat')
      expect(firstReq.body.max_tokens).toBeLessThanOrEqual(8192)
      expect(firstReq.body).not.toHaveProperty('thinking')
      expect(firstReq.body).not.toHaveProperty('session_id')

      const toolNames = ((firstReq.body.tools as Array<{ name: string }>) ?? []).map((t) => t.name).sort()
      expect(toolNames).toEqual([
        'AskUserQuestion',
        ...(process.platform === 'win32' ? [] : ['Bash']),
        'Edit',
        'Glob',
        'Grep',
        'Read',
        'Write',
        'submit_result',
      ])
      const bashTool = (firstReq.body.tools as Array<{ name: string; input_schema?: { properties?: Record<string, unknown> } }>).find(
        (t) => t.name === 'Bash',
      )
      if (process.platform !== 'win32') {
        expect(bashTool?.input_schema?.properties).not.toHaveProperty('run_in_background')
      }

      // Verify symlink escape was blocked and never leaked outside content
      const escapeCompleted = events.find(
        (e) => e.type === 'tool.completed' && e.toolUseId === 'tu_read_esc',
      )
      expect(escapeCompleted?.type === 'tool.completed' && escapeCompleted.isError).toBe(true)
      const secondReqStr = JSON.stringify(capturedRequests[1]!.body)
      expect(secondReqStr).not.toContain('TOP_SECRET_OUTSIDE_FILE')

      // Verify no approval prompt was triggered for workspace Write or dkDir Read
      expect(events.some((e) => e.type === 'interaction.requested')).toBe(false)

      // Verify RunResult
      if (completed.type === 'run.completed') {
        expect(completed.result.runId).toBe(runId)
        expect(completed.result.status).toBe('completed')
        expect(completed.result.text).toBe('All verified and submitted.')
        expect(completed.result.data).toEqual({ header: '0xAA55' })
        expect(completed.result.files).toHaveLength(1)
        expect(completed.result.files[0]!.name).toBe('out.json')
        expect(completed.result.referenceFiles).toHaveLength(1)
        expect(completed.result.referenceFiles[0]).toMatch(/protocol\.md$/)
      }

      // Verify no conversation journal or session artifacts were created under homeDir/.loom
      const allHomeFiles = listFilesRecursive(homeDir).map((f) => f.replaceAll('\\', '/'))
      expect(allHomeFiles.filter((f) => f.includes('/projects/') && f.endsWith('.jsonl'))).toEqual([])
      expect(allHomeFiles.filter((f) => f.includes('/agent-sdk/locks/') || f.includes('/agent-sdk/artifacts/'))).toEqual([])
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('fails closed when SSE stream closes after partial block without message_stop', async () => {
    const root = makeTempDir('e2e-sse-eof-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        writeSseEvent(res, 'message_start', {
          type: 'message_start',
          message: {
            id: 'msg_trunc',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'deepseek-chat',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        })
        writeSseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        writeSseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Truncated half answer' },
        })
        writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        // Intentionally end HTTP stream cleanly WITHOUT message_delta / message_stop!
        res.end()
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-secret-eof',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 10000,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      await session.send({ text: 'Trigger premature SSE close' })
      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(completed.type).toBe('run.completed')
      if (completed.type === 'run.completed') {
        expect(completed.result.status).toBe('failed')
        expect(completed.result.error?.code).toBe('stream_interrupted')
      }
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it.each([true, false])('returns a business submission error, then corrects it or cancels the change (%s)', async (correct) => {
    const workspace = makeTempDir('e2e-submit-validation-')
    const correction = { mustVisit: { nodeId: 'record' } }
    const attempts: { runId: string; data: unknown }[] = []
    const requests: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      requests.push(await readJsonBody(req))
      if (requests.length === 1 || (correct && requests.length === 2)) {
        const data = requests.length === 1 ? { mustVisit: { viaNodeIds: ['record'] } } : correction
        sendAnthropicSseToolUse(res, [{ id: 'submit-' + requests.length, name: 'submit_result', input: { data } }])
      } else if (!correct && requests.length === 2) {
        sendAnthropicSseToolUse(res, [{ id: 'confirm-cancel', name: 'AskUserQuestion', input: { questions: [{
          header: '修改记录', question: '保留记录步骤，还是取消这次变更？',
          options: [{ label: '保留记录', description: '修复记录步骤' }, { label: '取消本次变更', description: '停止本轮修改' }],
        }] } }])
      } else {
        sendAnthropicSseText(res, correct ? '双图已提交。' : '已取消本次变更。')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    let session: AgentSession | undefined
    let answer: Promise<unknown> | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot: workspace, persistence: 'disabled',
        model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
          model: 'deepseek-chat', apiKey: 'sk-e2e-validation', maxContextTokens: 64000, maxOutputTokens: 8192 },
        validateSubmittedResult: ({ runId, data }) => {
          attempts.push({ runId, data })
          return attempts.length === 1 ? { ok: false, error: 'mustVisit.viaNodeIds 未定义，请改用 nodeId' } : { ok: true }
        },
        onEvent: (event) => {
          if (event.type === 'interaction.requested' && event.interaction.kind === 'question') {
            const { interactionId, questions } = event.interaction
            answer = session!.respond({ kind: 'question', interactionId, answers: { [questions[0].id]: '取消本次变更' } })
          }
        },
      }, { homeDir: workspace, runtimePath: HOST_RUNTIME })
      const result = await session.run({ text: '生成结构化巡检图' })
      await answer
      expect(result.status).toBe('completed')
      expect(result.data).toEqual(correct ? correction : undefined)
      expect(result.files).toEqual([])
      expect(attempts).toEqual([
        { runId: result.runId, data: { mustVisit: { viaNodeIds: ['record'] } } },
        ...(correct ? [{ runId: result.runId, data: correction }] : []),
      ])
      expect(JSON.stringify(requests[1]?.messages)).toContain('mustVisit.viaNodeIds 未定义')
      if (!correct) expect(result.text).toContain('已取消本次变更')
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it('cancels a run promptly while its submitted result validator is waiting', async () => {
    const workspace = makeTempDir('e2e-submit-cancel-')
    const server = createServer(async (req, res) => {
      await readJsonBody(req)
      sendAnthropicSseToolUse(res, [{ id: 'submit-cancel', name: 'submit_result', input: { data: { design: true } } }])
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    let session: AgentSession | undefined
    try {
      let entered!: (signal: AbortSignal) => void
      const validating = new Promise<AbortSignal>(resolve => { entered = resolve })
      session = await SessionOwner.create({
        workspaceRoot: workspace,
        persistence: 'disabled',
        model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
          model: 'deepseek-chat', apiKey: 'sk-e2e-validation', maxContextTokens: 64000, maxOutputTokens: 8192 },
        validateSubmittedResult: ({ signal }) => {
          entered(signal)
          return new Promise(resolve => {
            signal.addEventListener('abort', () => resolve({ ok: false, error: 'cancelled' }), { once: true })
          })
        },
        onEvent: () => {},
      }, { homeDir: workspace, runtimePath: HOST_RUNTIME, cancelSettleTimeoutMs: 2000 })
      const running = session.run({ text: '生成结构化巡检图' })
      const signal = await validating
      expect(await session.cancel()).toEqual({ confirmed: true })
      expect(signal.aborted).toBe(true)
      expect(await running).toMatchObject({ status: 'cancelled' })
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it('handles tool approval, AskUserQuestion, submit_result retry recovery, and race-free ready event', async () => {
    const root = makeTempDir('e2e-interact-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(join(workspace, 'report.txt'), 'ok')
    const approvalFile = join(homeDir, 'approval.txt')
    writeFileSync(approvalFile, 'Outside the workspace')

    const capturedInteractiveRequests: Record<string, unknown>[] = []
    let turnCall = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedInteractiveRequests.push(await readJsonBody(req))
        turnCall++
        if (turnCall === 1) {
          sendAnthropicSseToolUse(res, [
            process.platform === 'win32'
              ? { id: 'tu_approval', name: 'Read', input: { file_path: approvalFile } }
              : { id: 'tu_approval', name: 'Bash', input: { command: 'node -e "process.stdout.write(\'ok\')"' } },
          ])
        } else if (turnCall === 2) {
          sendAnthropicSseToolUse(res, [
            {
              id: 'tu_ask',
              name: 'AskUserQuestion',
              input: {
                questions: [
                  {
                    question: 'Which report formats?',
                    header: 'Formats',
                    options: [
                      { label: 'JSON', description: 'Structured report' },
                      { label: 'Text', description: 'Readable report' },
                    ],
                    multiSelect: true,
                  },
                ],
              },
            },
          ])
        } else if (turnCall === 3) {
          // 1st submit_result intentionally fails because missing.txt does not exist
          sendAnthropicSseToolUse(res, [
            { id: 'tu_sub_fail', name: 'submit_result', input: { files: [{ path: 'missing.txt' }] } },
          ])
        } else if (turnCall === 4) {
          // 2nd submit_result recovers with existing file
          sendAnthropicSseToolUse(res, [
            { id: 'tu_sub_ok', name: 'submit_result', input: { data: { confirmed: true }, files: [{ path: 'report.txt' }] } },
          ])
        } else {
          sendAnthropicSseText(res, 'Interaction and recovery completed.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    let assignedSession: AgentSession | undefined
    let readyCallbackSawAssignedSession = false

    assignedSession = await SessionOwner.create({
      workspaceRoot: workspace,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-interact',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.type === 'session.state' && ev.state === 'ready') {
          readyCallbackSawAssignedSession = assignedSession !== undefined && assignedSession.getState().lifecycle === 'ready'
        }
      },
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      await assignedSession.send({ text: 'Run interactive workflow' })

      const approvalRequest = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'approval',
        15000,
      )
      if (approvalRequest.type === 'interaction.requested') {
        const receipt = await assignedSession.respond({
          interactionId: approvalRequest.interaction.interactionId,
          kind: 'approval',
          decision: 'allow',
        })
        expect(receipt.status).toBe('applied')
      }

      const askReq = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'question',
        15000,
      )
      if (askReq.type === 'interaction.requested' && askReq.interaction.kind === 'question') {
        const questionId = askReq.interaction.questions[0]!.id
        const receipt = await assignedSession.respond({
          interactionId: askReq.interaction.interactionId,
          kind: 'question',
          answers: { [questionId]: ['JSON', 'Text'] },
        })
        expect(receipt.status).toBe('applied')
      }

      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(readyCallbackSawAssignedSession).toBe(true)
      expect(JSON.stringify(capturedInteractiveRequests[2])).toContain('JSON, Text')
      expect(events.find(event => event.type === 'tool.completed' && event.toolUseId === 'tu_ask'))
        .toMatchObject({ isError: false })
      expect(completed.type).toBe('run.completed')
      if (completed.type === 'run.completed') {
        expect(completed.result.status).toBe('completed')
        expect(completed.result.data).toEqual({ confirmed: true })
        expect(completed.result.files.map((f) => f.name)).toEqual(['report.txt'])
      }
    } finally {
      await assignedSession.dispose()
      server.close()
    }
  })

  it('recovers once when model ends with empty end_turn after a domain knowledge Grep miss', async () => {
    const root = makeTempDir('e2e-empty-recover-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 机器人知识库\n包含通信协议文档。')
    writeFileSync(join(dkDir, 'protocol.md'), '---\ntitle: 帧格式规范\nkeywords: [帧头, 校验]\n---\n仅定义帧头。')

    const capturedBodies: Record<string, unknown>[] = []
    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        callCount++
        if (callCount === 1) {
          // Even when step 1 emitted preamble text before calling Grep, an empty final response must still recover.
          sendAnthropicSseTextAndToolUse(res, '正在检索知识库。', [
            { id: 'tu_grep_miss', name: 'Grep', input: { pattern: 'NON_EXISTENT_SPEC_TOKEN_XYZ', path: dkDir } },
          ])
        } else if (callCount === 2) {
          sendAnthropicSseEmptyEndTurn(res, 'msg_empty_after_miss')
        } else {
          sendAnthropicSseText(res, '知识库中未查到该配置，以下基于通用知识提供参考。')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-empty-recover',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: '查询不存在的规范参数' })
      expect(result.status).toBe('completed')
      expect(result.text).toBe('知识库中未查到该配置，以下基于通用知识提供参考。')
      expect(callCount).toBe(3)
      expect(
        events.some(
          (e) => e.type === 'run.phase' && e.phase === 'recovering_output' && e.detail?.attempt === 1 && e.detail?.maxAttempts === 1,
        ),
      ).toBe(true)
      // Recovery prompt must be merged cleanly into the trailing user turn without injecting an empty assistant message.
      const thirdMessages = (capturedBodies[2]?.messages as Array<{ role: string }>) ?? []
      expect(thirdMessages.at(-1)?.role).toBe('user')
      expect(JSON.stringify(thirdMessages.at(-1))).toContain('without any visible text')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('fails closed with stream_interrupted when empty response persists after recovery and keeps session healthy', async () => {
    const root = makeTempDir('e2e-empty-fail-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        callCount++
        if (callCount === 1) {
          // Whitespace-only text block triggers recovery + tombstone discard
          sendAnthropicSseText(res, '   \n')
        } else if (callCount === 2) {
          // Thinking-only response after recovery exhausts budget and fails closed
          sendAnthropicSseThinkingOnlyEndTurn(res, 'Silent internal thought only.')
        } else {
          sendAnthropicSseText(res, 'Recovered cleanly on follow-up turn.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-empty-fail',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const failed = await session.run({ text: 'Trigger persistent empty response' })
      expect(failed.status).toBe('failed')
      expect(failed.error?.code).toBe('stream_interrupted')
      expect(callCount).toBe(2)
      expect(events.some((e) => e.type === 'message.discarded' && e.reason === 'stream_retry')).toBe(true)

      // Next turn on the same session remains clean and succeeds without poisoned empty assistant messages.
      const followUp = await session.run({ text: 'Follow up question' })
      expect(followUp.status).toBe('completed')
      expect(followUp.text).toBe('Recovered cleanly on follow-up turn.')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('exempts legitimate empty end_turn immediately following a valid submit_result batch', async () => {
    const root = makeTempDir('e2e-submit-empty-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        callCount++
        if (callCount === 1) {
          sendAnthropicSseToolUse(res, [
            { id: 'tu_submit_only', name: 'submit_result', input: { data: { kind: 'host-action.create-project' } } },
          ])
        } else {
          sendAnthropicSseEmptyEndTurn(res, 'msg_after_submit')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-submit-empty',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: 'Submit action only' })
      expect(result.status).toBe('completed')
      expect(result.data).toEqual({ kind: 'host-action.create-project' })
      expect(callCount).toBe(2)
      expect(events.some((e) => e.type === 'run.phase' && e.phase === 'recovering_output')).toBe(false)
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('injects domain knowledge reference into system prompt without duplicating in user messages across turns and respects strict mode', async () => {
    const root = makeTempDir('e2e-dk-system-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 领域总览\n初始版本 V1。')
    writeFileSync(
      join(dkDir, 'network.md'),
      '---\ntitle: 链路中断恢复\nsummary: 断网重连与心跳超时策略\nkeywords: [断网, 重连]\n---\n# 链路\n',
    )

    const capturedBodies: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        sendAnthropicSseText(res, `Turn ${capturedBodies.length} answered.`)
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      domainKnowledgeMode: 'strict',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-dk-sys',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const turn1 = await session.run({ text: '第一轮问题' })
      expect(turn1.status).toBe('completed')

      // Update disk content between turns and verify live refresh with O(1) system injection
      writeFileSync(join(dkDir, 'README.md'), '# 领域总览\n更新版本 V2。')
      const turn2 = await session.run({ text: '第二轮问题' })
      expect(turn2.status).toBe('completed')

      expect(capturedBodies).toHaveLength(2)
      const sys1 = JSON.stringify(capturedBodies[0]?.system ?? '')
      const sys2 = JSON.stringify(capturedBodies[1]?.system ?? '')
      const msg1 = JSON.stringify(capturedBodies[0]?.messages ?? [])
      const msg2 = JSON.stringify(capturedBodies[1]?.messages ?? [])

      expect(sys1).toContain('<domain_knowledge_reference>')
      expect(sys1).toContain('network.md | 链路中断恢复 — 断网重连与心跳超时策略 [断网, 重连]')
      expect(sys1).toContain('Miss handling (strict mode)')
      expect(sys1).toContain('初始版本 V1')
      expect(msg1).not.toContain('<domain_knowledge_reference>')

      expect(sys2).toContain('更新版本 V2')
      expect(sys2).not.toContain('初始版本 V1')
      expect(sys2.match(/<domain_knowledge_reference>/g)).toHaveLength(1)
      expect(msg2).not.toContain('<domain_knowledge_reference>')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('preserves default temperature, places tail language policy after host instructions, and keeps language-preserving empty-response recovery', async () => {
    const root = makeTempDir('e2e-dp-lang-temp-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 行业资料\n用于验证系统提示词顺序。')

    const capturedBodies: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        if (capturedBodies.length === 1) {
          sendAnthropicSseEmptyEndTurn(res, 'msg_empty_lang')
        } else {
          sendAnthropicSseText(res, '好的，研发同事，已经为您处理完成。')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const hostInstructions = '请始终使用简体中文回复，并称呼用户为研发同事。'
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      instructions: hostInstructions,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-flash',
        apiKey: 'sk-e2e-dp-lang',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: '请帮我总结一下当前资料' })
      expect(result.status).toBe('completed')
      expect(result.text).toContain('已经为您处理完成')
      expect(capturedBodies).toHaveLength(2)

      for (const body of capturedBodies) {
        expect(body.temperature).toBe(1)
      }

      const systemBlocks = Array.isArray(capturedBodies[0]?.system)
        ? (capturedBodies[0]!.system as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n\n')
        : String(capturedBodies[0]?.system ?? '')

      const dkIdx = systemBlocks.indexOf('## Local Domain Knowledge Policy')
      const hostIdx = systemBlocks.indexOf(hostInstructions)
      const langPolicyIdx = systemBlocks.indexOf('## Response Language Policy (Strict)')
      expect(dkIdx).toBeGreaterThanOrEqual(0)
      expect(hostIdx).toBeGreaterThan(dkIdx)
      expect(langPolicyIdx).toBeGreaterThan(hostIdx)

      const recoveryMessages = capturedBodies[1]?.messages as Array<{ role?: string; content?: unknown }>
      const lastMsgText = JSON.stringify(recoveryMessages[recoveryMessages.length - 1] ?? '')
      expect(lastMsgText).toContain('reply exclusively in Simplified Chinese')
      expect(lastMsgText).toContain('Do not respond in English')
    } finally {
      await session.dispose()
      server.close()
    }
  })
})

function listFilesRecursive(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(p))
    } else {
      out.push(p)
    }
  }
  return out
}
