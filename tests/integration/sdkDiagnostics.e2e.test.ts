import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { isRetryableErrorCode, type AgentEvent, type AgentSession, type ModelTimeouts } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { HOST_RUNTIME, HOST_RUNTIME_BINARY } from '../helpers/hostRuntime.js'

const fixtureKey = 'sdk-diagnostics-fixture-only'

function frame(res: ServerResponse, type: string, data: object = {}): void {
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
}

function beginReply(res: ServerResponse, id = 'msg_fixture'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  frame(res, 'message_start', { message: {
    id, type: 'message', role: 'assistant', content: [], model: 'fixture',
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
  } })
}

function replyBlock(res: ServerResponse, index: number, block: object, delta: object): void {
  frame(res, 'content_block_start', { index, content_block: block })
  frame(res, 'content_block_delta', { index, delta })
  frame(res, 'content_block_stop', { index })
}

function reply(res: ServerResponse, text: string, opts?: { toolPath: string; toolUseId?: string } | { partial: true } | { keepOpen: true }): void {
  const toolPath = opts && 'toolPath' in opts ? opts.toolPath : undefined
  const toolUseId = opts && 'toolPath' in opts ? opts.toolUseId ?? 'grep_fixture' : undefined
  beginReply(res)
  frame(res, 'content_block_start', { index: 0, content_block: toolPath
    ? { type: 'tool_use', id: toolUseId, name: 'Grep', input: {} }
    : { type: 'text', text: '' } })
  frame(res, 'content_block_delta', { index: 0, delta: toolPath
    ? { type: 'input_json_delta', partial_json: JSON.stringify({ pattern: 'match fixture', path: toolPath, output_mode: 'content' }) }
    : { type: 'text_delta', text } })
  if (opts && 'partial' in opts) return
  frame(res, 'content_block_stop', { index: 0 })
  frame(res, 'message_delta', { delta: { stop_reason: toolPath ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  frame(res, 'message_stop')
  if (!opts || !('keepOpen' in opts)) res.end()
}

function replyWithTools(res: ServerResponse, tools: Array<{ name: string; id: string; input: object }>): void {
  beginReply(res)
  tools.forEach(({ name, id, input }, index) => {
    frame(res, 'content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
    frame(res, 'content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
    frame(res, 'content_block_stop', { index })
  })
  frame(res, 'message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 1 } })
  frame(res, 'message_stop')
  res.end()
}

interface RequestBody {
  stream: boolean
  thinking?: unknown
  messages: Array<{ content: string | Array<{ type: string; text?: string; content?: string; is_error?: boolean }> }>
}

interface InterruptedRequest {
  previousUserRequest: string
  completedTools: Array<{ toolUseId: string; name: string }>
  requestTruncated?: true
}

function readInterruptedRequests(body: RequestBody | undefined): InterruptedRequest[] {
  const evidence = body?.messages
    .flatMap(({ content }) => typeof content === 'string' ? [content] : content.map(block => block.text ?? ''))
    .flatMap(text => text.split('\n'))
    .find(line => line.startsWith('{') && line.includes('"interruptedRequests":'))
  if (!evidence) throw new Error('Model request did not contain interrupted request evidence')
  return (JSON.parse(evidence) as { interruptedRequests: InterruptedRequest[] }).interruptedRequests
}

async function withRuntimeFixture(
  options: { missingRipgrep?: boolean; requestTimeoutMs?: number; timeouts?: ModelTimeouts; thinking?: boolean },
  respond: (request: { body: RequestBody; res: ServerResponse; socket: Socket; workspace: string }) => void,
  check: (session: AgentSession, events: AgentEvent[], requests: RequestBody[]) => Promise<void>,
  observe?: (event: AgentEvent) => void,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'sdk-diagnostics-'))
  const workspace = join(root, 'workspace')
  const homeDir = join(root, 'home')
  mkdirSync(workspace)
  mkdirSync(homeDir)
  writeFileSync(join(workspace, 'sample.txt'), 'match fixture')
  const runtimePath = options.missingRipgrep ? join(root, HOST_RUNTIME_BINARY) : HOST_RUNTIME
  if (options.missingRipgrep) copyFileSync(HOST_RUNTIME, runtimePath)
  const requests: RequestBody[] = []
  const events: AgentEvent[] = []
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
        res.writeHead(404).end()
        return
      }
      let input = ''
      for await (const chunk of req.setEncoding('utf8')) input += chunk
      const body = JSON.parse(input) as RequestBody
      requests.push(body)
      respond({ body, res, socket: req.socket, workspace })
    })().catch(() => res.destroy())
  })

  let session: AgentSession | undefined
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture address')
    session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${address.port}/anthropic`, model: 'fixture',
        apiKey: fixtureKey, maxContextTokens: 64_000, maxOutputTokens: 8192,
        requestTimeoutMs: options.requestTimeoutMs ?? 5000,
        timeouts: options.timeouts,
        thinking: options.thinking,
      },
      onEvent(event) {
        events.push(event)
        observe?.(event)
      },
    }, { homeDir, runtimePath })
    await check(session, events, requests)
    for (const body of requests) {
      expect(body.stream).toBe(true)
      if (options.thinking) expect(body.thinking).toEqual({ type: 'enabled' })
      else expect(body).not.toHaveProperty('thinking')
    }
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

it.each(['model_timeout', 'stream_interrupted'] as const)('carries completed tools into the next live turn after %s', async code => {
  let count = 0
  const previousUserRequest = 'Find the fixture match and then report the next step.'
  await withRuntimeFixture({ timeouts: { streamIdleMs: 300 } }, ({ res, workspace }) => {
    count += 1
    if (count === 1) return reply(res, '', { toolPath: workspace })
    if (count === 3) return reply(res, '', { toolPath: workspace, toolUseId: 'grep_second_step' })
    if (count === 2 || count === 4) {
      reply(res, 'Partial output to discard.', { partial: true })
      if (code === 'stream_interrupted') res.end()
      return
    }
    reply(res, count === 5 ? 'Continued from completed searches.' : 'Separate task.')
  }, async (session, events, requests) => {
    await expect(session.run({ text: previousUserRequest })).resolves.toMatchObject({ status: 'failed', error: { code } })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'tool.completed', toolUseId: 'grep_fixture', isError: false,
    }))
    expect(session.getState().lifecycle).toBe('ready')

    await expect(session.run({ text: '继续' })).resolves.toMatchObject({ status: 'failed', error: { code } })
    const followUp = JSON.stringify(requests[2]?.messages)
    expect(followUp).toContain(previousUserRequest)
    expect(followUp).toContain('grep_fixture')
    expect(followUp).toContain('Grep')
    expect(followUp).toContain('继续')
    expect(followUp).not.toContain('Partial output to discard.')
    expect(requests[2]?.messages.some(message =>
      Array.isArray(message.content) && message.content.some(block => block.type === 'tool_result'),
    )).toBe(false)

    await expect(session.run({ text: '继续' })).resolves.toMatchObject({ status: 'completed' })
    const secondFollowUp = JSON.stringify(requests[4]?.messages)
    expect(secondFollowUp).toContain(previousUserRequest)
    expect(secondFollowUp).toContain('grep_fixture')
    expect(secondFollowUp).toContain('grep_second_step')

    await expect(session.run({ text: 'Separate task.' })).resolves.toMatchObject({ status: 'completed' })
    expect(JSON.stringify(requests[5]?.messages)).not.toContain(previousUserRequest)
  })
})

it('keeps newer user restrictions after a continuation times out before executing any tool', async () => {
  let count = 0
  const originalRequest = '先搜索匹配项，然后将结果写入输出文件。'
  const followUpStart = '继续上一个任务。'
  const readOnlyConstraint = '第二步只读验证，不得写入。'
  const restriction = `${followUpStart}${'补充背景信息。'.repeat(250)}${readOnlyConstraint}`
  const timeout = { status: 'failed', error: { code: 'model_timeout' } }

  await withRuntimeFixture({ timeouts: { streamIdleMs: 300 } }, ({ res, workspace }) => {
    count += 1
    if (count === 1) return reply(res, '', { toolPath: workspace, toolUseId: 'initial_search' })
    if (count === 4) return reply(res, '', { toolPath: workspace, toolUseId: 'read_only_check' })
    if (count === 2 || count === 3 || count === 5) return reply(res, 'Partial output.', { partial: true })
    reply(res, 'Read-only verification complete.')
  }, async (session, events, requests) => {
    await expect(session.run({ text: originalRequest })).resolves.toMatchObject(timeout)
    await expect(session.run({ text: restriction })).resolves.toMatchObject(timeout)
    expect(JSON.stringify(requests[2]?.messages)).toContain(restriction)
    expect(events.filter(event => event.type === 'tool.completed')).toEqual([
      expect.objectContaining({ toolUseId: 'initial_search', isError: false }),
    ])

    await expect(session.run({ text: '继续' })).resolves.toMatchObject(timeout)
    const afterRestriction = readInterruptedRequests(requests[3])
    expect(afterRestriction).toMatchObject([
      { previousUserRequest: originalRequest, completedTools: [{ toolUseId: 'initial_search' }] },
      { previousUserRequest: expect.stringContaining(readOnlyConstraint), completedTools: [], requestTruncated: true },
    ])
    expect(afterRestriction[1]?.previousUserRequest.startsWith(followUpStart)).toBe(true)

    await expect(session.run({ text: '继续' })).resolves.toMatchObject({ status: 'completed' })
    expect(readInterruptedRequests(requests[5])).toMatchObject([
      { previousUserRequest: originalRequest, completedTools: [{ toolUseId: 'initial_search' }] },
      { previousUserRequest: expect.stringContaining(readOnlyConstraint), completedTools: [{ toolUseId: 'read_only_check' }], requestTruncated: true },
    ])
  })
})

it('keeps completed tools attributable to their own interrupted tasks', async () => {
  let count = 0
  const oldTask = '搜索并标记独立任务 A。'
  const newTask = '开始一个新任务，先搜索并标记独立任务 B。'
  const timeout = { status: 'failed', error: { code: 'model_timeout' } }

  await withRuntimeFixture({ timeouts: { streamIdleMs: 300 } }, ({ res, workspace }) => {
    count += 1
    if (count === 1) return reply(res, '', { toolPath: workspace, toolUseId: 'task_a_search' })
    if (count === 3) return reply(res, '', { toolPath: workspace, toolUseId: 'task_b_search' })
    if (count === 2 || count === 4) return reply(res, 'Partial output.', { partial: true })
    reply(res, 'Task B complete.')
  }, async (session, events, requests) => {
    await expect(session.run({ text: oldTask })).resolves.toMatchObject(timeout)
    await expect(session.run({ text: newTask })).resolves.toMatchObject(timeout)
    expect(events.filter(event => event.type === 'tool.completed')).toEqual([
      expect.objectContaining({ toolUseId: 'task_a_search', isError: false }),
      expect.objectContaining({ toolUseId: 'task_b_search', isError: false }),
    ])

    await expect(session.run({ text: '继续' })).resolves.toMatchObject({ status: 'completed' })
    expect(readInterruptedRequests(requests[4])).toMatchObject([
      { previousUserRequest: oldTask, completedTools: [{ toolUseId: 'task_a_search' }] },
      { previousUserRequest: newTask, completedTools: [{ toolUseId: 'task_b_search' }] },
    ])
  })
})

it('reserves evidence for the newest interrupted task when older writes fill the budget', async () => {
  let count = 0
  const oldTask = 'Write the files for task A.'
  const newTask = 'Perform independent searches for task B.'
  const timeout = { status: 'failed', error: { code: 'model_timeout' } }
  const searchIds = ['task_b_search_0', 'task_b_search_1', 'task_b_search_2', 'task_b_search_3']

  await withRuntimeFixture({ timeouts: { streamIdleMs: 300 } }, ({ res, workspace }) => {
    count += 1
    if (count === 1) return replyWithTools(res, Array.from({ length: 12 }, (_, index) => ({
      name: 'Write', id: `task_a_write_${index}`, input: { file_path: join(workspace, `task-a-${index}.txt`), content: 'task A' },
    })))
    if (count === 3) return replyWithTools(res, searchIds.map(id => ({
      name: 'Grep', id, input: { pattern: 'match fixture', path: workspace, output_mode: 'content' },
    })))
    if (count === 2 || count === 4) return reply(res, 'Partial output.', { partial: true })
    reply(res, 'Task B complete.')
  }, async (session, events, requests) => {
    await expect(session.run({ text: oldTask })).resolves.toMatchObject(timeout)
    await expect(session.run({ text: newTask })).resolves.toMatchObject(timeout)
    expect(events.filter(event => event.type === 'tool.completed' && !event.isError)).toHaveLength(16)

    await expect(session.run({ text: '继续' })).resolves.toMatchObject({ status: 'completed' })
    const evidence = readInterruptedRequests(requests[4])
    expect(evidence.map(request => request.previousUserRequest)).toEqual([oldTask, newTask])
    expect(evidence[0]?.completedTools).toHaveLength(8)
    expect(evidence[0]?.completedTools.every(tool => tool.name === 'Write')).toBe(true)
    expect(evidence[1]?.completedTools.map(tool => tool.toolUseId)).toEqual(searchIds)
  })
})

it.each([
  [401, 'authentication_error', 'model_auth_error'],
  [413, 'request_too_large', 'context_length_exceeded'],
] as const)('classifies HTTP %s without retrying', async (status, errorType, code) => {
  let recover = false
  await withRuntimeFixture({}, ({ res }) => {
    if (recover) return reply(res, 'Recovered')
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'x-should-retry': 'true',
      'retry-after': '0',
    }).end(JSON.stringify({ type: 'error', error: { type: errorType, message: `Fixture rejected ${fixtureKey}` } }))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Run the failure fixture.' })
    expect(result).toMatchObject({ status: 'failed', error: { code } })
    expect(isRetryableErrorCode(code)).toBe(false)
    expect(requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
    expect(events.filter(event => event.type === 'run.completed')).toHaveLength(1)
    expect(JSON.stringify([result, events])).not.toContain(fixtureKey)
    recover = true
    await expect(session.run({ text: 'Recover.' })).resolves.toMatchObject({ status: 'completed', text: 'Recovered' })
  })
})

it('keeps direct SDK requests streaming when the provider responds with HTTP 404', async () => {
  await withRuntimeFixture({}, ({ body, res }) => {
    if (body.stream) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Missing stream endpoint' } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      id: 'unexpected_fallback', type: 'message', role: 'assistant', model: 'fixture',
      content: [{ type: 'text', text: 'Unexpected non-streaming replay' }],
      stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
    }))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Use the configured streaming endpoint.' })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_request_error' } })
    expect(requests.map(request => request.stream)).toEqual([true])
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
  })
})

it.each([
  ['TCP reset', 'stream_interrupted', /before receiving message_stop/],
  ['clean EOF', 'stream_interrupted', /before receiving message_stop/],
  ['idle timeout', 'model_timeout', /timed?\s*out|timeout/i],
] as const)('reports %s after a partial SSE block without replay', async (mode, code, message) => {
  let socketToReset: Socket | undefined
  let recover = false
  const partial = 'Partial fixture response'
  await withRuntimeFixture({ requestTimeoutMs: mode === 'idle timeout' ? 1000 : undefined }, ({ res, socket }) => {
    if (recover) return reply(res, 'Recovered')
    if (mode === 'TCP reset') socketToReset = socket
    reply(res, partial, { partial: true })
    if (mode === 'clean EOF') res.end()
  }, async (session, events, requests) => {
    const result = await session.run({ text: `Run the ${mode} fixture.` }, { signal: AbortSignal.timeout(20_000) })
    expect(result).toMatchObject({ status: 'failed', error: { code, message: expect.stringMatching(message) } })
    expect(requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'message.delta')).toEqual([
      expect.objectContaining({ delta: partial }),
    ])
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
    expect(events.filter(event => event.type === 'run.completed')).toHaveLength(1)
    recover = true
    await expect(session.run({ text: 'Recover.' })).resolves.toMatchObject({ status: 'completed', text: 'Recovered' })
  }, event => {
    if (event.type === 'message.delta' && socketToReset) {
      socketToReset.resetAndDestroy()
      socketToReset = undefined
    }
  })
})

it.each([429, 503, 'ttfb', 'first-content idle'] as const)('preserves bounded retry for transient %s', async mode => {
  let first = true
  const requestTimeoutMs = mode === 'ttfb' ? 350 : mode === 'first-content idle' ? 1000 : undefined
  await withRuntimeFixture({ requestTimeoutMs }, ({ res }) => {
    if (!first) return reply(res, 'Retried')
    first = false
    if (mode === 'ttfb') return
    if (mode === 'first-content idle') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders()
      return
    }
    const type = mode === 429 ? 'rate_limit_error' : 'api_error'
    res.writeHead(mode, { 'Content-Type': 'application/json', 'retry-after': '0' })
      .end(JSON.stringify({ type: 'error', error: { type, message: 'Temporary fixture error' } }))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Run the retry fixture.' }, { signal: AbortSignal.timeout(15_000) })
    expect(result).toMatchObject({ status: 'completed', text: 'Retried' })
    expect(requests).toHaveLength(2)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(1)
  })
})

it('uses the SDK request setting when the host exports a response timeout', async () => {
  vi.stubEnv('API_STREAM_TTFB_TIMEOUT_MS', '20')
  try {
    await withRuntimeFixture({ requestTimeoutMs: 1500 }, ({ res }) => {
      setTimeout(() => reply(res, 'Delayed headers'), 150)
    }, async (session, _events, requests) => {
      await expect(session.run({ text: 'Wait for headers.' })).resolves.toMatchObject({
        status: 'completed', text: 'Delayed headers',
      })
      expect(requests).toHaveLength(1)
    })
  } finally {
    vi.unstubAllEnvs()
  }
})

it('reports the explicit response headers timeout independently of the legacy timeout', async () => {
  await withRuntimeFixture({ timeouts: { responseHeadersMs: 120 } }, () => {}, async (session, events, requests) => {
    const result = await session.run({ text: 'No response headers.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_timeout', message: expect.stringMatching(/response headers/i) } })
    expect(requests).toHaveLength(3)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(2)
  })
})

it('bounds first content across a retry and empty SSE frames', async () => {
  let count = 0
  await withRuntimeFixture({ timeouts: { firstContentMs: 1000, streamIdleMs: 120 } }, ({ res }) => {
    count += 1
    if (count === 1) {
      setTimeout(() => res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '0' })
        .end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Retry this fixture' } })), 550)
      return
    }
    beginReply(res)
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    const interval = setInterval(() => frame(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: '' } }), 40)
    const finish = setTimeout(() => {
      frame(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Too late for the first request' } })
      frame(res, 'content_block_stop', { index: 0 })
      frame(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
      frame(res, 'message_stop')
      res.end()
    }, 700)
    res.once('close', () => {
      clearInterval(interval)
      clearTimeout(finish)
    })
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Wait for actual content.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_timeout', message: expect.stringMatching(/first content/i) } })
    expect(requests).toHaveLength(2)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(1)
  })
})

it('recognizes tool generation before the first-content deadline', async () => {
  await withRuntimeFixture({ timeouts: { firstContentMs: 350, streamIdleMs: 600 } }, ({ res }) => {
    beginReply(res)
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'pending-grep', name: 'Grep', input: {} } })
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Start a tool call.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_timeout', message: expect.stringMatching(/stream idle/i) } })
    expect(requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
  })
})

it('keeps the first-content deadline active while the provider only sends hidden reasoning', async () => {
  await withRuntimeFixture({ timeouts: { firstContentMs: 350, streamIdleMs: 1000 } }, ({ res }) => {
    beginReply(res)
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'thinking', thinking: 'Hidden reasoning' } })
    const interval = setInterval(() => frame(res, 'content_block_delta', {
      index: 0, delta: { type: 'thinking_delta', thinking: 'More hidden reasoning' },
    }), 40)
    res.once('close', () => clearInterval(interval))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Wait for the first visible content.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_timeout', message: expect.stringMatching(/first content/i) } })
    expect(requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'message.delta')).toHaveLength(0)
    expect(events.filter(event => event.type.startsWith('thinking.'))).toHaveLength(0)
  })
})

it.each(['start', 'delta'] as const)('counts opt-in thinking from a %s frame as first content and retracts it on disconnect', async source => {
  const thought = 'Unfinished fixture thought'
  await withRuntimeFixture({ thinking: true, timeouts: { firstContentMs: 350, streamIdleMs: 1000 } }, ({ res }) => {
    beginReply(res)
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'thinking', thinking: source === 'start' ? thought : '', signature: '' } })
    if (source === 'delta') frame(res, 'content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: thought } })
    const sever = setTimeout(() => res.end(), 600)
    res.once('close', () => clearTimeout(sever))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Exercise the first-content budget.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', text: '', error: { code: 'stream_interrupted' } })
    expect(requests).toHaveLength(1)
    const delta = events.find(event => event.type === 'thinking.delta')
    expect(delta).toMatchObject({ delta: thought })
    expect(events.find(event => event.type === 'thinking.discarded')).toMatchObject({
      blockIds: [delta?.blockId],
    })
    expect(events.some(event => event.type === 'thinking.completed')).toBe(false)
  })
})

it.each(['start only', 'start and delta'] as const)('replays complete signed thinking after Read (%s)', async source => {
  const first = 'Thinking from the initial block.'
  const rest = source === 'start and delta' ? ' Additional thinking from a delta.' : ''
  const signature = 'signed-in-start'
  let request = 0
  await withRuntimeFixture({ thinking: true }, ({ res, workspace }) => {
    if (++request > 1) {
      reply(res, 'Read complete')
      return
    }
    beginReply(res, 'msg_thinking_start')
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'thinking', thinking: first, signature } })
    if (rest) frame(res, 'content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: rest } })
    frame(res, 'content_block_stop', { index: 0 })
    replyBlock(res, 1, { type: 'tool_use', id: 'read-after-thinking', name: 'Read', input: {} }, {
      type: 'input_json_delta', partial_json: JSON.stringify({ file_path: join(workspace, 'sample.txt') }),
    })
    frame(res, 'message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } })
    frame(res, 'message_stop')
    res.end()
  }, async (session, events, requests) => {
    await expect(session.run({ text: 'Read the test file.' })).resolves.toMatchObject({ status: 'completed', text: 'Read complete' })
    expect(requests).toHaveLength(2)
    const blocks = requests[1]!.messages.flatMap(({ content }) => Array.isArray(content) ? content : [])
    expect(blocks.filter(block => block.type === 'thinking')).toEqual([{ type: 'thinking', thinking: first + rest, signature }])
    expect(blocks).toContainEqual(expect.objectContaining({ type: 'tool_result', tool_use_id: 'read-after-thinking' }))
    const initial = events.find(event => event.type === 'thinking.delta')
    expect(initial).toMatchObject({ delta: first })
    expect(events.filter(event => event.type === 'thinking.completed')).toEqual([
      expect.objectContaining({ blockId: initial!.blockId, text: first + rest }),
    ])
  })
})

it.each(['msg_reused', ''])('uses distinct thinking IDs and retracts only the discarded response with upstream id %j', async id => {
  let request = 0
  await withRuntimeFixture({ thinking: true }, ({ res, workspace }) => {
    request += 1
    beginReply(res, id)
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
    frame(res, 'content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: `Thinking in request ${request}` } })
    frame(res, 'content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: `signed-${request}` } })
    frame(res, 'content_block_stop', { index: 0 })

    if (request === 1) {
      replyBlock(res, 1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Prior visible text' })
      replyBlock(res, 2, { type: 'tool_use', id: 'read-fixture', name: 'Read', input: {} }, {
        type: 'input_json_delta', partial_json: JSON.stringify({ file_path: join(workspace, 'sample.txt') }),
      })
    } else if (request === 3) {
      replyBlock(res, 1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Read complete' })
    }
    frame(res, 'message_delta', { delta: { stop_reason: request === 1 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } })
    frame(res, 'message_stop')
    res.end()
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Read the test file.' })
    expect(result).toMatchObject({ status: 'completed', text: 'Read complete' })
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests[1]?.messages)).toContain('signed-1')
    expect(JSON.stringify(requests[1]?.messages)).toContain('match fixture')
    const blocks = events.filter(event => event.type === 'thinking.completed')
    expect(blocks.map(block => block.text)).toEqual(['Thinking in request 1', 'Thinking in request 2', 'Thinking in request 3'])
    expect(new Set(blocks.map(block => block.blockId)).size).toBe(3)
    expect(events.filter(event => event.type === 'thinking.discarded').flatMap(event => event.blockIds)).toEqual([blocks[1]!.blockId])
    expect(events.some(event => event.type === 'message.discarded')).toBe(false)
  })
})

it('redacts a split model credential from thinking events and snapshots', async () => {
  const snapshots: unknown[] = []
  let session: AgentSession
  await withRuntimeFixture({ thinking: true }, ({ res }) => {
    beginReply(res)
    frame(res, 'content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
    frame(res, 'content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Start: ' + fixtureKey.slice(0, 8) } })
    frame(res, 'content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: fixtureKey.slice(8) + ' End of test content.' } })
    frame(res, 'content_block_stop', { index: 0 })
    replyBlock(res, 1, { type: 'text', text: '' }, { type: 'text_delta', text: 'Public answer' })
    frame(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
    frame(res, 'message_stop')
    res.end()
  }, async (activeSession, events) => {
    session = activeSession
    expect(await session.run({ text: 'Check the display boundary.' })).toMatchObject({ status: 'completed', text: 'Public answer' })
    const thinking = events.filter(event => event.type === 'thinking.delta' || event.type === 'thinking.completed')
    expect(thinking).toContainEqual(expect.objectContaining({ type: 'thinking.completed', text: 'Start: [REDACTED] End of test content.' }))
    expect(JSON.stringify([thinking, snapshots])).not.toContain(fixtureKey.slice(0, 8))
    expect(thinking.filter(event => event.type === 'thinking.delta').map(event => event.delta).join('')).toBe('Start: [REDACTED] End of test content.')
  }, event => {
    if (event.type === 'thinking.delta' || event.type === 'thinking.completed') snapshots.push(session.getState().activeRun?.thinkingBlocks)
  })
})

it('times out an idle stream after content even when empty SSE frames keep arriving', async () => {
  await withRuntimeFixture({ timeouts: { streamIdleMs: 180 } }, ({ res }) => {
    reply(res, 'Already visible', { partial: true })
    const interval = setInterval(() => frame(res, 'content_block_delta', { index: 0, delta: { type: 'text_delta', text: '' } }), 40)
    res.once('close', () => clearInterval(interval))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Stop after stream inactivity.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_timeout', message: expect.stringMatching(/stream idle/i) } })
    expect(requests).toHaveLength(1)
    expect(events).toContainEqual(expect.objectContaining({ type: 'message.delta', delta: 'Already visible' }))
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
  })
})

it('finishes an empty stream at message_stop without waiting for EOF, recovers once, and fails closed if still empty', async () => {
  await withRuntimeFixture({ timeouts: { firstContentMs: 750, streamIdleMs: 180 } }, ({ res }) => {
    beginReply(res)
    frame(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } })
    frame(res, 'message_stop')
  }, async (session, events, requests) => {
    await expect(session.run({ text: 'Complete an empty message.' }, { signal: AbortSignal.timeout(5000) }))
      .resolves.toMatchObject({
        status: 'failed',
        text: '',
        error: { code: 'stream_interrupted', message: expect.stringMatching(/empty response/i) },
      })
    expect(requests).toHaveLength(2)
    expect(events.some(event => event.type === 'run.phase' && event.phase === 'recovering_output')).toBe(true)
    expect(events.some(event => event.type === 'model.retry')).toBe(false)
  })
})

it.each<[string, ModelTimeouts | undefined]>([
  ['defaults', undefined],
  ['only response headers budget', { responseHeadersMs: 1000 }],
  ['only retry budget', { retryBudgetMs: 1000 }],
])('completes direct SSE at message_stop even while the socket stays open with %s', async (_label, timeouts) => {
  await withRuntimeFixture({ requestTimeoutMs: 300, timeouts }, ({ res }) => {
    reply(res, 'Complete terminal reply.', { keepOpen: true })
  }, async (session, _events, requests) => {
    await expect(session.run({ text: 'Complete a message without closing the connection.' }, { signal: AbortSignal.timeout(5000) }))
      .resolves.toMatchObject({ status: 'completed', text: 'Complete terminal reply.' })
    expect(requests).toHaveLength(1)
  })
})

it('rejects message_stop before all opened content blocks have closed', async () => {
  await withRuntimeFixture({ timeouts: { firstContentMs: 800, streamIdleMs: 300 } }, ({ res }) => {
    reply(res, 'Incomplete text block.', { partial: true })
    frame(res, 'message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
    frame(res, 'message_stop')
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Reject a premature terminal frame.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({
      status: 'failed', text: 'Incomplete text block.',
      error: { code: 'stream_interrupted', message: expect.stringMatching(/message_stop.*content blocks/i) },
    })
    expect(requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
  })
})

it.each(['1', '0'])('preserves a rate limit when a Retry-After of %s exceeds or uses up the retry budget', async retryAfter => {
  let count = 0
  await withRuntimeFixture({ timeouts: { retryBudgetMs: 700 } }, ({ res }) => {
    count += 1
    if (count > 1) return
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': retryAfter })
      .end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Fixture rate limit' } }))
  }, async (session, events, requests) => {
    const result = await session.run({ text: 'Respect the retry budget.' }, { signal: AbortSignal.timeout(5000) })
    expect(result).toMatchObject({ status: 'failed', error: { code: 'model_rate_limited' } })
    const retryCount = retryAfter === '0' ? 1 : 0
    expect(requests).toHaveLength(retryCount + 1)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(retryCount)
  })
})

it('keeps user cancellation distinct from a configured first content timeout', async () => {
  const abort = new AbortController()
  await withRuntimeFixture({ timeouts: { firstContentMs: 1500 } }, ({ res }) => {
    beginReply(res)
    abort.abort()
  }, async (session, events, requests) => {
    await expect(session.run({ text: 'Cancel before the first content.' }, { signal: abort.signal }))
      .resolves.toMatchObject({ status: 'cancelled' })
    expect(requests).toHaveLength(1)
    expect(events.filter(event => event.type === 'model.retry')).toHaveLength(0)
  })
})

it('allows ordinary chat with missing sibling rg and reports the explicit Grep tool error', async () => {
  let useGrep = false
  let grepSent = false
  await withRuntimeFixture({ missingRipgrep: true }, ({ res, workspace }) => {
    if (useGrep && !grepSent) {
      grepSent = true
      return reply(res, '', { toolPath: workspace })
    }
    reply(res, 'Fixture response')
  }, async (session, events, requests) => {
    await expect(session.run({ text: 'Normal chat.' })).resolves.toMatchObject({ status: 'completed', text: 'Fixture response' })
    expect(requests).toHaveLength(1)
    useGrep = true
    await expect(session.run({ text: 'Use the search tool.' })).resolves.toMatchObject({ status: 'completed', text: 'Fixture response' })
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', toolUseId: 'grep_fixture', isError: true }))
    const toolResult = requests.at(-1)?.messages
      .flatMap(message => typeof message.content === 'string' ? [] : message.content)
      .find(block => block.type === 'tool_result')
    expect(toolResult).toMatchObject({
      is_error: true,
      content: expect.stringContaining('Runtime ripgrep is missing or not executable'),
    })
  })
})
