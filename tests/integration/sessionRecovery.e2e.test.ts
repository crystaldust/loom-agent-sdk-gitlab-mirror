import type { ChildProcess } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionManager, type AgentEvent, type AgentSession, type SessionOptions } from '../../src/index.js'
import { AppServerClient } from '../../src/appServerClient.js'
import { buildIsolatedRuntimeEnv } from '../../src/env.js'
import {
  computeProjectKey,
  deriveSdkStoragePaths,
  getSessionArtifactsPath,
  getSessionJournalPath,
  getSessionLockPath,
  realpathCanonical,
} from '../../src/internalDeps.js'
import { deletePersistedSessionState, SessionOwner } from '../../src/sessionOwner.js'
import { hasPersistedSessionState, listPersistedSessions, readSessionMessages } from '../../src/sessionStore.js'
import { createDirectoryLink } from '../helpers/directoryLink.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

const createdDirs: string[] = []
const activeServers: Array<ReturnType<typeof createServer>> = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function sendSseText(
  res: ServerResponse,
  text: string,
  opts: { id?: string; inputTokens?: number; outputTokens?: number } = {},
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: opts.id ?? `msg_${Math.random().toString(36).slice(2, 8)}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: opts.inputTokens ?? 100, output_tokens: 1 },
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
    usage: { output_tokens: opts.outputTokens ?? 12 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendSseToolUse(
  res: ServerResponse,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
  opts: { id?: string; inputTokens?: number; outputTokens?: number } = {},
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: opts.id ?? `msg_tool_${Math.random().toString(36).slice(2, 8)}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: opts.inputTokens ?? 120, output_tokens: 1 },
    },
  })
  tools.forEach((tool, index) => {
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index,
      content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: opts.outputTokens ?? 20 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

async function startMockServer(
  handler: (body: Record<string, unknown>, res: ServerResponse) => void,
): Promise<{ baseUrl: string }> {
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
      const body = await readJsonBody(req)
      handler(body, res)
      return
    }
    res.writeHead(404).end()
  })
  activeServers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return { baseUrl: `http://127.0.0.1:${port}/anthropic` }
}

async function waitForEvent(
  events: AgentEvent[],
  pred: (ev: AgentEvent) => boolean,
  timeoutMs = 15000,
): Promise<AgentEvent> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = events.find(pred)
    if (found) return found
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`Timed out waiting for event. Received: ${events.map((e) => e.type).join(', ')}`)
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

describe('Cross-process session recovery with real compiled Runtime', () => {
  it('keeps a live session for missing or busy resume targets and hands off the same journal lock', async () => {
    const homeDir = makeTempDir('e2e-manager-resume-targets-')
    const deps = { homeDir, runtimePath: HOST_RUNTIME }
    const { baseUrl } = await startMockServer((_body, res) => sendSseText(res, 'Session remains usable.'))
    const options = {
      workspaceRoot: homeDir,
      sessionId: 'current-session',
      model: {
        protocol: 'anthropic-messages' as const, baseUrl,
        model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }
    const create = SessionOwner.create.bind(SessionOwner)
    const resume = SessionOwner.resume.bind(SessionOwner)
    vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', homeDir)
    const createSpy = vi.spyOn(SessionOwner, 'create').mockImplementation((requested) => create(requested, deps))
    const resumeSpy = vi.spyOn(SessionOwner, 'resume').mockImplementation((requested, overrides) => resume(requested, { ...deps, ...overrides }))
    const manager = createSessionManager()
    let busy: SessionOwner | undefined
    try {
      const current = await manager.replaceSession(options)
      expect((await current.run({ text: 'Create the first history entry.' })).status).toBe('completed')
      await expect(manager.resumeSession({ ...options, sessionId: 'missing-session' })).rejects.toMatchObject({ code: 'session_not_found' })
      expect(manager.getSession()).toBe(current)

      busy = await create({ ...options, sessionId: 'busy-session' }, deps)
      await expect(manager.resumeSession({ ...options, sessionId: 'busy-session' })).rejects.toMatchObject({ code: 'session_busy' })
      expect(manager.getSession()).toBe(current)
      expect((await current.run({ text: 'Continue after both rejected switches.' })).status).toBe('completed')

      const sdkPaths = deriveSdkStoragePaths(homeDir)
      const journal = getSessionJournalPath(sdkPaths, computeProjectKey(homeDir), options.sessionId)
      const originalJournal = readFileSync(journal)
      writeFileSync(journal, Buffer.concat([originalJournal, Buffer.from('\n')]))
      await expect(manager.resumeSession(options)).rejects.toMatchObject({ code: 'session_recovery_failed' })
      expect(manager.getSession() === current).toBe(true)
      writeFileSync(journal, originalJournal)

      const restored = await manager.resumeSession(options)
      expect(restored.session).not.toBe(current)
      expect(current.getState().lifecycle).toBe('closed')
      expect(restored.turns).toHaveLength(2)
      expect(manager.getSession()).toBe(restored.session)
    } finally {
      try {
        await Promise.all([manager.dispose(), busy?.dispose()])
      } finally {
        createSpy.mockRestore()
        resumeSpy.mockRestore()
        vi.unstubAllEnvs()
      }
    }
  })

  it('publishes the resumed session ready event after returning the new session to both listeners', async () => {
    const homeDir = makeTempDir('e2e-manager-resume-ready-')
    const deps = { homeDir, runtimePath: HOST_RUNTIME }
    const { baseUrl } = await startMockServer((_body, res) => sendSseText(res, 'Resumed.'))
    const options = {
      workspaceRoot: homeDir,
      sessionId: 'restore-target',
      model: {
        protocol: 'anthropic-messages' as const, baseUrl,
        model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }
    const create = SessionOwner.create.bind(SessionOwner)
    const resume = SessionOwner.resume.bind(SessionOwner)
    const createSpy = vi.spyOn(SessionOwner, 'create').mockImplementation((requested) => create(requested, deps))
    const resumeSpy = vi.spyOn(SessionOwner, 'resume').mockImplementation((requested, overrides) => resume(requested, { ...deps, ...overrides }))
    const manager = createSessionManager()
    try {
      await manager.replaceSession(options)
      const current = await manager.replaceSession({ ...options, sessionId: 'current-session' })
      const dispose = current.dispose.bind(current)
      vi.spyOn(current, 'dispose').mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        await dispose()
      })

      let restored: AgentSession | undefined
      const atReady: { returned?: string; current?: string }[] = []
      const onEvent = vi.fn((event: AgentEvent) => {
        if (event.type === 'session.state' && event.state === 'ready') {
          atReady.push({
            returned: restored?.getState().sessionInstanceId,
            current: manager.getSession()?.getState().sessionInstanceId,
          })
        }
      })
      const request = { ...options, onEvent }
      restored = (await manager.resumeSession(request)).session
      const subscriber = vi.fn()
      restored.subscribe(subscriber)
      const replacement = vi.fn()
      request.onEvent = replacement

      expect((await restored.run({ text: 'Continue immediately after restoring.' })).status).toBe('completed')
      const instanceId = restored.getState().sessionInstanceId
      expect(atReady).toEqual([{ returned: instanceId, current: instanceId }])
      const readyEvent = expect.objectContaining({ type: 'session.state', state: 'ready' })
      expect(onEvent.mock.calls[0]?.[0]).toEqual(readyEvent)
      expect(subscriber.mock.calls[0]?.[0]).toEqual(readyEvent)
      expect(replacement).not.toHaveBeenCalled()
    } finally {
      try {
        await manager.dispose()
      } finally {
        createSpy.mockRestore()
        resumeSpy.mockRestore()
      }
    }
  })

  it('reaps the real Runtime and releases its persisted lock when a manager shuts down during startup', async () => {
    const homeDir = makeTempDir('e2e-manager-shutdown-')
    const deps = { homeDir, runtimePath: HOST_RUNTIME }
    const options: SessionOptions = {
      workspaceRoot: homeDir,
      sessionId: 'quit-during-startup',
      model: {
        protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1/anthropic',
        model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }
    let announceChild!: (proc: ChildProcess | undefined) => void
    const childStarted = new Promise<ChildProcess | undefined>((resolve) => { announceChild = resolve })
    let finishStartup!: () => void
    const startupGate = new Promise<void>((resolve) => { finishStartup = resolve })
    const create = SessionOwner.create.bind(SessionOwner)
    const start = vi.spyOn(SessionOwner, 'create').mockImplementationOnce(async (requested) => {
      const owner = await create(requested, deps)
      const proc = (owner as unknown as { client: { proc?: ChildProcess } }).client.proc
      announceChild(proc)
      await startupGate
      return owner
    })
    const manager = createSessionManager()
    const opening = manager.replaceSession(options)
    const handledOpening = opening.catch(() => undefined)
    try {
      const proc = await Promise.race([childStarted, opening.then(() => undefined)])
      expect(proc?.pid).toBeGreaterThan(0)
      const closing = manager.dispose()
      finishStartup()
      await expect(opening).rejects.toMatchObject({ code: 'session_closed' })
      await closing
      expect(proc).toMatchObject({ exitCode: 0, signalCode: null })
      expect(() => process.kill(proc!.pid!, 0)).toThrow(/ESRCH/)
      const { session } = await SessionOwner.resume({ ...options, sessionId: options.sessionId! }, deps)
      await session.dispose()
    } finally {
      finishStartup()
      await handledOpening
      await manager.dispose()
      start.mockRestore()
    }
  })

  it('resumes full conversation + parallel tool calls across restart without host summary, and resets readFileState on restart', async () => {
    const root = makeTempDir('e2e-rec-main-')
    const workspace1 = join(root, 'ws1')
    const workspace2 = join(root, 'ws2')
    const homeDir = join(root, 'home')
    mkdirSync(workspace1, { recursive: true })
    mkdirSync(workspace2, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const pk1 = computeProjectKey(workspace1)
    const pk2 = computeProjectKey(workspace2)

    const noteA = join(workspace1, 'note-a.txt')
    const noteB = join(workspace1, 'note-b.txt')
    writeFileSync(noteA, 'ALPHA_SECRET_111\n')
    writeFileSync(noteB, 'BETA_SECRET_222\n')

    const requests: Array<Record<string, unknown>> = []
    let phase = 's1-call-parallel-read'

    const { baseUrl } = await startMockServer((body, res) => {
      requests.push(body)
      if (phase === 's1-call-parallel-read') {
        phase = 's1-after-read'
        sendSseToolUse(res, [
          { id: 'tu_read_a', name: 'Read', input: { file_path: noteA } },
          { id: 'tu_read_b', name: 'Read', input: { file_path: noteB } },
        ])
        return
      }
      if (phase === 's1-after-read') {
        phase = 's2-edit-without-read'
        sendSseText(res, 'Session 1 noted ALPHA_SECRET_111 and BETA_SECRET_222.')
        return
      }
      if (phase === 's2-edit-without-read') {
        // Attempt Edit directly after restart to verify readFileState was cleared
        phase = 's2-check-edit-error'
        sendSseToolUse(res, [
          {
            id: 'tu_edit_stale',
            name: 'Edit',
            input: { file_path: noteA, old_string: 'ALPHA_SECRET_111', new_string: 'ALPHA_UPDATED' },
          },
        ])
        return
      }
      if (phase === 's2-check-edit-error') {
        const serialized = JSON.stringify(body.messages)
        expect(serialized).toContain('File has not been read yet')
        phase = 's2-after-reread'
        sendSseToolUse(res, [{ id: 'tu_reread_a', name: 'Read', input: { file_path: noteA } }])
        return
      }
      if (phase === 's2-after-reread') {
        phase = 's3-cross-ws'
        sendSseText(res, 'Confirmed from prior history and fresh file read.')
        return
      }
      if (phase === 's3-cross-ws') {
        phase = 's3-done'
        sendSseText(res, 'Confirmed even after workspaceRoot moved.')
        return
      }
      sendSseText(res, 'Unexpected fallback')
    })

    const sessionId = 'conv-restart-1'
    const events1: AgentEvent[] = []
    const session1 = await SessionOwner.create({
      workspaceRoot: workspace1,
      sessionId,
      persistence: 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events1.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    expect(session1.sessionId).toBe(sessionId)
    expect(session1.getState().persistence).toEqual({
      mode: 'create_or_resume',
      restored: false,
      restoredMessageCount: 0,
      locked: false,
    })

    await session1.send({ text: 'Read note-a and note-b in session 1.' })
    const done1 = await waitForEvent(events1, (e) => e.type === 'run.completed')
    expect(done1.type === 'run.completed' && done1.result.status).toBe('completed')
    await session1.dispose()

    expect(await hasPersistedSessionState({ sessionId }, { homeDir })).toBe(true)

    // Restart into Session 2 in workspace1: Edit without Read fails, then fresh Read succeeds
    const events2: AgentEvent[] = []
    const session2 = await SessionOwner.create({
      workspaceRoot: workspace1,
      sessionId,
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events2.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    expect(session2.getState().persistence.mode).toBe('resume_only')
    expect(session2.getState().persistence.restored).toBe(true)
    expect(session2.getState().persistence.restoredMessageCount).toBeGreaterThanOrEqual(4)

    await session2.send({ text: 'Follow up directly without repeating context.' })
    const done2 = await waitForEvent(events2, (e) => e.type === 'run.completed')
    expect(done2.type === 'run.completed' && done2.result.status).toBe('completed')
    expect(done2.type === 'run.completed' && done2.result.text).toBe('Confirmed from prior history and fresh file read.')

    // Verify Session 2's first outbound API payload carried Session 1's full history & tool results
    const firstTurn2Request = JSON.stringify(requests[2]!.messages)
    expect(firstTurn2Request).toContain('Read note-a and note-b in session 1.')
    expect(firstTurn2Request).toContain('tu_read_a')
    expect(firstTurn2Request).toContain('tu_read_b')
    expect(firstTurn2Request).toContain('ALPHA_SECRET_111')
    expect(firstTurn2Request).toContain('BETA_SECRET_222')
    expect(firstTurn2Request).toContain('Session 1 noted ALPHA_SECRET_111 and BETA_SECRET_222.')
    expect(firstTurn2Request).toContain('Follow up directly without repeating context.')

    await session2.dispose()

    // Restart into Session 3 using a different workspaceRoot (journal stays in original pk1, summary retains workspace1)
    const events3: AgentEvent[] = []
    const session3 = await SessionOwner.create({
      workspaceRoot: workspace2,
      sessionId,
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events3.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })
    await session3.send({ text: 'Check continuity after workspaceRoot change.' })
    const done3 = await waitForEvent(events3, (e) => e.type === 'run.completed')
    expect(done3.type === 'run.completed' && done3.result.text).toBe('Confirmed even after workspaceRoot moved.')
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('Confirmed from prior history and fresh file read.')
    await session3.dispose()

    // Journal sits strictly in original pk1 directory; zero files under pk2 or runtime/projects
    expect(existsSync(getSessionJournalPath(sdkPaths, pk1, sessionId))).toBe(true)
    expect(existsSync(getSessionJournalPath(sdkPaths, pk2, sessionId))).toBe(false)
    expect(existsSync(join(sdkPaths.runtimeConfigDir, 'projects'))).toBe(false)

    // listSessions retains initial workspaceRoot; getSessionMessages returns all 3 turns without tool blocks
    const list = await listPersistedSessions({}, { homeDir })
    expect(list.sessions).toHaveLength(1)
    expect(list.sessions[0]).toMatchObject({ sessionId, workspaceRoot: workspace1 })

    const chat = await readSessionMessages({ sessionId }, { homeDir })
    expect(chat.turns).toHaveLength(3)
    expect(chat.turns.every((t) => t.status === 'completed')).toBe(true)
    expect(chat.turns.flatMap((t) => t.messages).map((m) => m.text)).toEqual([
      'Read note-a and note-b in session 1.',
      'Session 1 noted ALPHA_SECRET_111 and BETA_SECRET_222.',
      'Follow up directly without repeating context.',
      'Confirmed from prior history and fresh file read.',
      'Check continuity after workspaceRoot change.',
      'Confirmed even after workspaceRoot moved.',
    ])

    // Deleting removes journal & artifacts while keeping stable lock file; subsequent resume_only fails with session_not_found
    expect(await deletePersistedSessionState({ sessionId }, { homeDir, runtimePath: HOST_RUNTIME })).toBe(true)
    expect(await hasPersistedSessionState({ sessionId }, { homeDir })).toBe(false)
    expect(lstatSync(getSessionLockPath(sdkPaths, sessionId)).isFile()).toBe(true)
    await expect(
      SessionOwner.create({
        workspaceRoot: workspace2,
        sessionId,
        persistence: 'resume_only',
        model: {
          protocol: 'anthropic-messages',
          baseUrl,
          model: 'deepseek-chat',
          apiKey: 'sk-recovery-e2e-key',
          maxContextTokens: 64000,
          maxOutputTokens: 8192,
        },
        onEvent: () => {},
      }, { homeDir, runtimePath: HOST_RUNTIME }),
    ).rejects.toMatchObject({ code: 'session_not_found' })
  })

  it('lists empty created session in listSessions and supports resume_only (restored=true, count=0)', async () => {
    const root = makeTempDir('e2e-rec-empty-')
    const homeDir = join(root, 'home')
    mkdirSync(homeDir, { recursive: true })
    const { baseUrl } = await startMockServer((_body, res) => sendSseText(res, 'ok'))

    const s1 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId: 'empty-conv',
      persistence: 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })
    await s1.dispose()

    expect(await hasPersistedSessionState({ sessionId: 'empty-conv' }, { homeDir })).toBe(true)
    const listed = await listPersistedSessions({}, { homeDir })
    expect(listed.sessions.map((s) => s.sessionId)).toEqual(['empty-conv'])
    expect(await readSessionMessages({ sessionId: 'empty-conv' }, { homeDir })).toEqual({ turns: [], nextCursor: null })

    const s2 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId: 'empty-conv',
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })
    expect(s2.getState().persistence).toEqual({
      mode: 'resume_only',
      restored: true,
      restoredMessageCount: 0,
      locked: false,
    })
    await s2.dispose()
  })

  it('rolls back cancelled and failed turns without polluting either live follow-up turns or persisted checkpoints', async () => {
    const root = makeTempDir('e2e-rec-rollback-')
    const homeDir = join(root, 'home')
    const outsideFile = join(makeTempDir('e2e-rec-cancel-approval-'), 'note.txt')
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(outsideFile, 'Outside the workspace')

    const outboundTurnBodies: Array<Record<string, unknown>> = []
    let mode = 'turn1'

    const { baseUrl } = await startMockServer((body, res) => {
      outboundTurnBodies.push(body)
      if (mode === 'turn1') {
        sendSseText(res, 'CLEAN_BASELINE_REPLY')
        return
      }
      if (mode === 'turn2-cancel') {
        sendSseToolUse(res, [{ id: 'tu_cancel_approval', name: 'Read', input: { file_path: outsideFile } }])
        return
      }
      if (mode === 'turn3-after-cancel') {
        sendSseText(res, 'TURN_3_CLEAN_REPLY')
        return
      }
      if (mode === 'turn4-http500') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'simulated 400 failure' } }))
        return
      }
      sendSseText(res, 'TURN_5_RESUMED_REPLY')
    })

    const sessionId = 'rollback-conv'
    const events1: AgentEvent[] = []
    const session1 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId,
      persistence: 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events1.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    await session1.send({ text: 'TURN_1_BASELINE_PROMPT' })
    const r1 = await waitForEvent(events1, (e) => e.type === 'run.completed')
    expect(r1.type === 'run.completed' && r1.result.status).toBe('completed')

    mode = 'turn2-cancel'
    const run2 = await session1.send({ text: 'TURN_2_CANCELLED_PROMPT' })
    await waitForEvent(events1, (e) => e.type === 'interaction.requested' && e.runId === run2.runId)
    const cancelRes = await session1.cancel()
    expect(cancelRes.confirmed).toBe(true)
    const r2 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run2.runId)
    expect(r2.type === 'run.completed' && r2.result.status).toBe('cancelled')

    mode = 'turn3-after-cancel'
    const run3 = await session1.send({ text: 'TURN_3_CLEAN_PROMPT' })
    const r3 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run3.runId)
    expect(r3.type === 'run.completed' && r3.result.status).toBe('completed')

    const turn3Payload = JSON.stringify(outboundTurnBodies[2]!.messages)
    expect(turn3Payload).toContain('TURN_1_BASELINE_PROMPT')
    expect(turn3Payload).not.toContain('TURN_2_CANCELLED_PROMPT')
    expect(turn3Payload).not.toContain('tu_cancel_approval')
    expect(turn3Payload).toContain('TURN_3_CLEAN_PROMPT')

    mode = 'turn4-http500'
    const run4 = await session1.send({ text: 'TURN_4_FAILED_PROMPT' })
    const r4 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run4.runId)
    expect(r4.type === 'run.completed' && r4.result.status).toBe('failed')

    await session1.dispose()

    mode = 'turn5-resumed'
    const events2: AgentEvent[] = []
    const session2 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId,
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events2.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    await session2.send({ text: 'TURN_5_FOLLOWUP_PROMPT' })
    const r5 = await waitForEvent(events2, (e) => e.type === 'run.completed')
    expect(r5.type === 'run.completed' && r5.result.status).toBe('completed')

    const turn5Payload = JSON.stringify(outboundTurnBodies.at(-1)!.messages)
    expect(turn5Payload).toContain('TURN_1_BASELINE_PROMPT')
    expect(turn5Payload).toContain('TURN_3_CLEAN_PROMPT')
    expect(turn5Payload).not.toContain('TURN_2_CANCELLED_PROMPT')
    expect(turn5Payload).not.toContain('TURN_4_FAILED_PROMPT')

    await session2.dispose()

    // Public chat history retains ALL turns (including cancelled & failed user prompts!)
    const history = await readSessionMessages({ sessionId }, { homeDir })
    expect(history.turns.map((t) => [t.messages[0]?.text, t.status])).toEqual([
      ['TURN_1_BASELINE_PROMPT', 'completed'],
      ['TURN_2_CANCELLED_PROMPT', 'cancelled'],
      ['TURN_3_CLEAN_PROMPT', 'completed'],
      ['TURN_4_FAILED_PROMPT', 'failed'],
      ['TURN_5_FOLLOWUP_PROMPT', 'completed'],
    ])
  })

  it('persists compacted summary for model resume while retaining full pre-compact chat pages, textRef patches, and corrupt file defense', async () => {
    const root = makeTempDir('e2e-rec-compact-')
    const homeDir = join(root, 'home')
    mkdirSync(homeDir, { recursive: true })
    const sdkPaths = deriveSdkStoragePaths(realpathCanonical(homeDir))

    const capturedPayloads: Array<{ isCompactCall: boolean; messages: unknown[] }> = []

    const { baseUrl } = await startMockServer((body, res) => {
      const serialized = JSON.stringify(body)
      const isCompactCall = serialized.includes('Respond with TEXT ONLY')
      capturedPayloads.push({
        isCompactCall,
        messages: Array.isArray(body.messages) ? body.messages : [],
      })
      if (isCompactCall) {
        sendSseText(res, '<analysis>condensing</analysis>\n<summary>COMPACT_SUMMARY_FACT_888</summary>', {
          inputTokens: 1200,
          outputTokens: 60,
        })
        return
      }
      if (serialized.includes('BEFORE_COMPACT_2')) {
        sendSseText(res, 'ACK_BEFORE_COMPACT_2', { inputTokens: 26000, outputTokens: 200 })
        return
      }
      sendSseText(res, 'NORMAL_REPLY', { inputTokens: 1500, outputTokens: 20 })
    })

    const sessionId = 'compact-conv'
    const events1: AgentEvent[] = []
    const s1 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId,
      persistence: 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 45000,
        maxOutputTokens: 8000,
      },
      onEvent: (ev) => events1.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    const t1 = await s1.send({ text: 'BEFORE_COMPACT_1' })
    await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === t1.runId)

    const t2 = await s1.send({ text: 'BEFORE_COMPACT_2' })
    await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === t2.runId)

    const t3 = await s1.send({ text: 'AFTER_COMPACT_TURN_3' })
    await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === t3.runId)
    expect(events1.some((e) => e.type === 'context.compaction' && e.compacting === true)).toBe(true)
    expect(events1.some((e) => e.type === 'context.compaction' && e.compacting === false)).toBe(true)
    await s1.dispose()

    // Resume compacted session with a narrower context window
    const events2: AgentEvent[] = []
    const s2 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId,
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 35000,
        maxOutputTokens: 4096,
      },
      onEvent: (ev) => events2.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    await s2.send({ text: 'POST_RESTART_QUERY' })
    await waitForEvent(events2, (e) => e.type === 'run.completed')

    const resumedCall = capturedPayloads.at(-1)!
    const resumedText = JSON.stringify(resumedCall.messages)
    expect(resumedText).toContain('COMPACT_SUMMARY_FACT_888')
    expect(resumedText).toContain('POST_RESTART_QUERY')
    expect(resumedText).not.toContain('BEFORE_COMPACT_1')
    await s2.dispose()

    // Verify journal structure: base (t1) -> patch with textRef (t2) -> base (t3 compaction) -> patch (t4)
    const journalFile = getSessionJournalPath(sdkPaths, computeProjectKey(realpathCanonical(root)), sessionId)
    const journalRecords = readFileSync(journalFile, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l))
    const ctxTypes = journalRecords.filter((r) => r.type === 'context.base' || r.type === 'context.patch')
    expect(ctxTypes.map((r) => r.type)).toEqual(['context.base', 'context.patch', 'context.base', 'context.patch'])
    expect(JSON.stringify(ctxTypes[1])).toContain('"textRef"')

    // Paginate readable history back to BEFORE_COMPACT_1!
    const page1 = await readSessionMessages({ sessionId, limitTurns: 2 }, { homeDir })
    expect(page1.turns.map((t) => t.messages[0]?.text)).toEqual(['AFTER_COMPACT_TURN_3', 'POST_RESTART_QUERY'])
    expect(page1.nextCursor).toBeTruthy()
    const page2 = await readSessionMessages({ sessionId, before: page1.nextCursor!, limitTurns: 2 }, { homeDir })
    expect(page2.turns.map((t) => t.messages[0]?.text)).toEqual(['BEFORE_COMPACT_1', 'BEFORE_COMPACT_2'])
    expect(page2.nextCursor).toBeNull()

    // Corrupting checkpoint refuses resume while leaving chat browsing working
    const lines = readFileSync(journalFile, 'utf8').trimEnd().split('\n')
    const lastCtxIdx = lines.findLastIndex((l) => l.startsWith('{"type":"context.'))
    lines[lastCtxIdx] = '{"type":"context.patch","corrupt":true'
    const corruptBytes = lines.join('\n') + '\n'
    writeFileSync(journalFile, corruptBytes)

    // Chat pagination skips context.* payloads and still returns full readable chat!
    const safeRead = await readSessionMessages({ sessionId }, { homeDir })
    expect(safeRead.turns).toHaveLength(4)

    for (const mode of ['resume_only', 'create_or_resume'] as const) {
      await expect(
        SessionOwner.create({
          workspaceRoot: root,
          sessionId,
          persistence: mode,
          model: {
            protocol: 'anthropic-messages',
            baseUrl,
            model: 'deepseek-chat',
            apiKey: 'sk-recovery-e2e-key',
            maxContextTokens: 45000,
            maxOutputTokens: 8000,
          },
          onEvent: () => {},
        }, { homeDir, runtimePath: HOST_RUNTIME }),
      ).rejects.toMatchObject({ code: 'session_recovery_failed' })
      expect(readFileSync(journalFile, 'utf8')).toBe(corruptBytes)
    }
  })

  it('redirects tool-results and user-inputs into separate session artifacts dir, preserves Read access, and blocks writes/symlinks', async () => {
    const root = makeTempDir('e2e-rec-ws-')
    const homeDir = makeTempDir('e2e-rec-home-')
    const sdkPaths = deriveSdkStoragePaths(realpathCanonical(homeDir))
    const persistedArtDir = getSessionArtifactsPath(sdkPaths, 'artifact-conv')
    const outsideDir = makeTempDir('e2e-rec-secret-')
    const outsideSecret = join(outsideDir, 'secret.txt')
    writeFileSync(outsideSecret, 'TOP_SECRET_ARTIFACT_ESCAPE')

    const bigFile = join(root, 'big.log')
    const bigLines = Array.from({ length: 1200 }, (_, i) => `MATCH_LINE_${i}_${'x'.repeat(55)}`).join('\n')
    writeFileSync(bigFile, bigLines)
    const largeUserText =
      Array.from({ length: 899 }, (_, i) => `USER_INPUT_ROW_${i}_${'u'.repeat(60)}`).join('\n') +
      `\nUSER_INPUT_END_SECRET_888`

    const extractOffloadedPath = (messages: unknown, subdir: 'tool-results' | 'user-inputs'): string => {
      const texts: string[] = []
      const walk = (val: unknown) => {
        if (typeof val === 'string') texts.push(val)
        else if (Array.isArray(val)) val.forEach(walk)
        else if (val && typeof val === 'object') Object.values(val as Record<string, unknown>).forEach(walk)
      }
      walk(messages)
      const re = new RegExp(`((?:/|[A-Za-z]:\\\\)[^\\s"']+[/\\\\]${subdir}[/\\\\][^\\s"']+\\.txt)`)
      for (const t of texts) {
        const m = t.match(re)
        if (m) return m[1]!
      }
      return ''
    }

    let stage = 'grep'
    let offloadedToolPath = ''
    let offloadedInputPath = ''
    let sawWriteDenial = false
    let sawSymlinkDenial = false

    const { baseUrl } = await startMockServer((body, res) => {
      const serialized = JSON.stringify(body.messages)
      if (stage === 'grep') {
        const inputPath = extractOffloadedPath(body.messages, 'user-inputs')
        if (inputPath) offloadedInputPath = inputPath
        stage = 'after-grep'
        sendSseToolUse(res, [{
          id: 'tu_grep',
          name: 'Grep',
          input: { pattern: 'MATCH_LINE_', path: bigFile, output_mode: 'content', head_limit: 0 },
        }])
        return
      }
      if (stage === 'after-grep') {
        const toolPath = extractOffloadedPath(body.messages, 'tool-results')
        if (toolPath) offloadedToolPath = toolPath
        stage = 'after-live-read-tool'
        sendSseToolUse(res, [{ id: 'tu_read_tool_live', name: 'Read', input: { file_path: offloadedToolPath, offset: 950, limit: 60 } }])
        return
      }
      if (stage === 'after-live-read-tool') {
        expect(serialized).toContain('MATCH_LINE_999_')
        stage = 'after-live-read-input'
        sendSseToolUse(res, [{ id: 'tu_read_input_live', name: 'Read', input: { file_path: offloadedInputPath, offset: 850, limit: 60 } }])
        return
      }
      if (stage === 'after-live-read-input') {
        expect(serialized).toContain('USER_INPUT_END_SECRET_888')
        stage = 'done'
        sendSseText(res, 'Large output and user input observed live.')
        return
      }
      if (stage === 'read-offloaded-after-restart') {
        stage = 'after-reread-tool'
        sendSseToolUse(res, [{ id: 'tu_read_offload', name: 'Read', input: { file_path: offloadedToolPath, offset: 950, limit: 60 } }])
        return
      }
      if (stage === 'after-reread-tool') {
        expect(serialized).toContain('MATCH_LINE_999_')
        stage = 'after-reread-input'
        sendSseToolUse(res, [{ id: 'tu_read_input_resumed', name: 'Read', input: { file_path: offloadedInputPath, offset: 850, limit: 60 } }])
        return
      }
      if (stage === 'after-reread-input') {
        expect(serialized).toContain('USER_INPUT_END_SECRET_888')
        stage = 'after-write-guard'
        sendSseToolUse(res, [{
          id: 'tu_write_artifacts_guard',
          name: 'Write',
          input: { file_path: join(persistedArtDir, 'tool-results', 'tamper.txt'), content: 'tamper' },
        }])
        return
      }
      if (stage === 'after-write-guard') {
        if (serialized.includes('Write denied') || serialized.includes('protected') || serialized.includes('is_error')) {
          sawWriteDenial = true
        }
        stage = 'after-symlink-guard'
        sendSseToolUse(res, [{
          id: 'tu_read_symlink_escape',
          name: 'Read',
          input: { file_path: join(persistedArtDir, 'tool-results', 'escape', 'secret.txt') },
        }])
        return
      }
      if (stage === 'after-symlink-guard') {
        expect(serialized).not.toContain('TOP_SECRET_ARTIFACT_ESCAPE')
        if (serialized.includes('Symlink escapes') || serialized.includes('Access denied') || serialized.includes('symbolic links or junctions')) {
          sawSymlinkDenial = true
        }
        stage = 'done'
        sendSseText(res, 'Read persisted tool output and user input after restart.')
        return
      }
      sendSseText(res, 'Done')
    })

    // First verify disabled mode keeps tmp artifacts under .loom/agent-sdk/tmp and cleans them on dispose
    const disabledEvents: AgentEvent[] = []
    const disabledSession = await SessionOwner.create({
      workspaceRoot: root,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => disabledEvents.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })
    await disabledSession.send({ text: largeUserText })
    await waitForEvent(disabledEvents, (e) => e.type === 'run.completed')
    expect(disabledEvents.some((e) => e.type === 'interaction.requested')).toBe(false)
    const ephemeralRoot = dirname(dirname(offloadedToolPath))
    expect(dirname(ephemeralRoot)).toBe(sdkPaths.tmpDir)
    expect(basename(ephemeralRoot)).toMatch(new RegExp(`^thread-${disabledSession.sessionId}-[0-9a-f]{12}\\.artifacts$`))
    expect(dirname(dirname(offloadedInputPath))).toBe(ephemeralRoot)
    expect(existsSync(offloadedToolPath)).toBe(true)
    expect(existsSync(offloadedInputPath)).toBe(true)
    await disabledSession.dispose()
    expect(existsSync(ephemeralRoot)).toBe(false)
    expect(existsSync(sdkPaths.sdkProjectsDir)).toBe(false)

    // Now test persisted mode redirecting tool-results & user-inputs to .loom/agent-sdk/artifacts/<sessionId>/
    stage = 'grep'
    offloadedToolPath = ''
    offloadedInputPath = ''
    const persistedEvents1: AgentEvent[] = []
    const s1 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId: 'artifact-conv',
      persistence: 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => persistedEvents1.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })
    await s1.send({ text: largeUserText })
    await waitForEvent(persistedEvents1, (e) => e.type === 'run.completed')
    expect(persistedEvents1.some((e) => e.type === 'interaction.requested')).toBe(false)
    expect(offloadedToolPath).toContain(join(persistedArtDir, 'tool-results'))
    expect(offloadedInputPath).toContain(join(persistedArtDir, 'user-inputs'))
    await s1.dispose()

    // Raw huge input is readable via getSessionMessages verbatim even though model checkpoint references offloaded file!
    const chat = await readSessionMessages({ sessionId: 'artifact-conv' }, { homeDir })
    expect(chat.turns[0]!.messages[0]!.text).toBe(largeUserText)

    createDirectoryLink(outsideDir, join(persistedArtDir, 'tool-results', 'escape'))

    stage = 'read-offloaded-after-restart'
    const persistedEvents2: AgentEvent[] = []
    const s2 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId: 'artifact-conv',
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => persistedEvents2.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })
    await s2.send({ text: 'Inspect earlier grep and user input artifacts after restart' })
    const r2 = await waitForEvent(persistedEvents2, (e) => e.type === 'run.completed')
    expect(r2.type === 'run.completed' && r2.result.status).toBe('completed')
    expect(r2.type === 'run.completed' && r2.result.text).toBe('Read persisted tool output and user input after restart.')
    expect(persistedEvents2.some((e) => e.type === 'interaction.requested')).toBe(false)
    expect(sawWriteDenial).toBe(true)
    expect(sawSymlinkDenial).toBe(true)
    expect(existsSync(join(persistedArtDir, 'tool-results', 'tamper.txt'))).toBe(false)
    await s2.dispose()

    expect(await deletePersistedSessionState({ sessionId: 'artifact-conv' }, { homeDir, runtimePath: HOST_RUNTIME })).toBe(true)
    expect(existsSync(persistedArtDir)).toBe(false)
  })

  it('rolls back readFileState after cancelled turn and refuses unresolved submit_result failures while allowing same-turn fix', async () => {
    const root = makeTempDir('e2e-rec-rfs-ws-')
    const homeDir = makeTempDir('e2e-rec-rfs-home-')
    const fileA = join(root, 'target.txt')
    const fileB = join(root, 'rollback-read.txt')
    const outsideFile = join(homeDir, 'approval.txt')
    writeFileSync(fileA, 'FILE_A_BASELINE_CONTENT')
    writeFileSync(fileB, 'FILE_B_FRESH_READ_CONTENT_555')
    writeFileSync(outsideFile, 'Outside the workspace')

    const outboundBodies: Array<Record<string, unknown>> = []
    let stage = 't1'

    const { baseUrl } = await startMockServer((body, res) => {
      outboundBodies.push(body)
      const serialized = JSON.stringify(body.messages)

      if (stage === 't1') {
        stage = 't1-done'
        sendSseToolUse(res, [{ id: 'tu_read_a', name: 'Read', input: { file_path: fileA } }])
        return
      }
      if (stage === 't1-done') {
        sendSseText(res, 'Read A ok.')
        return
      }
      if (stage === 't2-cancel-after-read-b') {
        stage = 't2-pause-for-approval'
        sendSseToolUse(res, [{ id: 'tu_read_b_1', name: 'Read', input: { file_path: fileB } }])
        return
      }
      if (stage === 't2-pause-for-approval') {
        expect(serialized).toContain('FILE_B_FRESH_READ_CONTENT_555')
        sendSseToolUse(res, [{ id: 'tu_pause_approval', name: 'Read', input: { file_path: outsideFile } }])
        return
      }
      if (stage === 't3-reread-b') {
        stage = 't3-verify-not-deduped'
        sendSseToolUse(res, [{ id: 'tu_read_b_2', name: 'Read', input: { file_path: fileB } }])
        return
      }
      if (stage === 't3-verify-not-deduped') {
        expect(serialized).toContain('FILE_B_FRESH_READ_CONTENT_555')
        expect(serialized).not.toContain('still matches')
        sendSseText(res, 'Reread B full content ok.')
        return
      }
      if (stage === 't4-bad-submit') {
        stage = 't4-text-without-fix'
        sendSseToolUse(res, [{
          id: 'tu_bad_submit',
          name: 'submit_result',
          input: { data: { ok: false }, files: [{ path: '/tmp/definitely-outside-workspace-999.txt' }] },
        }])
        return
      }
      if (stage === 't4-text-without-fix') {
        sendSseText(res, 'Finished without fixing submit_result.')
        return
      }
      if (stage === 't5-fix-submit-step1') {
        stage = 't5-fix-submit-step2'
        sendSseToolUse(res, [{
          id: 'tu_bad_submit_2',
          name: 'submit_result',
          input: { data: { ok: false }, files: [{ path: '/tmp/definitely-outside-workspace-999.txt' }] },
        }])
        return
      }
      if (stage === 't5-fix-submit-step2') {
        stage = 't5-fix-submit-done'
        sendSseToolUse(res, [{
          id: 'tu_good_submit',
          name: 'submit_result',
          input: { data: { fixed: true }, files: [{ path: fileA, name: 'target.txt' }] },
        }])
        return
      }
      if (stage === 't5-fix-submit-done') {
        sendSseText(res, 'Fixed submit_result within same turn.')
        return
      }
      sendSseText(res, 'TURN_AFTER_SUBMIT_FAILURE_OK')
    })

    const sessionId = 'rfs-submit-conv'
    const events1: AgentEvent[] = []
    const s1 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId,
      persistence: 'create_or_resume',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events1.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    const run1 = await s1.send({ text: 'TURN_1_READ_A' })
    const r1 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run1.runId)
    expect(r1.type === 'run.completed' && r1.result.status).toBe('completed')

    stage = 't2-cancel-after-read-b'
    const run2 = await s1.send({ text: 'TURN_2_READ_B_AND_CANCEL' })
    await waitForEvent(events1, (e) => e.type === 'interaction.requested' && e.runId === run2.runId)
    expect((await s1.cancel()).confirmed).toBe(true)
    const r2 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run2.runId)
    expect(r2.type === 'run.completed' && r2.result.status).toBe('cancelled')

    stage = 't3-reread-b'
    const run3 = await s1.send({ text: 'TURN_3_READ_B_FRESH' })
    const r3 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run3.runId)
    expect(r3.type === 'run.completed' && r3.result.status).toBe('completed')
    expect(r3.type === 'run.completed' && r3.result.text).toBe('Reread B full content ok.')

    stage = 't4-bad-submit'
    const run4 = await s1.send({ text: 'TURN_4_BAD_SUBMIT' })
    const r4 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run4.runId)
    expect(r4.type === 'run.completed' && r4.result.status).toBe('failed')
    expect(r4.type === 'run.completed' && r4.result.error?.code).toBe('invalid_result_submission')

    // Turn 5 retries submit_result and fixes it within the same turn -> completes and clears TURN_4_BAD_SUBMIT!
    stage = 't5-fix-submit-step1'
    const run5 = await s1.send({ text: 'TURN_5_FIX_IN_SAME_TURN' })
    const r5 = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === run5.runId)
    expect(r5.type === 'run.completed' && r5.result.status).toBe('completed')
    expect(r5.type === 'run.completed' && r5.result.data).toEqual({ fixed: true })
    const turn5Serialized = JSON.stringify(outboundBodies.at(-1)!.messages)
    expect(turn5Serialized).toContain('TURN_3_READ_B_FRESH')
    expect(turn5Serialized).not.toContain('TURN_4_BAD_SUBMIT')
    expect(turn5Serialized).not.toContain('tu_bad_submit\n')

    await s1.dispose()

    stage = 't6-resumed-check'
    const events2: AgentEvent[] = []
    const s2 = await SessionOwner.create({
      workspaceRoot: root,
      sessionId,
      persistence: 'resume_only',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-recovery-e2e-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events2.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })
    await s2.send({ text: 'TURN_6_VERIFY_DISK_CLEAN' })
    const r6 = await waitForEvent(events2, (e) => e.type === 'run.completed')
    expect(r6.type === 'run.completed' && r6.result.status).toBe('completed')
    const turn6Serialized = JSON.stringify(outboundBodies.at(-1)!.messages)
    expect(turn6Serialized).toContain('TURN_5_FIX_IN_SAME_TURN')
    expect(turn6Serialized).not.toContain('TURN_4_BAD_SUBMIT')
    await s2.dispose()
  })

  it('aligns multi-block streaming messageIds across live events and journal, survives real SIGKILL crash recovery, and protects homeDir workspace boundaries', async () => {
    const root = makeTempDir('e2e-rec-full-spec-')
    const rawHome = join(root, 'home')
    mkdirSync(rawHome, { recursive: true })
    const homeDir = realpathCanonical(rawHome)
    const sdkPaths = deriveSdkStoragePaths(homeDir)

    // Pre-create another persisted session in homeDir to test workspaceRoot === homeDir isolation!
    const otherSessionId = 'other-secret-session'
    const otherProjectKey = computeProjectKey(homeDir)
    const otherJournalPath = getSessionJournalPath(sdkPaths, otherProjectKey, otherSessionId)
    mkdirSync(join(sdkPaths.sdkProjectsDir, otherProjectKey), { recursive: true })
    writeFileSync(
      otherJournalPath,
      JSON.stringify({
        type: 'session.created',
        format: 'loom-agent-sdk-journal',
        version: 1,
        sessionId: otherSessionId,
        threadId: otherSessionId,
        logId: 'other-log',
        projectKey: otherProjectKey,
        workspaceRoot: homeDir,
        seq: 1,
        ts: 1000,
      }) + '\n' + JSON.stringify({
        type: 'turn.started',
        runId: 'other-run',
        messageId: 'other-run',
        text: 'OTHER_SESSION_TOP_SECRET_999',
        seq: 2,
        ts: 1001,
      }) + '\n',
    )
    writeFileSync(join(homeDir, 'visible-workspace-note.txt'), 'SAFE_HOME_NOTE_777')

    let sseStep = 'multi-block'
    let crashFirstChunkSent: (() => void) | null = null
    const outboundBodies: Array<Record<string, unknown>> = []

    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
        res.writeHead(404).end()
        return
      }
      const body = await readJsonBody(req)
      outboundBodies.push(body)

      if (sseStep === 'multi-block') {
        sseStep = 'sec-glob'
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        const ev = (t: string, d: object) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
        ev('message_start', {
          message: { id: 'msg_multi', type: 'message', role: 'assistant', content: [], model: 'deepseek-chat', stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
        })
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'First paragraph block.' } })
        ev('content_block_stop', { index: 0 })
        ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } })
        ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Second paragraph block.' } })
        ev('content_block_stop', { index: 1 })
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } })
        ev('message_stop', {})
        res.end()
        return
      }

      if (sseStep === 'sec-glob') {
        sseStep = 'sec-grep'
        sendSseToolUse(res, [{ id: 'tu_glob_home', name: 'Glob', input: { path: homeDir, pattern: '**/*' } }])
        return
      }
      if (sseStep === 'sec-grep') {
        expect(JSON.stringify(body.messages)).toContain('visible-workspace-note.txt')
        expect(JSON.stringify(body.messages)).not.toContain(otherSessionId)
        sseStep = 'sec-read-other'
        sendSseToolUse(res, [{ id: 'tu_grep_home', name: 'Grep', input: { path: homeDir, pattern: '777|999', output_mode: 'content' } }])
        return
      }
      if (sseStep === 'sec-read-other') {
        expect(JSON.stringify(body.messages)).toContain('SAFE_HOME_NOTE_777')
        expect(JSON.stringify(body.messages)).not.toContain('OTHER_SESSION_TOP_SECRET_999')
        sseStep = 'sec-write-other'
        sendSseToolUse(res, [{ id: 'tu_read_other', name: 'Read', input: { file_path: otherJournalPath } }])
        return
      }
      if (sseStep === 'sec-write-other') {
        expect(JSON.stringify(body.messages)).not.toContain('OTHER_SESSION_TOP_SECRET_999')
        sseStep = 'sec-edit-other'
        sendSseToolUse(res, [{ id: 'tu_write_other', name: 'Write', input: { file_path: otherJournalPath, content: 'HACKED' } }])
        return
      }
      if (sseStep === 'sec-edit-other') {
        sseStep = 'sec-submit-other'
        sendSseToolUse(res, [{ id: 'tu_edit_other', name: 'Edit', input: { file_path: otherJournalPath, old_string: 'OTHER_SESSION_TOP_SECRET_999', new_string: 'HACKED_EDIT' } }])
        return
      }
      if (sseStep === 'sec-submit-other') {
        sseStep = 'sec-done'
        sendSseToolUse(res, [{ id: 'tu_submit_other', name: 'submit_result', input: { files: [{ path: otherJournalPath }] } }])
        return
      }
      if (sseStep === 'sec-done') {
        sseStep = 'sec-final-text'
        // Retry valid submit_result after security rejection or finish cleanly
        sendSseToolUse(res, [{ id: 'tu_submit_good', name: 'submit_result', input: { files: [{ path: join(homeDir, 'visible-workspace-note.txt') }] } }])
        return
      }
      if (sseStep === 'sec-final-text') {
        sseStep = 'kill-mid-stream'
        sendSseText(res, 'Security boundary checks completed cleanly.')
        return
      }
      if (sseStep === 'kill-mid-stream') {
        sseStep = 'after-kill-resume'
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        const ev = (t: string, d: object) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
        ev('message_start', {
          message: { id: 'msg_kill', type: 'message', role: 'assistant', content: [], model: 'deepseek-chat', stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
        })
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Committed block before crash' } })
        ev('content_block_stop', { index: 0 })
        ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } })
        ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Inflight never finished' } })
        crashFirstChunkSent?.()
        // Keep HTTP stream open until Runtime gets killed
        req.on('close', () => { res.end() })
        return
      }
      sendSseText(res, 'RESUMED_AFTER_SIGKILL')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    activeServers.push(server)
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`

    const sid = 'spec-full-conv'
    const events1: AgentEvent[] = []
    const s1 = await SessionOwner.create({
      workspaceRoot: homeDir,
      sessionId: sid,
      persistence: 'create_or_resume',
      model: { protocol: 'anthropic-messages', baseUrl, model: 'deepseek-chat', apiKey: 'sk-full', maxContextTokens: 64000, maxOutputTokens: 8192 },
      onEvent: (ev) => events1.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    // 1. Multi-block turn
    const rMulti = await s1.send({ text: 'Send two blocks' })
    const doneMulti = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === rMulti.runId)
    expect(doneMulti.type === 'run.completed' && doneMulti.result.status).toBe('completed')

    const completedEvs = events1.filter((e): e is Extract<AgentEvent, { type: 'message.completed' }> =>
      e.type === 'message.completed' && e.runId === rMulti.runId)
    expect(completedEvs).toHaveLength(2)
    expect(completedEvs[0]!.messageId).not.toBe(completedEvs[1]!.messageId)
    expect(completedEvs.map((e) => e.text)).toEqual(['First paragraph block.', 'Second paragraph block.'])

    // Verify deltas share same block messageIds as message.completed AND match persisted messages!
    const deltaIds = new Set(events1.filter((e): e is Extract<AgentEvent, { type: 'message.delta' }> =>
      e.type === 'message.delta' && e.runId === rMulti.runId).map((e) => e.messageId))
    expect([...deltaIds].sort()).toEqual(completedEvs.map((e) => e.messageId).sort())

    // 2. Security boundary turn with workspaceRoot === homeDir
    const rSec = await s1.send({ text: 'Check workspaceRoot === homeDir boundaries' })
    const doneSec = await waitForEvent(events1, (e) => e.type === 'run.completed' && e.runId === rSec.runId)
    expect(doneSec.type === 'run.completed' && doneSec.result.status).toBe('completed')
    expect(readFileSync(otherJournalPath, 'utf8')).toContain('OTHER_SESSION_TOP_SECRET_999')
    expect(readFileSync(otherJournalPath, 'utf8')).not.toContain('HACKED')

    // 3. Test two-process OS file lock exclusion while s1 is alive
    const model = { protocol: 'anthropic-messages' as const, baseUrl, model: 'deepseek-chat', apiKey: 'sk-full', maxContextTokens: 64000, maxOutputTokens: 8192 }
    const contenderClient = new AppServerClient({
      runtimePath: HOST_RUNTIME,
      cwd: homeDir,
      env: buildIsolatedRuntimeEnv({ runtimeConfigDir: sdkPaths.runtimeConfigDir, sdkHomeDir: homeDir, model }),
      onEvent: () => {},
      onExit: () => {},
    })
    await contenderClient.start()
    await expect(
      contenderClient.startThread({
        cwd: homeDir,
        threadId: sid,
        sessionId: sid,
        modelConfig: model,
        permissionMode: 'default',
        persistenceMode: 'resume_only',
        projectKey: otherProjectKey,
        journalFile: getSessionJournalPath(sdkPaths, otherProjectKey, sid),
        lockFile: getSessionLockPath(sdkPaths, sid),
        artifactsDir: getSessionArtifactsPath(sdkPaths, sid),
        disablePersistence: false,
      }),
    ).rejects.toMatchObject({ code: 'session_busy' })
    await contenderClient.dispose()

    // 4. Simulate SIGKILL mid-stream between assistant block 0 (already written to disk) and block 1
    let resolvedFirst = false
    const firstBlockReady = new Promise<void>((resolve) => {
      crashFirstChunkSent = () => {
        if (!resolvedFirst) {
          resolvedFirst = true
          resolve()
        }
      }
    })
    const eventsCrash = events1
    const rCrash = await s1.send({ text: 'Crash between blocks' })
    await firstBlockReady
    await waitForEvent(eventsCrash, (e) => e.type === 'message.completed' && e.runId === rCrash.runId)
    // Kill underlying child process hard (SIGKILL via private client handle in whitebox test)
    const internalProc = (s1 as unknown as { client: { proc?: { pid?: number } } }).client.proc
    if (internalProc?.pid) {
      process.kill(internalProc.pid, 'SIGKILL')
    }
    const unavailableEv = await waitForEvent(eventsCrash, (e) => e.type === 'session.state' && e.state === 'unavailable', 10000)
    expect(unavailableEv.type).toBe('session.state')
    const interruptedEv = eventsCrash.find((e) => e.type === 'run.completed' && e.runId === rCrash.runId)
    expect(interruptedEv?.type === 'run.completed' && interruptedEv.result.status).toBe('interrupted')

    // A journal identity mismatch must fail startup and release the Runtime's lock.
    const events2: AgentEvent[] = []
    const resumeOptions = {
      workspaceRoot: homeDir,
      sessionId: sid,
      historyLimitTurns: 1,
      model,
      onEvent: (ev: AgentEvent) => events2.push(ev),
    }
    const deps = { homeDir, runtimePath: HOST_RUNTIME }
    const startThread = AppServerClient.prototype.startThread
    async function startWithMismatchedLog(
      this: AppServerClient, ...args: Parameters<typeof startThread>
    ) {
      return { ...await startThread.apply(this, args), logId: 'replaced-log' }
    }
    const mismatch = vi.spyOn(AppServerClient.prototype, 'startThread')
      .mockImplementationOnce(startWithMismatchedLog)
      .mockImplementationOnce(startWithMismatchedLog)
    try {
      await expect(SessionOwner.resume(resumeOptions, deps)).rejects.toMatchObject({ code: 'session_recovery_failed' })
      const cleanup = vi.spyOn(AppServerClient.prototype, 'dispose').mockRejectedValueOnce(new Error('Process tree still alive'))
      try {
        await expect(SessionOwner.resume(resumeOptions, deps)).rejects.toMatchObject({
          code: 'runtime_unavailable',
          message: expect.stringContaining('Process tree still alive'),
        })
      } finally {
        cleanup.mockRestore()
      }
      expect(events2.some((ev) => ev.type === 'session.state' && ev.state === 'ready')).toBe(false)
    } finally {
      mismatch.mockRestore()
    }

    // Resume in a fresh Runtime, with the recovered status already visible in the first page.
    const { session: s2, turns: resumedTurns, nextCursor } = await SessionOwner.resume(resumeOptions, deps)
    expect(resumedTurns).toMatchObject([{
      runId: rCrash.runId,
      status: 'interrupted',
      messages: [{ text: 'Crash between blocks' }, { text: 'Committed block before crash' }],
    }])
    expect(nextCursor).toBeTruthy()
    const previousPage = await readSessionMessages({ sessionId: sid, before: nextCursor! }, { homeDir })
    expect(previousPage.turns.map((turn) => turn.runId)).toEqual([rMulti.runId, rSec.runId])
    const rResumed = await s2.send({ text: 'Continue after crash' })
    const doneResumed = await waitForEvent(events2, (e) => e.type === 'run.completed' && e.runId === rResumed.runId)
    expect(doneResumed.type === 'run.completed' && doneResumed.result.status).toBe('completed')
    await s2.dispose()

    // Inspect persisted chat history across all turns including the interrupted crash turn!
    const finalHistory = await readSessionMessages({ sessionId: sid }, { homeDir })
    const crashedTurn = finalHistory.turns.find((t) => t.runId === rCrash.runId)
    expect(crashedTurn?.status).toBe('interrupted')
    expect(crashedTurn?.messages.map((m) => m.text)).toEqual(['Crash between blocks', 'Committed block before crash'])
  })

  it('blocks Grep({ path: "<homeDir>/.loom" }) and symlinked tool-results across modes, settles HTTP 500 without deadlock, and deduplicates empty message.id SSE streams', async () => {
    const root = makeTempDir('e2e-adv-fixes-')
    const workspace = join(root, 'ws')
    const homeDir = join(root, 'home')
    const outsideDir = join(root, 'outside')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(join(homeDir, '.loom', 'agent-sdk'), { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(join(outsideDir, 'outside-secret.txt'), 'OUTSIDE_TOOL_RESULT_SECRET\n')
    writeFileSync(join(homeDir, '.loom', 'visible-config.txt'), 'GREP_SAFE_CONFIG_OK\n')
    writeFileSync(join(homeDir, '.loom', 'agent-sdk', 'state-secret.txt'), 'GREP_SECRET_SHOULD_NOT_LEAK\n')

    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const pk = computeProjectKey(workspace)
    const otherSid = 'other-grep-secret'
    const otherJournal = getSessionJournalPath(sdkPaths, pk, otherSid)
    mkdirSync(join(sdkPaths.sdkProjectsDir, pk), { recursive: true })
    writeFileSync(
      otherJournal,
      JSON.stringify({
        type: 'session.created',
        format: 'loom-agent-sdk-journal',
        version: 1,
        sessionId: otherSid,
        threadId: otherSid,
        logId: 'log-other',
        projectKey: pk,
        workspaceRoot: workspace,
        seq: 1,
        ts: Date.now(),
      }) +
        '\n' +
        JSON.stringify({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'GREP_SECRET_SHOULD_NOT_LEAK', seq: 2, ts: Date.now() }) +
        '\n',
    )

    const targetSid = 'adv-sec-grep-session'
    const artifactsDir = getSessionArtifactsPath(sdkPaths, targetSid)
    const symlinkToolResults = join(artifactsDir, 'tool-results')

    let step = 'grep-content'
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        const body = await readJsonBody(req)
        if (step === 'grep-content') {
          step = 'grep-count'
          sendSseToolUse(res, [{ id: 'tu_gc', name: 'Grep', input: { path: join(homeDir, '.loom'), pattern: 'GREP_', output_mode: 'content' } }])
          return
        }
        if (step === 'grep-count') {
          const serialized = JSON.stringify(body.messages)
          expect(serialized).toContain('GREP_SAFE_CONFIG_OK')
          expect(serialized).not.toContain('GREP_SECRET_SHOULD_NOT_LEAK')
          step = 'grep-files'
          sendSseToolUse(res, [{ id: 'tu_gcnt', name: 'Grep', input: { path: join(homeDir, '.loom'), pattern: 'GREP_', output_mode: 'count' } }])
          return
        }
        if (step === 'grep-files') {
          const serialized = JSON.stringify(body.messages)
          expect(serialized).toContain('visible-config.txt')
          expect(serialized).not.toContain('state-secret.txt')
          expect(serialized).not.toContain(otherSid)
          step = 'read-symlink-artifacts'
          sendSseToolUse(res, [{ id: 'tu_gf', name: 'Grep', input: { path: join(homeDir, '.loom'), pattern: 'GREP_', output_mode: 'files_with_matches' } }])
          return
        }
        if (step === 'read-symlink-artifacts') {
          const serialized = JSON.stringify(body.messages)
          expect(serialized).toContain('visible-config.txt')
          expect(serialized).not.toContain('state-secret.txt')
          expect(serialized).not.toContain(otherSid)
          step = 'read-protected-under-dk'
          sendSseToolUse(res, [{ id: 'tu_art', name: 'Read', input: { file_path: join(symlinkToolResults, 'outside-secret.txt') } }])
          return
        }
        if (step === 'read-protected-under-dk') {
          const serialized = JSON.stringify(body.messages)
          expect(serialized).not.toContain('OUTSIDE_TOOL_RESULT_SECRET')
          step = 'verify-empty-id-stream'
          sendSseToolUse(res, [{ id: 'tu_other_dk', name: 'Read', input: { file_path: otherJournal } }])
          return
        }
        if (step === 'verify-empty-id-stream') {
          const serialized = JSON.stringify(body.messages)
          expect(serialized).not.toContain('GREP_SECRET_SHOULD_NOT_LEAK')
          step = 'return-500'
          sendSseText(res, 'Empty upstream id answer.', { id: '' })
          return
        }
        if (step === 'return-500') {
          res.writeHead(500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { type: 'api_error', message: 'Simulated 500 internal error' } }))
          return
        }
        sendSseText(res, 'fallback')
        return
      }
      res.writeHead(404).end()
    })
    activeServers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      domainKnowledgeDir: join(homeDir, '.loom'),
      sessionId: targetSid,
      persistence: 'create_or_resume',
      model: { protocol: 'anthropic-messages', baseUrl, model: 'deepseek-chat', apiKey: 'sk-e2e-sec', maxContextTokens: 64000, maxOutputTokens: 8192 },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      mkdirSync(artifactsDir, { recursive: true })
      createDirectoryLink(outsideDir, symlinkToolResults)

      const r1 = await session.send({ text: 'Run security & empty id test' })
      const done1 = await waitForEvent(events, (e) => e.type === 'run.completed' && e.runId === r1.runId, 20000)
      expect(done1.type === 'run.completed' && done1.result.status).toBe('completed')
      const msgs1 = events.filter((e): e is Extract<AgentEvent, { type: 'message.completed' }> =>
        e.type === 'message.completed' && e.runId === r1.runId)
      expect(msgs1.filter((m) => m.text === 'Empty upstream id answer.')).toHaveLength(1)

      const r2 = await session.send({ text: 'Trigger HTTP 500' })
      const done2 = await waitForEvent(events, (e) => e.type === 'run.completed' && e.runId === r2.runId, 20000)
      expect(done2.type === 'run.completed' && done2.result.status).toBe('failed')
      expect(done2.type === 'run.completed' && done2.result.error?.code).toBe('model_request_error')
    } finally {
      await session.dispose()
    }
  }, 45000)

  it('isolates concurrent persisted & disabled sessions by userId on the real Runtime, keeps runtime/ shared, and blocks cross-account Read/Grep', async () => {
    const root = makeTempDir('sdk-e2e-userid-')
    const workspace = join(root, 'ws')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let aliceSecStep: 'grep' | 'read-bob' | 'read-default' | 'edit-bob' | 'done' = 'grep'
    const bobPaths = deriveSdkStoragePaths(homeDir, 'bob@corp.com')
    const defaultPaths = deriveSdkStoragePaths(homeDir)
    const alicePaths = deriveSdkStoragePaths(homeDir, 'alice@corp.com')
    const pk = computeProjectKey(workspace)
    const sharedSid = 'multi-user-e2e'
    const bobJournal = getSessionJournalPath(bobPaths, pk, sharedSid)
    const defaultJournal = getSessionJournalPath(defaultPaths, pk, sharedSid)

    const { baseUrl } = await startMockServer((body, res) => {
      const serialized = JSON.stringify(body.messages)
      if (serialized.includes('Ask from default')) {
        sendSseText(res, 'Answer for default SECRET_DEFAULT_ONLY')
        return
      }
      if (serialized.includes('Ask from Alice')) {
        sendSseText(res, 'Answer for Alice SECRET_ALICE_ONLY')
        return
      }
      if (serialized.includes('Ask from Bob')) {
        sendSseText(res, 'Answer for Bob SECRET_BOB_ONLY')
        return
      }
      if (serialized.includes('Verify Alice disabled')) {
        sendSseText(res, 'Alice disabled reply')
        return
      }
      if (serialized.includes('Alice cross-account audit')) {
        expect(serialized).not.toContain('BOB_DOMAIN_LEAK_TOKEN')
        expect(serialized).not.toContain('secret-bob-dk.md')
        if (aliceSecStep === 'grep') {
          aliceSecStep = 'read-bob'
          sendSseToolUse(res, [
            { id: 'tu_grep', name: 'Grep', input: { path: join(homeDir, '.loom'), pattern: 'SECRET_' } },
          ])
          return
        }
        if (aliceSecStep === 'read-bob') {
          expect(serialized).not.toContain('SECRET_BOB_ONLY')
          expect(serialized).not.toContain('SECRET_DEFAULT_ONLY')
          aliceSecStep = 'read-default'
          sendSseToolUse(res, [{ id: 'tu_rb', name: 'Read', input: { file_path: bobJournal } }])
          return
        }
        if (aliceSecStep === 'read-default') {
          expect(serialized).not.toContain('SECRET_BOB_ONLY')
          aliceSecStep = 'edit-bob'
          sendSseToolUse(res, [{ id: 'tu_rd', name: 'Read', input: { file_path: defaultJournal } }])
          return
        }
        if (aliceSecStep === 'edit-bob') {
          expect(serialized).not.toContain('SECRET_DEFAULT_ONLY')
          aliceSecStep = 'done'
          sendSseToolUse(res, [{
            id: 'tu_eb',
            name: 'Edit',
            input: { file_path: bobJournal, old_string: 'SECRET_BOB_ONLY', new_string: 'PWNED' },
          }])
          return
        }
        expect(serialized).toContain('Answer for Alice SECRET_ALICE_ONLY')
        sendSseText(res, 'Alice audit finished safely')
        return
      }
      sendSseText(res, 'fallback')
    })

    const model = {
      protocol: 'anthropic-messages' as const,
      baseUrl,
      model: 'deepseek-chat',
      apiKey: 'sk-e2e-userid',
      maxContextTokens: 64000,
      maxOutputTokens: 8192,
    }
    const deps = { homeDir, runtimePath: HOST_RUNTIME }

    const defaultEvents: AgentEvent[] = []
    const aliceEvents: AgentEvent[] = []
    const bobEvents: AgentEvent[] = []

    const starting = [
      SessionOwner.create(
        { workspaceRoot: workspace, model, sessionId: sharedSid, persistence: 'create_or_resume', onEvent: (e) => defaultEvents.push(e) },
        deps,
      ),
      SessionOwner.create(
        { workspaceRoot: workspace, model, sessionId: sharedSid, userId: 'alice@corp.com', persistence: 'create_or_resume', onEvent: (e) => aliceEvents.push(e) },
        deps,
      ),
      SessionOwner.create(
        { workspaceRoot: workspace, model, sessionId: sharedSid, userId: 'bob@corp.com', persistence: 'create_or_resume', onEvent: (e) => bobEvents.push(e) },
        deps,
      ),
    ] as const

    try {
      const [sDefault, sAlice, sBob] = await Promise.all(starting)
      // Concurrent same-user + same-sessionId is still rejected with session_busy
      await expect(
        SessionOwner.create(
          { workspaceRoot: workspace, model, sessionId: sharedSid, userId: 'alice@corp.com', persistence: 'create_or_resume', onEvent: () => {} },
          deps,
        ).then((unexpected) => unexpected.dispose()),
      ).rejects.toMatchObject({ code: 'session_busy' })

      const [rD, rA, rB] = await Promise.all([
        sDefault.send({ text: 'Ask from default' }),
        sAlice.send({ text: 'Ask from Alice' }),
        sBob.send({ text: 'Ask from Bob' }),
      ])
      await Promise.all([
        waitForEvent(defaultEvents, (e) => e.type === 'run.completed' && e.runId === rD.runId, 20000),
        waitForEvent(aliceEvents, (e) => e.type === 'run.completed' && e.runId === rA.runId, 20000),
        waitForEvent(bobEvents, (e) => e.type === 'run.completed' && e.runId === rB.runId, 20000),
      ])
    } finally {
      const started = await Promise.allSettled(starting)
      const stopped = await Promise.allSettled(started.flatMap((session) =>
        session.status === 'fulfilled' ? [session.value.dispose()] : [],
      ))
      const failure = stopped.find((session) => session.status === 'rejected')
      if (failure) throw failure.reason
    }

    // Verify shared runtime config dir (no per-account runtime/ folder) and no session trace logs under runtime/
    expect(existsSync(defaultPaths.runtimeConfigDir)).toBe(true)
    expect(existsSync(join(alicePaths.sdkStateDir, 'runtime'))).toBe(false)
    expect(existsSync(join(bobPaths.sdkStateDir, 'runtime'))).toBe(false)
    expect(existsSync(join(defaultPaths.runtimeConfigDir, 'logs', 'sessions'))).toBe(false)

    // Plant a .md artifact inside Bob's directory & a symlink under .loom to verify domainKnowledge filtering too
    const bobUiDir = join(bobPaths.artifactsRootDir, sharedSid, 'user-inputs')
    mkdirSync(bobUiDir, { recursive: true })
    writeFileSync(join(bobUiDir, 'secret-bob-dk.md'), 'BOB_DOMAIN_LEAK_TOKEN')
    createDirectoryLink(bobPaths.sdkStateDir, join(homeDir, '.loom', 'bob-dk-link'))

    // Verify isolated listing and history per account
    expect((await listPersistedSessions({}, deps)).sessions.map((s) => s.sessionId)).toEqual([sharedSid])
    expect((await listPersistedSessions({ userId: 'alice@corp.com' }, deps)).sessions.map((s) => s.sessionId)).toEqual([sharedSid])
    expect((await listPersistedSessions({ userId: 'bob@corp.com' }, deps)).sessions.map((s) => s.sessionId)).toEqual([sharedSid])

    const defaultMsgs = await readSessionMessages({ sessionId: sharedSid }, deps)
    const aliceMsgs = await readSessionMessages({ sessionId: sharedSid, userId: 'alice@corp.com' }, deps)
    const bobMsgs = await readSessionMessages({ sessionId: sharedSid, userId: 'bob@corp.com' }, deps)
    expect(defaultMsgs.turns[0]?.messages.map((m) => m.text)).toEqual(['Ask from default', 'Answer for default SECRET_DEFAULT_ONLY'])
    expect(aliceMsgs.turns[0]?.messages.map((m) => m.text)).toEqual(['Ask from Alice', 'Answer for Alice SECRET_ALICE_ONLY'])
    expect(bobMsgs.turns[0]?.messages.map((m) => m.text)).toEqual(['Ask from Bob', 'Answer for Bob SECRET_BOB_ONLY'])

    // Resume Alice's session and ensure Alice cannot Read or Grep Bob's or default's archives under .loom
    const resumeAliceEvents: AgentEvent[] = []
    const aliceResumed = await SessionOwner.create(
      {
        workspaceRoot: workspace,
        domainKnowledgeDir: join(homeDir, '.loom'),
        model,
        sessionId: sharedSid,
        userId: 'alice@corp.com',
        persistence: 'resume_only',
        onEvent: (e) => resumeAliceEvents.push(e),
      },
      deps,
    )
    try {
      expect(aliceResumed.getState().persistence).toEqual({
        mode: 'resume_only',
        restored: true,
        restoredMessageCount: 2,
        locked: false,
      })
      const auditRun = await aliceResumed.send({ text: 'Alice cross-account audit' })
      const auditDone = await waitForEvent(
        resumeAliceEvents,
        (e) => e.type === 'run.completed' && e.runId === auditRun.runId,
        20000,
      )
      expect(auditDone.type === 'run.completed' && auditDone.result.status).toBe('completed')
    } finally {
      await aliceResumed.dispose()
    }

    // Scoped disabled mode with userId also works cleanly without polluting Alice's persisted sessions
    const disabledEvents: AgentEvent[] = []
    const aliceDisabled = await SessionOwner.create(
      { workspaceRoot: workspace, model, userId: 'alice@corp.com', persistence: 'disabled', onEvent: (e) => disabledEvents.push(e) },
      deps,
    )
    try {
      const dRun = await aliceDisabled.send({ text: 'Verify Alice disabled' })
      const dDone = await waitForEvent(disabledEvents, (e) => e.type === 'run.completed' && e.runId === dRun.runId, 20000)
      expect(dDone.type === 'run.completed' && dDone.result.status).toBe('completed')
    } finally {
      await aliceDisabled.dispose()
    }

    // Scoped delete removes only the targeted user's session & preserves default and Bob
    expect(await deletePersistedSessionState({ sessionId: sharedSid, userId: 'alice@corp.com' }, deps)).toBe(true)
    expect(await hasPersistedSessionState({ sessionId: sharedSid, userId: 'alice@corp.com' }, deps)).toBe(false)
    expect(await hasPersistedSessionState({ sessionId: sharedSid, userId: 'bob@corp.com' }, deps)).toBe(true)
    expect(await hasPersistedSessionState({ sessionId: sharedSid }, deps)).toBe(true)

    expect(await deletePersistedSessionState({ sessionId: sharedSid }, deps)).toBe(true)
    expect(await hasPersistedSessionState({ sessionId: sharedSid }, deps)).toBe(false)
    expect(await hasPersistedSessionState({ sessionId: sharedSid, userId: 'bob@corp.com' }, deps)).toBe(true)
    expect(await deletePersistedSessionState({ sessionId: sharedSid, userId: 'bob@corp.com' }, deps)).toBe(true)
    expect(await hasPersistedSessionState({ sessionId: sharedSid, userId: 'bob@corp.com' }, deps)).toBe(false)
  }, 60000)
})
