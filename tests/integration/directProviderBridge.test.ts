import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createServer, type ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { SDK_ATTACHMENT_CAPABILITY } from '../../src/attachmentProtocol.js'
import { buildIsolatedRuntimeEnv } from '../../src/env.js'
import { DETACH_FOR_PROCESS_GROUP, terminateProcessTree } from '../../src/processTree.js'
import { DEFAULT_CONTROL_RPC_TIMEOUT_MS, DEFAULT_INITIALIZE_TIMEOUT_MS } from '../../src/protocol/v1.js'
import { validateDirectProviderRpc } from '../../runtime/icode/src/cli/directProviderRpc.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

const model = { protocol: 'anthropic-messages' as const, baseUrl: 'http://127.0.0.1:1', model: 'fixture',
  apiKey: 'private-bridge-fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192 }
const initialize = { protocolVersion: 'v1', clientInfo: { name: 'fixture', version: '0.1.0', host: 'node' }, capabilities: ['thread-api'] }

function reply(res: ServerResponse, number: number) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', { message: { id: `bridge-${number}`, type: 'message', role: 'assistant', model: 'fixture', content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `bridge result ${number}` } })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } })
  event('message_stop', {})
  res.end()
}

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-private-bridge-')))
  const child = spawn(HOST_RUNTIME, [], { cwd: root, env: buildIsolatedRuntimeEnv({ runtimeConfigDir: root, sdkHomeDir: root, model }),
    stdio: DETACH_FOR_PROCESS_GROUP ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
    detached: DETACH_FOR_PROCESS_GROUP, windowsHide: true })
  try {
    await once(child, 'spawn')
  } catch (error) {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
  let nextId = 1
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  const events: unknown[] = []
  const reader = createInterface({ input: child.stdout! })
  reader.on('line', line => {
    const frame = JSON.parse(line)
    if (typeof frame.id === 'number') {
      const waiter = pending.get(frame.id)
      if (waiter) { pending.delete(frame.id); clearTimeout(waiter.timer); waiter.resolve(frame) }
    } else events.push(frame)
  })
  child.on('exit', () => {
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Runtime exited before RPC response')) }
    pending.clear()
  })
  let stderrTail = ''
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-1200)
  })
  const rpc = (method: string, params: object) => new Promise<any>((resolve, reject) => {
    const id = nextId++
    const timeoutMs = id === 1 ? DEFAULT_INITIALIZE_TIMEOUT_MS : DEFAULT_CONTROL_RPC_TIMEOUT_MS
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`RPC ${method} timed out after ${timeoutMs}ms${stderrTail ? `\n${stderrTail}` : ''}`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const start = (extra: object = {}) => rpc('thread/start', { cwd: root, threadId: 'fixture-thread', modelConfig: model, ...extra })
  return { child, root, rpc, start, events, async cleanup() {
    child.stdin!.end()
    await waitForExit(child, 1200)
    if (child.exitCode === null && child.signalCode === null) {
      await terminateProcessTree(child)
      await waitForExit(child, 1200)
    }
    for (const waiter of pending.values()) clearTimeout(waiter.timer)
    reader.close()
    for (const stream of child.stdio) stream?.destroy()
    rmSync(root, { recursive: true, force: true })
  } }
}

async function waitForExit(child: ChildProcess, timeout: number) {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(resolve => {
    const timer = setTimeout(done, timeout)
    function done() { clearTimeout(timer); child.removeListener('exit', done); resolve() }
    child.once('exit', done)
  })
}

describe('Direct-provider private RPC bridge', { timeout: DEFAULT_INITIALIZE_TIMEOUT_MS + DEFAULT_CONTROL_RPC_TIMEOUT_MS }, () => {
  it('completes consecutive normal turns before acknowledging each request', async () => {
    let requests = 0
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200).end(); return }
      for await (const _ of req) { /* Drain only this fixture's request body. */ }
      reply(res, ++requests)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const f = await fixture()
    try {
      await f.rpc('initialize', initialize)
      expect((await f.start({ modelConfig: { ...model,
        baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` } })).result?.threadId).toBe('fixture-thread')
      for (let number = 1; number <= 2; number++) {
        expect((await f.rpc('turn/send', { threadId: 'fixture-thread', messageId: `run-${number}`, text: `task ${number}` })).result?.ok).toBe(true)
        const results = (f.events as any[]).filter(frame => frame.params?.event?.type === 'result')
        expect(results).toHaveLength(number)
        expect(results.at(-1)?.params.event.isError).toBe(false)
      }
      expect(requests).toBe(2)
      expect((await f.rpc('thread/stop', { threadId: 'fixture-thread' })).result?.ok).toBe(true)
    } finally {
      await f.cleanup()
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
  it('requires a valid v1 handshake before starting its one thread', async () => {
    const f = await fixture()
    try {
      expect((await f.start()).error?.code).toBe('not_initialized')
      expect((await f.rpc('initialize', { ...initialize, protocolVersion: 'v999' })).error?.code).toBe('protocol_mismatch')
      expect((await f.rpc('initialize', initialize)).result).toMatchObject({
        protocolVersion: 'v1',
        capabilities: [
          'thread-api', 'session-journal-v1', 'sdk-skills-v1', 'sdk-observability-v1', 'sdk-thinking-v1',
          'sdk-submission-validation-v1', SDK_ATTACHMENT_CAPABILITY, 'sdk-web-tools-v1',
        ],
      })
      expect((await f.start()).result?.threadId).toBe('fixture-thread')
      expect((await f.start({ threadId: 'second-thread' })).error?.code).toBe('thread_exists')
      expect((await f.rpc('thread/stop', { threadId: 'fixture-thread' })).result?.ok).toBe(true)
      expect((await f.start({ threadId: 'replacement-thread' })).result?.threadId).toBe('replacement-thread')
    } finally { await f.cleanup() }
  })

  it('rejects legacy methods and unsafe thread/start fields before creating state', async () => {
    const f = await fixture()
    try {
      await f.rpc('initialize', initialize)
      expect((await f.rpc('thread/list', {})).error?.code).toBe('unknown_method')
      expect((await f.rpc('thread/setPermissionMode', { threadId: 'fixture-thread', mode: 'bypassPermissions' })).error?.code).toBe('unknown_method')
      for (const extra of [{ permissionMode: 'acceptEdits' }, { permissionMode: 'plan' }, { permissionMode: 'invalid-mode' }, { disablePersistence: false },
        { persistenceMode: 'create_or_resume' },
        { journalFile: join(f.root, 'wrong-flag.jsonl'), disablePersistence: true },
        { allowedTools: ['Read'] }, { appendSystemPromptFile: '/tmp/not-a-supported-sdk-input' },
        { integrationSubsessionDelegation: true }, { cwd: join(f.root, 'not-created') }]) {
        expect((await f.start(extra)).error?.code).toBe('invalid_params')
      }
      expect((await f.start({ permissionMode: 'bypassPermissions' })).result).toMatchObject({
        threadId: 'fixture-thread',
        permissionMode: 'bypassPermissions',
      })
    } finally { await f.cleanup() }
  })

  it('rejects malformed operation fields and unknown thread identities without a successful ACK', async () => {
    const f = await fixture()
    try {
      await f.rpc('initialize', initialize)
      await f.start()
      expect((await f.rpc('turn/send', { threadId: 'fixture-thread', text: 42 })).error?.code).toBe('invalid_params')
      expect((await f.rpc('turn/send', { threadId: 'fixture-thread', text: ' ' })).error?.code).toBe('invalid_params')
      expect((await f.rpc('turn/interrupt', { threadId: 'unknown-thread' })).error?.code).toBe('unknown_thread')
      expect((await f.rpc('permission/respond', { threadId: 'unknown-thread', requestId: 'missing', decision: 'allow' })).error?.code).toBe('unknown_thread')
      expect((await f.rpc('permission/respond', { threadId: 'fixture-thread', requestId: 'missing', decision: 'allow-always' })).error?.code).toBe('invalid_params')
      expect((await f.rpc('permission/respond', { threadId: 'fixture-thread', requestId: 'missing', decision: 'allow' })).result?.ok).toBe(false)
      expect(f.events).toEqual([])
    } finally { await f.cleanup() }
  })

  it('closes the direct transport on malformed JSON instead of silently skipping it', async () => {
    const f = await fixture()
    try {
      await f.rpc('initialize', initialize)
      f.child.stdin!.write('null\n')
      await waitForExit(f.child, 1200)
      expect(f.child.exitCode !== null || f.child.signalCode !== null).toBe(true)
    } finally { await f.cleanup() }
  })
})

describe('Shared SDK request contract', () => {
  it('normalizes the ordinary thread request to fixed tools and model while validating permissionMode', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-bridge-schema-')))
    try {
      const result = validateDirectProviderRpc({ jsonrpc: '2.0', id: 2, method: 'thread/start',
        params: { cwd: root, modelConfig: model } }, true, [])
      expect(result).toMatchObject({ ok: true, request: { params: {
        cwd: root, model: 'fixture', permissionMode: 'default', disablePersistence: true,
        allowedTools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'AskUserQuestion', 'submit_result'],
      } } })
      expect(validateDirectProviderRpc({ jsonrpc: '2.0', id: 3, method: 'thread/start',
        params: { cwd: root, modelConfig: model, permissionMode: 'bypassPermissions' } }, true, [])).toMatchObject({
        ok: true,
        request: { params: { permissionMode: 'bypassPermissions' } },
      })
      expect(validateDirectProviderRpc({ jsonrpc: '2.0', id: 4, method: 'thread/start',
        params: { cwd: root, modelConfig: model, permissionMode: 'acceptEdits' } }, true, [])).toMatchObject({
        ok: false,
        code: 'invalid_params',
      })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})
