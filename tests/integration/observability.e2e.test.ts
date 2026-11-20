import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { readSessionMessages } from '../../src/sessionStore.js'

const HOST_RUNTIME = join(
  process.cwd(),
  'dist',
  'runtime',
  `${process.platform}-${process.arch}`,
  'loom-runtime',
)

const createdDirs: string[] = []
const openServers: Array<() => Promise<void>> = []
const openSessions: AgentSession[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function writeSse(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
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

async function startMockServer(
  handler: (body: Record<string, unknown>, res: ServerResponse, reqIndex: number) => void,
): Promise<{ baseUrl: string }> {
  let reqCount = 0
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url?.includes('/v1/messages')) {
      const idx = ++reqCount
      const body = await readJsonBody(req)
      handler(body, res, idx)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock server')
  openServers.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  return { baseUrl: `http://127.0.0.1:${addr.port}/anthropic` }
}

function sendSseText(
  res: ServerResponse,
  text: string,
  opts?: {
    id?: string
    inputTokens?: number
    outputTokens?: number
    cacheReadInputTokens?: number
    cacheCreationInputTokens?: number
    stopReason?: string
  },
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSse(res, 'message_start', {
    type: 'message_start',
    message: {
      id: opts?.id ?? `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: {
        input_tokens: opts?.inputTokens ?? 100,
        output_tokens: 1,
        ...(opts?.cacheReadInputTokens !== undefined ? { cache_read_input_tokens: opts.cacheReadInputTokens } : {}),
        ...(opts?.cacheCreationInputTokens !== undefined ? { cache_creation_input_tokens: opts.cacheCreationInputTokens } : {}),
      },
    },
  })
  if (text.length > 0) {
    writeSse(res, 'content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    })
    writeSse(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    })
    writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  }
  writeSse(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: opts?.stopReason ?? 'end_turn', stop_sequence: null },
    usage: { output_tokens: opts?.outputTokens ?? 15 },
  })
  writeSse(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendSseToolUse(
  res: ServerResponse,
  tool: { id: string; name: string; input: Record<string, unknown> },
  opts?: { inputTokens?: number; chunkSize?: number },
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSse(res, 'message_start', {
    type: 'message_start',
    message: {
      id: `msg_tool_${tool.id}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: opts?.inputTokens ?? 120, output_tokens: 1 },
    },
  })
  writeSse(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} },
  })
  const fullJson = JSON.stringify(tool.input)
  const chunkSize = opts?.chunkSize ?? fullJson.length
  for (let offset = 0; offset < fullJson.length; offset += chunkSize) {
    writeSse(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: fullJson.slice(offset, offset + chunkSize) },
    })
  }
  writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSse(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 25 },
  })
  writeSse(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function isCompactionRequest(body: Record<string, unknown>): boolean {
  const serialized = JSON.stringify(body)
  return serialized.includes('Your task is to create a detailed summary of the conversation so far') ||
    serialized.includes('<summary>')
}

afterEach(async () => {
  while (openSessions.length > 0) {
    await openSessions.pop()!.dispose().catch(() => {})
  }
  while (openServers.length > 0) {
    await openServers.pop()!()
  }
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Real compiled Runtime E2E lifecycle observability (sdk-observability-v1)', () => {
  it('emits full auto-compaction started/completed lifecycle with post_compact token drop and cache/session usage', async () => {
    const root = makeTempDir('e2e-obs-compact-ok-')
    const homeDir = join(root, 'home')
    const workspace = join(root, 'ws')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    let sawCompactCall = false
    const { baseUrl } = await startMockServer((body, res, idx) => {
      if (isCompactionRequest(body)) {
        sawCompactCall = true
        sendSseText(
          res,
          '<analysis>Summarizing turn 1</analysis>\n<summary>User discussed deployment steps.</summary>',
          { inputTokens: 1100, outputTokens: 180, cacheReadInputTokens: 320 },
        )
        return
      }
      if (idx === 1) {
        // Above autocompactThreshold (64000 - 8192 - 13000 = 42808) and below blockingLimit (52808)
        sendSseText(res, 'Turn 1 done with large context.', {
          inputTokens: 46000,
          outputTokens: 60,
          cacheReadInputTokens: 1000,
          cacheCreationInputTokens: 200,
        })
        return
      }
      sendSseText(res, 'Turn 2 after compaction succeeded.', {
        inputTokens: 2400,
        outputTokens: 40,
        cacheReadInputTokens: 500,
      })
    })

    const events: AgentEvent[] = []
    const session = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-e2e-compact-secret',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => events.push(ev),
      },
      { homeDir, runtimePath: HOST_RUNTIME },
    )
    openSessions.push(session)

    const r1 = await session.run({ text: 'First turn building context' })
    expect(r1.status).toBe('completed')
    expect(r1.usage?.run.cacheReadInputTokens).toBe(1000)
    expect(r1.usage?.run.cacheCreationInputTokens).toBe(200)

    const eventsBeforeTurn2 = events.length
    const r2 = await session.run({ text: 'Second turn triggering auto compaction' })
    expect(r2.status).toBe('completed')
    expect(r2.text).toBe('Turn 2 after compaction succeeded.')
    expect(sawCompactCall).toBe(true)

    const turn2Events = events.slice(eventsBeforeTurn2)
    const compactions = turn2Events.filter(
      (e): e is Extract<AgentEvent, { type: 'context.compaction' }> => e.type === 'context.compaction',
    )
    expect(compactions.map((c) => c.phase)).toEqual(['started', 'completed'])
    expect(compactions[0]).toMatchObject({ compacting: true, trigger: 'auto' })
    expect(compactions[0]?.preTokens).toBeGreaterThan(42000)
    expect(compactions[1]).toMatchObject({
      compacting: false,
      trigger: 'auto',
      usage: { inputTokens: 1100, outputTokens: 180, cacheReadInputTokens: 320 },
    })
    expect(compactions[1]?.postTokens).toBeDefined()
    expect(compactions[1]!.postTokens!).toBeLessThan(compactions[0]!.preTokens!)

    // Immediate post_compact usage.updated right after compaction completed
    const completedIdx = turn2Events.findIndex(
      (e) => e.type === 'context.compaction' && e.phase === 'completed',
    )
    const postCompactIdx = turn2Events.findIndex(
      (e) => e.type === 'usage.updated' && e.phase === 'post_compact',
    )
    expect(postCompactIdx).toBeGreaterThan(completedIdx)
    const postCompactUsage = turn2Events[postCompactIdx]
    expect(postCompactUsage?.type).toBe('usage.updated')
    if (postCompactUsage?.type === 'usage.updated') {
      expect(postCompactUsage.estimatedContextTokens).toBeGreaterThan(0)
      expect(postCompactUsage.estimatedContextTokens).toBe(compactions[1]!.postTokens)
      expect(postCompactUsage.estimatedContextTokens).toBeLessThan(compactions[0]!.preTokens!)
      expect(postCompactUsage.autoCompactThresholdTokens).toBeGreaterThan(0)
    }

    // SessionState retains lastCompaction and cumulative session usage across turns
    const state = session.getState()
    expect(state.lastCompaction).toMatchObject({
      phase: 'completed',
      trigger: 'auto',
    })
    expect(state.usage?.session.cacheReadInputTokens).toBe(1500)
    expect(state.usage?.session.inputTokens).toBe(48400)
  }, 30_000)

  it('emits compaction failed (1..3) and circuit-breaker skipped without silently swallowing failures', async () => {
    const root = makeTempDir('e2e-obs-compact-cb-')
    const homeDir = join(root, 'home')
    const workspace = join(root, 'ws')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(workspace, 'note.txt'), 'hello compaction breaker\n')

    let mainCalls = 0
    let compactFailures = 0
    const { baseUrl } = await startMockServer((body, res) => {
      if (isCompactionRequest(body)) {
        compactFailures++
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Compaction summary rejected' } }))
        return
      }
      mainCalls++
      if (mainCalls <= 4) {
        sendSseToolUse(
          res,
          { id: `tool_read_${mainCalls}`, name: 'Read', input: { file_path: join(workspace, 'note.txt') } },
          { inputTokens: 46000 },
        )
        return
      }
      sendSseText(res, 'Done after compaction circuit breaker tripped.', { inputTokens: 46000 })
    })

    const events: AgentEvent[] = []
    const session = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        persistence: 'disabled',
        permissionMode: 'bypassPermissions',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-e2e-cb-secret',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => events.push(ev),
      },
      { homeDir, runtimePath: HOST_RUNTIME },
    )
    openSessions.push(session)

    const result = await session.run({ text: 'Loop reads under compaction failures' })
    expect(result.status).toBe('completed')
    expect(result.text).toBe('Done after compaction circuit breaker tripped.')
    // Each failed compaction attempt may fall back from cache-sharing path to direct summary call,
    // but once consecutiveFailures hits 3, iteration 5 skips without making further compaction calls.
    expect(compactFailures).toBeGreaterThanOrEqual(3)

    const compactions = events.filter(
      (e): e is Extract<AgentEvent, { type: 'context.compaction' }> => e.type === 'context.compaction',
    )
    const startedEvents = compactions.filter((c) => c.phase === 'started')
    const failedEvents = compactions.filter((c) => c.phase === 'failed')
    const skippedEvents = compactions.filter((c) => c.phase === 'skipped')
    expect(startedEvents).toHaveLength(3)
    expect(failedEvents.map((c) => c.consecutiveFailures)).toEqual([1, 2, 3])
    expect(failedEvents[0]?.circuitBroken).toBe(false)
    expect(failedEvents[2]?.circuitBroken).toBe(true)
    expect(failedEvents[2]?.error?.code).toBe('model_request_error')
    expect(skippedEvents).toHaveLength(1)
    expect(skippedEvents[0]).toMatchObject({
      compacting: false,
      phase: 'skipped',
      reason: 'circuit_breaker_open',
      consecutiveFailures: 3,
      circuitBroken: true,
    })
    expect(session.getState().lastCompaction).toMatchObject({
      phase: 'skipped',
      reason: 'circuit_breaker_open',
      circuitBroken: true,
    })
  }, 30_000)

  it('decouples Prompt is too long, refusal, max_output_tokens, and stream_repetition from assistant text and preserves clean persisted history', async () => {
    const root = makeTempDir('e2e-obs-errors-')
    const homeDir = join(root, 'home')
    const workspace = join(root, 'ws')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    let mode: 'ptl' | 'refusal' | 'max_tokens' | 'repetition' | 'ok' = 'ptl'
    const { baseUrl } = await startMockServer((_body, res) => {
      if (mode === 'ptl') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'invalid_request_error', message: 'prompt is too long: 150000 tokens > 64000 maximum' },
          }),
        )
        return
      }
      if (mode === 'refusal') {
        sendSseText(res, '', { stopReason: 'refusal' })
        return
      }
      if (mode === 'max_tokens') {
        sendSseText(res, 'Truncated chunk...', { stopReason: 'max_tokens', outputTokens: 8192 })
        return
      }
      if (mode === 'repetition') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        writeSse(res, 'message_start', {
          type: 'message_start',
          message: {
            id: `msg_rep_${Date.now()}`,
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'deepseek-chat',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 1 },
          },
        })
        writeSse(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        const loopUnit = 'The model entered an infinite repetition loop across every streaming retry. '
        for (let i = 0; i < 80; i++) {
          writeSse(res, 'content_block_delta', {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: loopUnit },
          })
        }
        writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        writeSse(res, 'message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 1200 },
        })
        writeSse(res, 'message_stop', { type: 'message_stop' })
        res.end()
        return
      }
      sendSseText(res, 'Healthy follow-up after non-fatal errors.')
    })

    const sessionId = 'obs-error-decouple'
    const events: AgentEvent[] = []
    const session = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        sessionId,
        persistence: 'create_or_resume',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-e2e-err-secret',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => events.push(ev),
      },
      { homeDir, runtimePath: HOST_RUNTIME },
    )
    openSessions.push(session)

    // 1. Prompt is too long -> context_length_exceeded, zero message.completed, session stays ready
    const ptlResult = await session.run({ text: 'Overlong prompt' })
    expect(ptlResult.status).toBe('failed')
    expect(ptlResult.error?.code).toBe('context_length_exceeded')
    expect(events.filter((e) => e.type === 'message.completed' && e.runId === ptlResult.runId)).toHaveLength(0)
    expect(session.getState().lifecycle).toBe('ready')

    // 2. stop_reason: 'refusal' -> content_filtered, zero message.completed
    mode = 'refusal'
    const refusalResult = await session.run({ text: 'Refused request' })
    expect(refusalResult.status).toBe('failed')
    expect(refusalResult.error?.code).toBe('content_filtered')
    expect(events.filter((e) => e.type === 'message.completed' && e.runId === refusalResult.runId)).toHaveLength(0)
    expect(session.getState().lifecycle).toBe('ready')

    // 3. stop_reason: 'max_tokens' -> emits recovering_output phases and ends with max_output_tokens_exceeded
    mode = 'max_tokens'
    const maxTokResult = await session.run({ text: 'Exhaust output tokens' })
    expect(maxTokResult.status).toBe('failed')
    expect(maxTokResult.error?.code).toBe('max_output_tokens_exceeded')
    const recoveryPhases = events.filter(
      (e): e is Extract<AgentEvent, { type: 'run.phase' }> =>
        e.type === 'run.phase' && e.runId === maxTokResult.runId && e.phase === 'recovering_output',
    )
    expect(recoveryPhases.length).toBeGreaterThanOrEqual(1)
    expect(recoveryPhases[0]?.detail).toMatchObject({ attempt: 1, maxAttempts: 3 })

    // 4. Exhausted stream repetition guard -> stream_repetition_detected, zero message.completed, and single-block stream discarded cleanly
    mode = 'repetition'
    const repResult = await session.run({ text: 'Trigger exhausted repetition loop' })
    expect(repResult.status).toBe('failed')
    expect(repResult.error?.code).toBe('stream_repetition_detected')
    expect(repResult.text).toBe('')
    expect(events.filter((e) => e.type === 'message.completed' && e.runId === repResult.runId)).toHaveLength(0)
    expect(events.some((e) => e.type === 'message.discarded' && e.runId === repResult.runId && e.reason === 'stream_retry')).toBe(true)
    expect(session.getState().lifecycle).toBe('ready')

    // 5. Subsequent normal turn still succeeds on the same session
    mode = 'ok'
    const okResult = await session.run({ text: 'Follow up normally' })
    expect(okResult.status).toBe('completed')
    expect(okResult.text).toBe('Healthy follow-up after non-fatal errors.')

    // 6. Persisted history records structured PersistedTurn.error and zero synthetic error assistant messages for PTL/refusal/repetition
    await session.dispose()
    const history = await readSessionMessages({ sessionId, limitTurns: 10 }, { homeDir })
    expect(history.turns).toHaveLength(5)
    expect(history.turns[0]).toMatchObject({
      runId: ptlResult.runId,
      status: 'failed',
      error: { code: 'context_length_exceeded' },
    })
    expect(history.turns[0]?.messages.filter((m) => m.role === 'assistant')).toHaveLength(0)
    expect(history.turns[1]).toMatchObject({
      runId: refusalResult.runId,
      status: 'failed',
      error: { code: 'content_filtered' },
    })
    expect(history.turns[1]?.messages.filter((m) => m.role === 'assistant')).toHaveLength(0)
    expect(history.turns[2]).toMatchObject({
      runId: maxTokResult.runId,
      status: 'failed',
      error: { code: 'max_output_tokens_exceeded' },
    })
    expect(history.turns[3]).toMatchObject({
      runId: repResult.runId,
      status: 'failed',
      error: { code: 'stream_repetition_detected' },
    })
    expect(history.turns[3]?.messages.filter((m) => m.role === 'assistant')).toHaveLength(0)
    expect(history.turns[4]).toMatchObject({
      runId: okResult.runId,
      status: 'completed',
    })
    expect(history.turns[4]?.error).toBeUndefined()
  }, 30_000)

  it('emits message.discarded, model.retry, and preparing_tool with inputBytes during stream retry and large Write tool input', async () => {
    const root = makeTempDir('e2e-obs-stream-')
    const homeDir = join(root, 'home')
    const workspace = join(root, 'ws')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    writeFileSync(join(workspace, 'seed.txt'), 'seed content\n')

    let call = 0
    const { baseUrl } = await startMockServer((_body, res) => {
      call++
      if (call === 1) {
        // Trigger structured model.retry via transient HTTP 429 with zero retry delay
        res.writeHead(429, { 'Content-Type': 'application/json', 'retry-after': '0' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Slow down' } }))
        return
      }
      if (call === 2) {
        // Complete block 0 ("ORPHANED_HALF_STREAM"), then trigger real StreamRepetitionGuard in block 1
        // -> Runtime calls onStreamingFallback() -> retries as stream -> yields tombstone -> message.discarded!
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        writeSse(res, 'message_start', {
          type: 'message_start',
          message: {
            id: 'msg_orphaned_1',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'deepseek-chat',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 100, output_tokens: 1 },
          },
        })
        writeSse(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        writeSse(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'ORPHANED_HALF_STREAM' },
        })
        writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        writeSse(res, 'content_block_start', {
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'text', text: '' },
        })
        const loopUnit = 'The assistant got stuck repeating the same sentence again and again. '
        for (let i = 0; i < 80; i++) {
          writeSse(res, 'content_block_delta', {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'text_delta', text: loopUnit },
          })
        }
        writeSse(res, 'content_block_stop', { type: 'content_block_stop', index: 1 })
        writeSse(res, 'message_delta', {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 1200 },
        })
        writeSse(res, 'message_stop', { type: 'message_stop' })
        res.end()
        return
      }
      if (call === 3) {
        // Large non-repeating Write tool input streamed in multiple chunks (> 5 KiB)
        // to trigger tool_input_started + tool_input_progress -> run.phase(preparing_tool, inputBytes >= 4096)
        const bigContent = Array.from({ length: 240 }, (_, i) => `record-${String(i).padStart(4, '0')}: payload-chunk-${i * 31}\n`).join('')
        sendSseToolUse(
          res,
          { id: 'tool_big_write', name: 'Write', input: { file_path: join(workspace, 'big.txt'), content: bigContent } },
          { chunkSize: 1500 },
        )
        return
      }
      sendSseText(res, 'Clean answer after retry and large tool write.')
    })

    const events: AgentEvent[] = []
    const session = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        persistence: 'disabled',
        permissionMode: 'bypassPermissions',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-e2e-stream-secret',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => events.push(ev),
      },
      { homeDir, runtimePath: HOST_RUNTIME },
    )
    openSessions.push(session)

    const result = await session.run({ text: 'Stream retry and write large file' })
    expect(result.status).toBe('completed')
    expect(result.text).toBe('Clean answer after retry and large tool write.')
    expect(result.text).not.toContain('ORPHANED_HALF_STREAM')

    // Verify message.discarded cleaned up the orphaned streamed message
    const orphanedDelta = events.find(
      (e): e is Extract<AgentEvent, { type: 'message.delta' }> =>
        e.type === 'message.delta' && e.delta.includes('ORPHANED_HALF_STREAM'),
    )
    expect(orphanedDelta).toBeDefined()
    const discarded = events.find(
      (e): e is Extract<AgentEvent, { type: 'message.discarded' }> => e.type === 'message.discarded',
    )
    expect(discarded).toBeDefined()
    expect(discarded?.reason).toBe('stream_retry')
    expect(discarded?.messageIds).toContain(orphanedDelta!.messageId)

    // Verify structured model.retry event fired
    expect(events.some((e) => e.type === 'model.retry' && e.attempt >= 1)).toBe(true)

    // Verify preparing_tool phase fired with inputBytes >= 4096 BEFORE tool.started
    const prepIdx = events.findIndex(
      (e) => e.type === 'run.phase' && e.phase === 'preparing_tool' && (e.detail?.inputBytes ?? 0) >= 4096,
    )
    const toolStartIdx = events.findIndex(
      (e) => e.type === 'tool.started' && e.toolUseId === 'tool_big_write',
    )
    expect(prepIdx).toBeGreaterThan(-1)
    expect(toolStartIdx).toBeGreaterThan(prepIdx)
  }, 30_000)

  it('emits context.skill_invoked, live activeRun.referenceFiles, ready at sequence 1, and closing -> closed on real Runtime', async () => {
    const root = makeTempDir('e2e-obs-ctx-')
    const homeDir = join(root, 'home')
    const workspace = join(root, 'ws')
    const kbDir = join(root, 'kb')
    const skillsDir = join(root, 'skills')
    const sampleSkillDir = join(skillsDir, 'release-check')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    mkdirSync(kbDir, { recursive: true })
    mkdirSync(sampleSkillDir, { recursive: true })
    const kbIndex = join(kbDir, 'index.md')
    writeFileSync(kbIndex, '# Domain Guide\nAlways verify checksums.\n')
    writeFileSync(
      join(sampleSkillDir, 'SKILL.md'),
      '---\nname: release-check\ndescription: Verify release checklist\n---\nRead the domain guide first.\n',
    )

    let call = 0
    const { baseUrl } = await startMockServer((_body, res) => {
      call++
      if (call === 1) {
        sendSseToolUse(res, { id: 'tool_kb_read', name: 'Read', input: { file_path: kbIndex } })
        return
      }
      sendSseText(res, 'Checklist verified.')
    })

    const events: AgentEvent[] = []
    const session = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        domainKnowledgeDir: kbDir,
        skillsDirs: [skillsDir],
        persistence: 'disabled',
        permissionMode: 'bypassPermissions',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-e2e-ctx-secret',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => events.push(ev),
      },
      { homeDir, runtimePath: HOST_RUNTIME },
    )
    openSessions.push(session)

    let liveRefFilesDuringRun: string[] = []
    const subEvents: AgentEvent[] = []
    const unsubscribe = session.subscribe((ev) => {
      subEvents.push(ev)
      if (ev.type === 'tool.completed' && ev.toolUseId === 'tool_kb_read') {
        liveRefFilesDuringRun = session.getState().activeRun?.referenceFiles ?? []
      }
    })

    const result = await session.run({ text: 'Run checklist', skill: 'release-check' })
    expect(result.status).toBe('completed')
    expect(events[0]).toMatchObject({ type: 'session.state', state: 'ready', sequence: 1 })
    expect(events.some((e) => e.type === 'context.skill_invoked' && e.skill.name === 'release-check' && e.skill.trigger === 'explicit')).toBe(true)
    expect(liveRefFilesDuringRun).toContain(realpathSync(kbIndex))
    expect(subEvents.length).toBe(events.length)

    unsubscribe()
    await session.dispose()
    const states = events
      .filter((e): e is Extract<AgentEvent, { type: 'session.state' }> => e.type === 'session.state')
      .map((e) => e.state)
    expect(states).toEqual(['ready', 'closing', 'closed'])
  }, 30_000)

  it('reports cancelled auto-compaction as phase=skipped with reason=cancelled instead of failed/runtime_crashed', async () => {
    const root = makeTempDir('e2e-obs-compact-cancel-')
    const homeDir = join(root, 'home')
    const workspace = join(root, 'ws')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(workspace, { recursive: true })

    let releaseCompactStream: (() => void) | undefined
    const { baseUrl } = await startMockServer((body, res, idx) => {
      if (isCompactionRequest(body)) {
        // Hold compaction SSE open until client aborts or timeout
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(': keepalive\n\n')
        const timer = setTimeout(() => {
          if (!res.writableEnded) res.end()
        }, 10_000)
        releaseCompactStream = () => {
          clearTimeout(timer)
          if (!res.writableEnded) res.end()
        }
        res.on('close', () => clearTimeout(timer))
        return
      }
      if (idx === 1) {
        sendSseText(res, 'Turn 1 done with large context.', { inputTokens: 46000, outputTokens: 60 })
        return
      }
      sendSseText(res, 'Fallback answer.')
    })

    const events: AgentEvent[] = []
    let cancelTriggered = false
    let sessionRef!: AgentSession
    const session = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-e2e-cancel-compact-secret',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => {
          events.push(ev)
          if (ev.type === 'context.compaction' && ev.phase === 'started' && !cancelTriggered) {
            cancelTriggered = true
            void sessionRef.cancel()
          }
        },
      },
      { homeDir, runtimePath: HOST_RUNTIME },
    )
    sessionRef = session
    openSessions.push(session)

    expect((await session.run({ text: 'Build large context' })).status).toBe('completed')
    const beforeCancelTurn = events.length
    const cancelledRes = await session.run({ text: 'Cancel during compaction' })
    releaseCompactStream?.()
    expect(cancelledRes.status).toBe('cancelled')

    const compactions = events
      .slice(beforeCancelTurn)
      .filter((e): e is Extract<AgentEvent, { type: 'context.compaction' }> => e.type === 'context.compaction')
    expect(compactions.map((c) => c.phase)).toEqual(['started', 'skipped'])
    expect(compactions[1]).toMatchObject({
      compacting: false,
      phase: 'skipped',
      reason: 'cancelled',
    })
    expect(compactions[1]?.error).toBeUndefined()
  }, 30_000)
})
