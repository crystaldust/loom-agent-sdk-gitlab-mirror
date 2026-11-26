import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

interface FixtureTool {
  id: string
  name: 'Grep' | 'Glob'
  input: { pattern: string; path: string; output_mode?: 'content' }
}

interface ToolResultBlock {
  type: string
  tool_use_id?: string
  content?: string
  is_error?: boolean
}

function sendReply(res: ServerResponse, tools: FixtureTool[], requestNumber: number): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const event = (type: string, data: object = {}) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', { message: {
    id: `search-${requestNumber}`, type: 'message', role: 'assistant', content: [],
    model: 'fixture', stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  } })
  tools.forEach(({ id, name, input }, index) => {
    event('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
    event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
    event('content_block_stop', { index })
  })
  if (tools.length === 0) {
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Search complete.' } })
    event('content_block_stop', { index: 0 })
  }
  event('message_delta', { delta: { stop_reason: tools.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } })
  event('message_stop')
  res.end()
}

async function runSearchFixture(
  getTools: (workspace: string) => FixtureTool[],
  createRipgrep?: (root: string) => string,
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-search-errors-')))
  const workspace = join(root, 'workspace')
  const homeDir = join(root, 'home')
  mkdirSync(workspace)
  mkdirSync(homeDir)
  writeFileSync(join(workspace, 'sample.txt'), 'existing search result')

  const events: AgentEvent[] = []
  const toolResults = new Map<string, ToolResultBlock>()
  let requestNumber = 0
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req.setEncoding('utf8')) raw += chunk
    const { messages } = JSON.parse(raw) as { messages: Array<{ content: string | ToolResultBlock[] }> }
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue
      for (const block of message.content) {
        if (block.type === 'tool_result' && block.tool_use_id) toolResults.set(block.tool_use_id, block)
      }
    }
    requestNumber += 1
    sendReply(res, requestNumber === 1 ? getTools(workspace) : [], requestNumber)
  })

  let session: AgentSession | undefined
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Missing SSE fixture address')
    session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${address.port}`, model: 'fixture',
        apiKey: 'search-fixture-key', maxContextTokens: 64_000, maxOutputTokens: 8192, requestTimeoutMs: 5000,
      },
      onEvent: value => events.push(value),
    }, { homeDir, runtimePath: HOST_RUNTIME, ripgrepPath: createRipgrep?.(root) })
    const result = await session.run({ text: 'Run the search tool fixtures.' })
    expect(result.status).toBe('completed')
    return { toolResults, events }
  } finally {
    try {
      await session?.dispose()
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}

it('reports invalid Grep and Glob patterns as tool errors while keeping a valid miss successful', async () => {
  const marker = 'raw-fixture-marker'
  const { toolResults, events } = await runSearchFixture(workspace => [
    { name: 'Grep', id: 'invalid-regex', input: { path: workspace, pattern: `[${marker}`, output_mode: 'content' } },
    { name: 'Glob', id: 'invalid-glob', input: { path: workspace, pattern: `[${marker}` } },
    { name: 'Grep', id: 'no-match', input: { path: workspace, pattern: 'nonexistent string', output_mode: 'content' } },
  ])
  expect(toolResults.get('invalid-regex')).toMatchObject({
    is_error: true, content: expect.stringMatching(/ripgrep search failed \(exit code 2\).*regular expression/i),
  })
  expect(toolResults.get('invalid-glob')).toMatchObject({
    is_error: true, content: expect.stringMatching(/ripgrep search failed \(exit code 2\).*glob pattern/i),
  })
  expect(toolResults.get('invalid-regex')?.content).not.toContain(marker)
  expect(toolResults.get('invalid-glob')?.content).not.toContain(marker)
  expect(toolResults.get('no-match')).toMatchObject({ content: 'No matches found' })
  expect(toolResults.get('no-match')?.is_error).not.toBe(true)
  for (const toolUseId of ['invalid-regex', 'invalid-glob']) {
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', toolUseId, isError: true }))
  }
  expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', toolUseId: 'no-match', isError: false }))
})

it.skipIf(process.platform === 'win32')('reports an early ripgrep signal as a process failure', async () => {
  const { toolResults } = await runSearchFixture(workspace => [
    { name: 'Grep', id: 'broken-rg', input: { path: workspace, pattern: 'fixture', output_mode: 'content' } },
  ], root => {
    const path = join(root, 'rg-fixture')
    writeFileSync(path, '#!/bin/sh\nif [ "$2" = --version ]; then echo "ripgrep fixture"; exit 0; fi\nkill -TERM "$$"\n', { mode: 0o700 })
    return path
  })
  expect(toolResults.get('broken-rg')).toMatchObject({
    is_error: true, content: expect.stringMatching(/ripgrep search failed \(SIGTERM\)/i),
  })
})
