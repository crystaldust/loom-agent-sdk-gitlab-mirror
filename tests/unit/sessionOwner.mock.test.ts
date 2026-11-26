import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentSdkError, type AgentEvent, type SessionOptions, type SessionStartupProgress } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

type RuntimeBehavior = 'normal' | 'protocol-mismatch' | 'hang-interrupt' | 'crash-mid-run' | 'downgrade-bypass' |
  'invalid-permission-ack' | 'hang-initialize' | 'hang-thread-start' | 'hang-admission' | 'hang-terminal-ack' | 'hang-response' |
  'stale-response-timeout'

function createFakeRuntimeScript(dir: string, behavior: RuntimeBehavior): string {
  const scriptPath = join(dir, 'fake-runtime.mjs')
  const content = `#!/usr/bin/env node
import { createInterface } from 'node:readline'

const mode = ${JSON.stringify(behavior)}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}

let activeThreadId = 'thread-1'
let firstTurnRequestId

rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    if (mode === 'hang-initialize') return
    if (mode === 'protocol-mismatch') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 'v999', serverInfo: { name: 'fake', version: '0' }, capabilities: [] } })
      return
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 'v1', serverInfo: { name: 'fake', version: '1' }, capabilities: ['thread-api', 'session-journal-v1'] } })
    return
  }
  if (msg.method === 'thread/start') {
    if (mode === 'hang-thread-start') return
    activeThreadId = msg.params.threadId || 'thread-1'
    const effectivePermissionMode = mode === 'downgrade-bypass'
      ? 'default'
      : mode === 'invalid-permission-ack'
        ? 'acceptEdits'
        : msg.params.permissionMode
    send({ jsonrpc: '2.0', id: msg.id, result: { threadId: activeThreadId, ...(msg.params.disablePersistence ? {} : { logId: 'fixture-log' }), ...(effectivePermissionMode ? { permissionMode: effectivePermissionMode } : {}) } })
    return
  }
  if (msg.method === 'turn/send') {
    if (mode === 'stale-response-timeout') {
      if (firstTurnRequestId !== undefined) {
        setTimeout(() => {
          send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'result', subtype: 'success', durationMs: 200, isError: false } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
        }, 200)
        return
      }
      firstTurnRequestId = msg.id
    }
    if (mode === 'hang-admission') return
    if (mode === 'hang-terminal-ack') {
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'result', subtype: 'success', durationMs: 10, isError: false } } })
      return
    }
    if (mode === 'crash-mid-run') {
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'partial_assistant_text', messageId: 'm1', blockIndex: 0, delta: 'partial...', accumulated: 'partial...' } } })
      setTimeout(() => process.exit(42), 30)
      return
    }
    if (mode === 'hang-interrupt') {
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'partial_assistant_text', messageId: 'm1', blockIndex: 0, delta: 'working...', accumulated: 'working...' } } })
      return
    }
    // normal interactive flow: question -> approval -> submit_result -> completed
    send({
      jsonrpc: '2.0',
      method: 'event',
      params: {
        threadId: activeThreadId,
        event: {
          type: 'permission_request',
          requestId: 'req-q1',
          toolName: 'AskUserQuestion',
          toolUseId: 'tu-q1',
          input: { questions: [{ id: 'target', header: 'Target', question: 'Which mode?', options: [{ label: 'fast' }, { label: 'safe' }] }] },
        },
      },
    })
    return
  }
  if (msg.method === 'permission/respond') {
    if (mode === 'hang-response') return
    if (mode === 'stale-response-timeout') {
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'result', subtype: 'success', durationMs: 10, isError: false } } })
      send({ jsonrpc: '2.0', id: firstTurnRequestId, result: { ok: true } })
      return
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    if (msg.params.requestId === 'req-q1') {
      send({
        jsonrpc: '2.0',
        method: 'event',
        params: {
          threadId: activeThreadId,
          event: {
            type: 'permission_request',
            requestId: 'req-bash-1',
            toolName: 'Bash',
            toolUseId: 'tu-b1',
            input: { command: 'echo ok' },
          },
        },
      })
    } else if (msg.params.requestId === 'req-bash-1') {
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'assistant_text', messageId: 'm1', text: 'Done!' } } })
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'submit_result_candidate', data: { ok: true }, files: [] } } })
      send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: { type: 'result', subtype: 'success', durationMs: 10, isError: false } } })
      send({ jsonrpc: '2.0', id: 3, result: { ok: true } })
    }
    return
  }
  if (msg.method === 'turn/interrupt') {
    if (mode === 'hang-interrupt') {
      send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
      return
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    return
  }
  if (msg.method === 'thread/stop') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    return
  }
})
`
  writeFileSync(scriptPath, content)
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

function controlFixture(behavior: RuntimeBehavior, onEvent: SessionOptions['onEvent'] = () => {}) {
  const dir = makeTempDir('sdk-control-timeout-')
  const homeDir = join(dir, 'home')
  mkdirSync(homeDir)
  return {
    options: {
      workspaceRoot: dir,
      sessionId: 'fixture-session',
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1/anthropic',
        model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192,
      },
      onEvent,
    } satisfies SessionOptions,
    deps: { homeDir, runtimePath: createFakeRuntimeScript(dir, behavior) },
  }
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('SessionOwner control-plane deadlines', () => {
  it('reports initialize progress and times out at the supplied phase budget', async () => {
    const { options, deps } = controlFixture('hang-initialize')
    const progress: SessionStartupProgress[] = []
    await expect(SessionOwner.create({
      ...options,
      runtimeTimeouts: { initializeMs: 180 },
      onStartupProgress(event) {
        progress.push(event)
        if (event.phase === 'spawn' && event.status === 'started') throw new Error('observer failed')
        if (event.phase === 'spawn' && event.status === 'completed') return Promise.reject(new Error('async observer failed'))
      },
    }, { ...deps, startupSlowThresholdMs: 30 })).rejects.toMatchObject({
      code: 'model_timeout', timeout: { phase: 'initialize', budgetMs: 180 },
    })
    expect(progress.map(({ phase, status }) => `${phase}:${status}`)).toEqual(expect.arrayContaining([
      'spawn:started', 'spawn:completed', 'initialize:started', 'initialize:slow',
    ]))
    expect(progress.at(-1)).toMatchObject({ phase: 'initialize', status: 'slow' })
  })

  it('aborts an in-flight thread/start and releases its persisted session lease', async () => {
    const { options, deps } = controlFixture('hang-thread-start')
    const controller = new AbortController()
    const persisted = { ...options, persistence: 'create_or_resume' as const }
    await expect(SessionOwner.create({
      ...persisted,
      runtimeTimeouts: { threadStartMs: 1500 },
      signal: controller.signal,
      onStartupProgress(progress) {
        if (progress.phase === 'thread_start' && progress.status === 'slow') controller.abort()
      },
    }, { ...deps, startupSlowThresholdMs: 40 })).rejects.toMatchObject({ code: 'session_closed' })
    const next = await SessionOwner.create(persisted, {
      ...deps, runtimePath: createFakeRuntimeScript(options.workspaceRoot, 'normal'),
    })
    await next.dispose()
  })

  it('bounds cancel before admission, then quarantines a turn whose admission never arrives', async () => {
    const { options, deps } = controlFixture('hang-admission')
    const session = await SessionOwner.create({ ...options, persistence: 'create_or_resume' }, {
      ...deps, cancelSettleTimeoutMs: 40, turnAdmissionTimeoutMs: 140,
    })
    try {
      const admission = session.send({ text: 'Pending admission' })
      const rejected = expect(admission).rejects.toMatchObject({
        code: 'model_timeout', timeout: { phase: 'turn_admission', budgetMs: 140 },
      })
      expect(await session.cancel()).toEqual({ confirmed: false })
      await rejected
      expect(session.getState().lifecycle).toBe('unavailable')
    } finally {
      await session.dispose()
    }
  })

  it('preserves a terminal result once when the turn acknowledgement never arrives', async () => {
    const events: AgentEvent[] = []
    const { options, deps } = controlFixture('hang-terminal-ack', (event) => events.push(event))
    const session = await SessionOwner.create(options, { ...deps, terminalAckTimeoutMs: 50 })
    try {
      const running = session.run({ text: 'Terminal without acknowledgement' })
      await viWaitFor(() => events.some((event) => event.type === 'run.completed'))
      await expect(running).resolves.toMatchObject({ status: 'completed' })
      expect(session.getState().lifecycle).toBe('unavailable')
      expect(events.filter((event) => event.type === 'run.completed')).toHaveLength(1)
    } finally {
      await session.dispose()
    }
  })

  it('starts the response budget only after submission and isolates an unconfirmed response', async () => {
    const events: AgentEvent[] = []
    const { options, deps } = controlFixture('hang-response', (event) => events.push(event))
    const session = await SessionOwner.create(options, { ...deps, permissionRespondTimeoutMs: 40 })
    try {
      await session.send({ text: 'Wait for input' })
      await viWaitFor(() => events.some((event) => event.type === 'interaction.requested'))
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
      expect(session.getState().activeRun?.status).toBe('waiting_input')
      const response = { interactionId: 'req-q1', kind: 'question' as const, answers: { target: 'safe' } }
      await expect(session.respond(response))
        .rejects.toMatchObject({ code: 'model_timeout', timeout: { phase: 'permission_respond', budgetMs: 40 } })
      expect(session.getState().lifecycle).toBe('unavailable')
      expect(await session.respond(response)).toMatchObject({ status: 'expired' })
    } finally {
      await session.dispose()
    }
  })

  it('expires an unacknowledged interaction without interrupting a subsequent turn', async () => {
    const events: AgentEvent[] = []
    const { options, deps } = controlFixture('stale-response-timeout', (event) => events.push(event))
    const session = await SessionOwner.create(options, { ...deps, permissionRespondTimeoutMs: 70 })
    try {
      const first = session.run({ text: 'Open an interaction' })
      await viWaitFor(() => events.some((event) => event.type === 'interaction.requested'))
      const receipt = session.respond({ kind: 'question', interactionId: 'req-q1', answers: { target: 'safe' } })
      await expect(first).resolves.toMatchObject({ status: 'completed' })
      const next = session.run({ text: 'Continue in a new turn' })
      await expect(receipt).resolves.toMatchObject({ status: 'expired' })
      await expect(next).resolves.toMatchObject({ status: 'completed' })
      expect(session.getState().lifecycle).toBe('ready')
      expect(events.filter(event => event.type === 'run.completed')).toHaveLength(2)
    } finally {
      await session.dispose()
    }
  })
})

describe('SessionOwner lifecycle and contracts', () => {
  it('rejects createAgentSession on protocol mismatch and cleans up process', async () => {
    const dir = makeTempDir('sdk-proto-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const runtimePath = createFakeRuntimeScript(dir, 'protocol-mismatch')
    await expect(
      SessionOwner.create({
        workspaceRoot: dir,
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages',
          baseUrl: 'https://api.deepseek.com/anthropic',
          model: 'deepseek-chat',
          apiKey: 'sk-test-1234',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: () => {},
      }, { homeDir, runtimePath }),
    ).rejects.toMatchObject({ code: 'protocol_mismatch' })
  })

  it('handles question, approval, response receipts, session_busy, and onEvent error isolation', async () => {
    const dir = makeTempDir('sdk-normal-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const runtimePath = createFakeRuntimeScript(dir, 'normal')
    const events: AgentEvent[] = []

    const session = await SessionOwner.create({
      workspaceRoot: dir,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-chat',
        apiKey: 'sk-test-1234',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.type === 'message.completed') {
          throw new Error('simulated renderer IPC error')
        }
      },
    }, { homeDir, runtimePath })

    const { runId } = await session.send({ text: 'hello' })
    await expect(session.send({ text: 'concurrent' })).rejects.toMatchObject({ code: 'session_busy' })

    // Wait for question
    await viWaitFor(() => events.some((e) => e.type === 'interaction.requested' && e.interaction.kind === 'question'))
    expect(session.getState().activeRun?.status).toBe('waiting_input')

    const r1 = await session.respond({
      interactionId: 'req-q1',
      kind: 'question',
      answers: { target: 'safe' },
    })
    expect(r1.status).toBe('applied')

    // Duplicate and unknown checks
    expect((await session.respond({ interactionId: 'req-q1', kind: 'question', answers: {} })).status).toBe('duplicate')
    expect((await session.respond({ interactionId: 'req-unknown', kind: 'approval', decision: 'allow' })).status).toBe('not_found')

    // Wait for approval
    await viWaitFor(() => events.some((e) => e.type === 'interaction.requested' && e.interaction.kind === 'approval'))
    expect(session.getState().activeRun?.status).toBe('waiting_approval')

    const r2 = await session.respond({
      interactionId: 'req-bash-1',
      kind: 'approval',
      decision: 'allow',
    })
    expect(r2.status).toBe('applied')

    await viWaitFor(() => events.some((e) => e.type === 'run.completed'))
    const completed = events.filter((e) => e.type === 'run.completed')
    expect(completed).toHaveLength(1)
    if (completed[0]?.type === 'run.completed') {
      expect(completed[0].result.runId).toBe(runId)
      expect(completed[0].result.status).toBe('completed')
      expect(completed[0].result.text).toBe('Done!')
      expect(completed[0].result.data).toEqual({ ok: true })
    }

    // Concurrent dispose is single-flight
    await Promise.all([session.dispose(), session.dispose()])
    expect(session.getState().lifecycle).toBe('closed')
  })

  it('returns confirmed=false on cancel timeout while keeping runtime alive for explicit dispose', async () => {
    const dir = makeTempDir('sdk-cancel-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const runtimePath = createFakeRuntimeScript(dir, 'hang-interrupt')
    const events: AgentEvent[] = []

    const session = await SessionOwner.create(
      {
        workspaceRoot: dir,
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages',
          baseUrl: 'https://api.deepseek.com/anthropic',
          model: 'deepseek-chat',
          apiKey: 'sk-test-1234',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: (ev) => events.push(ev),
      },
      { homeDir, runtimePath, cancelSettleTimeoutMs: 120 },
    )

    await session.send({ text: 'hang' })
    await viWaitFor(() => events.some((e) => e.type === 'message.delta'))

    const cancelRes = await session.cancel()
    expect(cancelRes.confirmed).toBe(false)
    expect(session.getState().lifecycle).toBe('ready')
    expect(session.getState().activeRun?.status).toBe('cancelling')

    await session.dispose()
    expect(session.getState().lifecycle).toBe('closed')
    const completed = events.filter((e) => e.type === 'run.completed')
    expect(completed).toHaveLength(1)
    if (completed[0]?.type === 'run.completed') {
      expect(completed[0].result.status).toBe('interrupted')
    }
  })

  it('emits single interrupted terminal event if runtime crashes mid-run', async () => {
    const dir = makeTempDir('sdk-crash-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const runtimePath = createFakeRuntimeScript(dir, 'crash-mid-run')
    const events: AgentEvent[] = []

    const session = await SessionOwner.create({
      workspaceRoot: dir,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-chat',
        apiKey: 'sk-test-1234',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath })

    await session.send({ text: 'crash' })
    await viWaitFor(() => events.some((e) => e.type === 'session.state' && e.state === 'unavailable'))
    const completed = events.filter((e) => e.type === 'run.completed')
    expect(completed).toHaveLength(1)
    if (completed[0]?.type === 'run.completed') {
      expect(completed[0].result.status).toBe('interrupted')
      expect(completed[0].result.error?.code).toBe('runtime_crashed')
    }
    await expect(session.send({ text: 'after crash' })).rejects.toBeInstanceOf(AgentSdkError)
    await session.dispose()
  })

  it('validates SessionOptions.permissionMode and tracks runtime downgrade diagnostics after ready', async () => {
    const dir = makeTempDir('sdk-perm-mode-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const model = {
      protocol: 'anthropic-messages' as const,
      baseUrl: 'https://api.deepseek.com/anthropic',
      model: 'deepseek-chat',
      apiKey: 'sk-test-1234',
      maxContextTokens: 64000,
      maxOutputTokens: 8192,
    }

    for (const invalidMode of ['acceptEdits', '', null, 123]) {
      await expect(
        SessionOwner.create({
          workspaceRoot: dir,
          persistence: 'disabled',
          permissionMode: invalidMode as never,
          model,
          onEvent: () => {},
        }, { homeDir, runtimePath: createFakeRuntimeScript(dir, 'normal') }),
      ).rejects.toMatchObject({ code: 'invalid_config' })
    }

    await expect(
      SessionOwner.create({
        workspaceRoot: dir,
        persistence: 'disabled',
        permissionMode: 'bypassPermissions',
        model,
        onEvent: () => {},
      }, { homeDir, runtimePath: createFakeRuntimeScript(dir, 'invalid-permission-ack') }),
    ).rejects.toMatchObject({ code: 'protocol_mismatch' })

    const bypassEvents: AgentEvent[] = []
    const bypassSession = await SessionOwner.create({
      workspaceRoot: dir,
      persistence: 'disabled',
      permissionMode: 'bypassPermissions',
      model,
      onEvent: (ev) => bypassEvents.push(ev),
    }, { homeDir, runtimePath: createFakeRuntimeScript(dir, 'normal') })
    expect(bypassSession.getState().permissionMode).toBe('bypassPermissions')
    await viWaitFor(() => bypassEvents.some((ev) => ev.type === 'session.state' && ev.state === 'ready'))
    expect(bypassEvents.filter((ev) => ev.type === 'diagnostic')).toHaveLength(0)
    await bypassSession.dispose()

    const downgradedEvents: AgentEvent[] = []
    let assignedSession: SessionOwner | undefined
    let diagnosticSawAssignedSession = false
    assignedSession = await SessionOwner.create({
      workspaceRoot: dir,
      persistence: 'disabled',
      permissionMode: 'bypassPermissions',
      model,
      onEvent: (ev) => {
        downgradedEvents.push(ev)
        if (ev.type === 'diagnostic' && assignedSession?.getState().permissionMode === 'default') {
          diagnosticSawAssignedSession = true
        }
      },
    }, { homeDir, runtimePath: createFakeRuntimeScript(dir, 'downgrade-bypass') })
    expect(assignedSession.getState().permissionMode).toBe('default')
    expect(downgradedEvents).toHaveLength(0)
    await viWaitFor(() => downgradedEvents.some((ev) => ev.type === 'diagnostic'))
    expect(downgradedEvents.map((ev) => ev.type)).toEqual(['session.state', 'diagnostic'])
    expect(downgradedEvents[0]).toMatchObject({ type: 'session.state', state: 'ready' })
    expect(downgradedEvents[1]).toMatchObject({ type: 'diagnostic', level: 'warn' })
    expect(diagnosticSawAssignedSession).toBe(true)
    await assignedSession.dispose()
  })
})

async function viWaitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition')
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}
