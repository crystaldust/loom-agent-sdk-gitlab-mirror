import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentSdkError, type AgentEvent } from '../../src/index.js'
import { mapRuntimeErrorCode } from '../../src/errors.js'
import {
  computeAccountKey,
  computeProjectKey,
  deriveSdkStoragePaths,
  getSessionArtifactsPath,
  getSessionEphemeralArtifactsPath,
  getSessionJournalPath,
  getSessionLockPath,
  realpathCanonical,
} from '../../src/internalDeps.js'
import { JOURNAL_FORMAT, serializeJournalRecord } from '../../src/journalSchema.js'
import { SessionDeleteParamsSchema, ThreadStartParamsSchema, ThreadStartResultSchema } from '../../src/protocol/v1.js'
import { deletePersistedSessionState, SessionOwner } from '../../src/sessionOwner.js'
import { hasPersistedSessionState, listPersistedSessions, readSessionMessages } from '../../src/sessionStore.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathCanonical(mkdtempSync(join(tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

const BASE_MODEL = {
  protocol: 'anthropic-messages' as const,
  baseUrl: 'https://api.deepseek.com/anthropic',
  model: 'deepseek-chat',
  apiKey: 'sk-recovery-unit-key',
  maxContextTokens: 64000,
  maxOutputTokens: 8192,
}

type StubMode =
  | 'normal'
  | 'unrestored-resume'
  | 'path-with-401-error'
  | 'deny-admission'
  | 'crash-before-admission'
  | 'crash-after-admission-before-finished'
  | 'crash-after-finished-before-ack'
  | 'post-seal-cancel'
  | 'persist-fail-mid-turn'
  | 'delete-busy'
  | 'hang-restore'
  | 'hang-delete'
  | 'late-admission'
  | 'late-admission-error-ack'
  | 'late-terminal-ack'

function createStubRuntimeScript(dir: string, mode: StubMode = 'normal'): string {
  const scriptPath = join(dir, `stub-runtime-${mode}-${Math.random().toString(16).slice(2)}.mjs`)
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

const mode = ${JSON.stringify(mode)}
let activeThreadId = null
let activeJournal = null
let activeArtifacts = null
let activeSessionId = null
let activeLogId = 'log-' + Date.now()
let seq = 2
let restoredFlag = false
let sealingTimer = null
let activeRunId = null
let cancelAccepted = false
let sealing = false
let beforeClose

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n')
const emitEvent = (ev) => send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: ev } })
const appendRecord = (rec) => {
  if (!activeJournal) return
  const { type, ...rest } = rec
  appendFileSync(activeJournal, JSON.stringify({ type, ...rest }) + '\\n', 'utf8')
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => {
  if (beforeClose) beforeClose()
  process.stdout.end(() => process.exit(0))
})
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 'v1',
        serverInfo: { name: 'stub-journal-runtime', version: '1.0.0' },
        capabilities: ['thread-api', 'session-journal-v1'],
      },
    })
    return
  }

  if (msg.method === 'session/delete') {
    if (mode === 'hang-delete') return
    if (mode === 'delete-busy') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: 'session_busy', message: 'Busy in other OS process' } })
      return
    }
    const home = process.env.LOOM_AGENT_SDK_HOME
    const projectsRoot = join(home, '.loom', 'projects', 'agent-sdk')
    let deleted = false
    if (existsSync(projectsRoot)) {
      for (const pk of readdirSync(projectsRoot)) {
        const jf = join(projectsRoot, pk, msg.params.sessionId + '.jsonl')
        if (existsSync(jf)) { rmSync(jf, { force: true }); deleted = true }
      }
    }
    const artDir = join(home, '.loom', 'agent-sdk', 'artifacts', msg.params.sessionId)
    if (existsSync(artDir)) { rmSync(artDir, { recursive: true, force: true }); deleted = true }
    send({ jsonrpc: '2.0', id: msg.id, result: { deleted } })
    return
  }

  if (msg.method === 'thread/start') {
    if (mode === 'hang-restore') return
    if (mode === 'path-with-401-error') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: 'session_recovery_failed', message: 'Failed to open C:\\\\dir-401-unauthorized\\\\bad.jsonl' },
      })
      return
    }
    activeThreadId = msg.params.threadId
    activeSessionId = msg.params.sessionId || activeThreadId
    if (!msg.params.disablePersistence && msg.params.journalFile) {
      activeJournal = msg.params.journalFile
      activeArtifacts = msg.params.artifactsDir
      mkdirSync(dirname(activeJournal), { recursive: true })
      mkdirSync(activeArtifacts, { recursive: true })
      if (existsSync(activeJournal)) {
        restoredFlag = true
        const firstLine = JSON.parse(require('node:fs').readFileSync(activeJournal, 'utf8').split('\\n')[0])
        activeLogId = firstLine.logId
      } else {
        restoredFlag = false
        writeFileSync(
          activeJournal,
          JSON.stringify({
            type: 'session.created',
            format: 'loom-agent-sdk-journal',
            version: 1,
            sessionId: activeSessionId,
            threadId: activeThreadId,
            logId: activeLogId,
            projectKey: msg.params.projectKey,
            workspaceRoot: msg.params.cwd,
            seq: 1,
            ts: Date.now(),
          }) + '\\n',
        )
      }
      if (mode === 'unrestored-resume') restoredFlag = false
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        threadId: activeThreadId,
        ...(activeJournal ? { logId: activeLogId } : {}),
        restored: restoredFlag,
        restoredMessageCount: 0,
      },
    })
    return
  }

  if (msg.method === 'turn/send') {
    const runId = msg.params.messageId
    activeRunId = runId
    cancelAccepted = false
    sealing = false

    if (mode === 'deny-admission') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: 'session_persistence_failed', message: 'Disk full before turn.started' } })
      return
    }
    if (mode === 'crash-before-admission') {
      process.exit(99)
      return
    }

    appendRecord({ type: 'turn.started', runId, messageId: runId, text: msg.params.text, seq: seq++, ts: Date.now() })
    if (mode === 'late-admission' || mode === 'late-admission-error-ack') {
      beforeClose = () => {
        emitEvent({ type: 'turn_accepted', logId: activeLogId, runId })
        send({ jsonrpc: '2.0', id: msg.id, ...(mode === 'late-admission'
          ? { result: { ok: true } }
          : { error: { code: 'turn_failed', message: 'Late Runtime error' } }) })
      }
      return
    }
    emitEvent({ type: 'turn_accepted', logId: activeLogId, runId })

    if (mode === 'crash-after-admission-before-finished') {
      appendRecord({ type: 'message.completed', runId, messageId: runId + ':a:1', role: 'assistant', text: 'partial block', seq: seq++, ts: Date.now() })
      emitEvent({ type: 'assistant_text', messageId: runId + ':a:1', text: 'partial block' })
      setTimeout(() => process.exit(88), 20)
      return
    }

    if (mode === 'crash-after-finished-before-ack') {
      appendRecord({ type: 'message.completed', runId, messageId: runId + ':a:1', role: 'assistant', text: 'finished on disk', seq: seq++, ts: Date.now() })
      appendRecord({ type: 'context.base', runId, seq: seq++, ts: Date.now(), messages: [] })
      appendRecord({ type: 'turn.finished', runId, status: 'completed', contextOffset: 100, seq: seq++, ts: Date.now() })
      emitEvent({ type: 'assistant_text', messageId: runId + ':a:1', text: 'finished on disk' })
      setTimeout(() => process.exit(77), 20)
      return
    }

    if (mode === 'persist-fail-mid-turn') {
      emitEvent({ type: 'assistant_text', messageId: runId + ':a:1', text: 'live text despite write fail' })
      emitEvent({ type: 'result', subtype: 'success', durationMs: 5, isError: false })
      emitEvent({ type: 'turn_finished', runId, status: 'completed', persistenceFailed: true, persistenceError: 'Simulated EIO on checkpoint fsync' })
      send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
      return
    }

    if (mode === 'post-seal-cancel') {
      emitEvent({ type: 'assistant_text', messageId: runId + ':a:1', text: 'already sealed answer' })
      sealing = true
      sealingTimer = setTimeout(() => {
        emitEvent({ type: 'result', subtype: 'success', durationMs: 5, isError: false })
        emitEvent({ type: 'turn_finished', runId, status: 'completed' })
        activeRunId = null
        send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
      }, 60)
      return
    }

    appendRecord({ type: 'message.completed', runId, messageId: runId + ':a:1', role: 'assistant', text: 'ok: ' + msg.params.text, seq: seq++, ts: Date.now() })
    appendRecord({ type: 'context.base', runId, seq: seq++, ts: Date.now(), messages: [] })
    appendRecord({ type: 'turn.finished', runId, status: 'completed', contextOffset: 100, seq: seq++, ts: Date.now() })
    emitEvent({ type: 'assistant_text', messageId: runId + ':a:1', text: 'ok: ' + msg.params.text })
    emitEvent({ type: 'result', subtype: 'success', durationMs: 5, isError: false })
    emitEvent({ type: 'turn_finished', runId, status: 'completed' })
    if (mode === 'late-terminal-ack') {
      beforeClose = () => {
        emitEvent({ type: 'turn_finished', runId, status: 'failed', errorCode: 'model_request_error' })
        send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
      }
      return
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    return
  }

  if (msg.method === 'turn/interrupt') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    }, sealing ? 70 : 5)
    return
  }

  if (msg.method === 'thread/stop') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
  }
})
`,
  )
  chmodSync(scriptPath, 0o755)
  return scriptPath
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Protocol journal schemas and error mapping', () => {
  it('enforces persisted thread/start parameters and maps error codes cleanly', () => {
    expect(ThreadStartParamsSchema.safeParse({ cwd: '/tmp/ws', modelConfig: BASE_MODEL }).success).toBe(true)
    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/tmp/ws',
        modelConfig: BASE_MODEL,
        disablePersistence: false,
      }).success,
    ).toBe(false)
    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/tmp/ws',
        modelConfig: BASE_MODEL,
        sessionId: 's1',
        persistenceMode: 'create_or_resume',
        disablePersistence: true,
      }).success,
    ).toBe(false)
    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/tmp/ws',
        modelConfig: BASE_MODEL,
        sessionId: 's1',
        persistenceMode: 'create_or_resume',
        journalFile: '/tmp/home/.loom/projects/agent-sdk/' + 'a'.repeat(64) + '/s1.jsonl',
        lockFile: '/tmp/home/.loom/agent-sdk/locks/s1.lock',
        artifactsDir: '/tmp/home/.loom/agent-sdk/artifacts/s1',
        projectKey: 'a'.repeat(64),
        disablePersistence: false,
      }).success,
    ).toBe(true)

    expect(ThreadStartResultSchema.safeParse({ threadId: 't1', logId: 'log1', restored: true, restoredMessageCount: 2 }).success).toBe(true)

    expect(mapRuntimeErrorCode('session_persistence_failed', 'Disk full')).toBe('session_persistence_failed')
    expect(mapRuntimeErrorCode('session_recovery_failed', 'C:\\401\\bad.jsonl')).toBe('session_recovery_failed')
    expect(mapRuntimeErrorCode('session_not_found', 'Missing 400 path')).toBe('session_not_found')
  })
})

describe('SessionOwner journal persistence contracts, lease, crash recovery, and sealing', () => {
  it('defaults persistence to create_or_resume and ignores external LOOM_CONFIG_DIR', async () => {
    const dir = makeTempDir('sdk-default-pers-')
    const homeDir = join(dir, 'home')
    const externalCfg = join(dir, 'external-loom-cfg')
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(externalCfg, { recursive: true })
    const prevExternal = process.env.LOOM_CONFIG_DIR
    process.env.LOOM_CONFIG_DIR = externalCfg

    try {
      const runtimePath = createStubRuntimeScript(dir, 'normal')
      const session = await SessionOwner.create(
        {
          workspaceRoot: dir,
          sessionId: 'default-persisted-1',
          model: BASE_MODEL,
          onEvent: () => {},
        },
        { homeDir, runtimePath },
      )
      expect(session.getState().persistence).toEqual({
        mode: 'create_or_resume',
        restored: false,
        restoredMessageCount: 0,
        locked: false,
      })
      await session.dispose()

      expect(await hasPersistedSessionState({ sessionId: 'default-persisted-1' }, { homeDir })).toBe(true)
      const list = await listPersistedSessions({}, { homeDir })
      expect(list.sessions.map((s) => s.sessionId)).toEqual(['default-persisted-1'])
      expect(existsSync(join(externalCfg, 'projects'))).toBe(false)
    } finally {
      if (prevExternal === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevExternal
    }
  })

  it('validates sessionId strictly across all entrypoints', async () => {
    const dir = makeTempDir('sdk-id-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const runtimePath = createStubRuntimeScript(dir, 'normal')

    for (const badId of ['UpperCase', '../escape', 'a/b', 'a\\b', 'con', 'NUL', 'com1', 'has space', '', 'a'.repeat(65)]) {
      await expect(hasPersistedSessionState({ sessionId: badId }, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
      await expect(readSessionMessages({ sessionId: badId }, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
      await expect(deletePersistedSessionState({ sessionId: badId }, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
      await expect(
        SessionOwner.create(
          { workspaceRoot: dir, model: BASE_MODEL, sessionId: badId, onEvent: () => {} },
          { homeDir, runtimePath },
        ),
      ).rejects.toMatchObject({ code: 'invalid_config' })
    }
  })

  it('enforces single active lease across same homeDir, refuses delete while active, and cleans up via Runtime delete', async () => {
    const dir = makeTempDir('sdk-lease-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const runtimePath = createStubRuntimeScript(dir, 'normal')

    const s1 = await SessionOwner.create(
      { workspaceRoot: dir, model: BASE_MODEL, sessionId: 'lease-1', onEvent: () => {} },
      { homeDir, runtimePath },
    )
    await expect(
      SessionOwner.create({ workspaceRoot: dir, model: BASE_MODEL, sessionId: 'lease-1', onEvent: () => {} }, { homeDir, runtimePath }),
    ).rejects.toMatchObject({ code: 'session_busy' })
    await expect(deletePersistedSessionState({ sessionId: 'lease-1' }, { homeDir, runtimePath })).rejects.toMatchObject({
      code: 'session_busy',
    })

    const disposePromise = s1.dispose()
    await expect(deletePersistedSessionState({ sessionId: 'lease-1' }, { homeDir, runtimePath })).rejects.toMatchObject({
      code: 'session_busy',
    })
    await disposePromise

    // External OS lock conflict also yields session_busy from deletePersistedSession
    const busyRuntime = createStubRuntimeScript(dir, 'delete-busy')
    await expect(deletePersistedSessionState({ sessionId: 'lease-1' }, { homeDir, runtimePath: busyRuntime })).rejects.toMatchObject({
      code: 'session_busy',
    })

    expect(await deletePersistedSessionState({ sessionId: 'lease-1' }, { homeDir, runtimePath })).toBe(true)
    expect(await hasPersistedSessionState({ sessionId: 'lease-1' }, { homeDir })).toBe(false)
    expect(await deletePersistedSessionState({ sessionId: 'lease-1' }, { homeDir, runtimePath })).toBe(false)
  })

  it('uses the restore budget for existing journals and reclaims the maintenance Runtime after a delete timeout', async () => {
    const dir = makeTempDir('sdk-restore-deadlines-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const options = { workspaceRoot: dir, model: BASE_MODEL, sessionId: 'same-journal', onEvent: () => {} }
    const runtimePath = createStubRuntimeScript(dir)
    const session = await SessionOwner.create(options, { homeDir, runtimePath })
    await session.dispose()

    await expect(SessionOwner.create({ ...options, runtimeTimeouts: { threadStartMs: 1200, resumeMs: 60 } }, {
      homeDir, runtimePath: createStubRuntimeScript(dir, 'hang-restore'),
    })).rejects.toMatchObject({ code: 'model_timeout', timeout: { phase: 'restore', budgetMs: 60 } })
    await expect(deletePersistedSessionState({ sessionId: options.sessionId }, {
      homeDir, runtimePath: createStubRuntimeScript(dir, 'hang-delete'), sessionDeleteTimeoutMs: 60,
    })).rejects.toMatchObject({ code: 'model_timeout', timeout: { phase: 'session_delete', budgetMs: 60 } })
    expect(await deletePersistedSessionState({ sessionId: options.sessionId }, { homeDir, runtimePath })).toBe(true)
  })

  it('reconciles one committed terminal result and drops the conflicting late frame during teardown', async () => {
    const dir = makeTempDir('sdk-late-terminal-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const sessionId = 'late-terminal'
    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: dir, model: BASE_MODEL, sessionId, onEvent: (event) => events.push(event),
    }, { homeDir, runtimePath: createStubRuntimeScript(dir, 'late-terminal-ack'), terminalAckTimeoutMs: 45 })
    try {
      const result = await session.run({ text: 'Preserve the journal outcome' })
      expect(result).toMatchObject({ status: 'completed', text: 'ok: Preserve the journal outcome' })
      expect(session.getState().lifecycle).toBe('unavailable')
      expect(events.filter((event) => event.type === 'run.completed')).toHaveLength(1)
      const page = await readSessionMessages({ sessionId }, { homeDir })
      expect(page.turns.map(({ status }) => status)).toEqual(['completed'])
    } finally {
      await session.dispose()
    }
  })

  it.each(['late-admission', 'late-admission-error-ack'] as const)('reconciles a journaled admission after a timeout with %s', async mode => {
    const dir = makeTempDir('sdk-late-admission-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })
    const sessionId = mode
    const events: AgentEvent[] = []
    let activeWhenCancelling: string | undefined
    let cancellation: Promise<{ confirmed: boolean; settled: boolean }> | undefined
    const session = await SessionOwner.create({
      workspaceRoot: dir, model: BASE_MODEL, sessionId, onEvent: (event) => {
        events.push(event)
        if (event.type === 'diagnostic' && event.details?.phase === 'turn_admission') {
          activeWhenCancelling = session.getState().activeRun?.status
          cancellation = session.cancel().then(({ confirmed }) => ({
            confirmed,
            settled: session.getState().activeRun === null,
          }))
        }
      },
    }, { homeDir, runtimePath: createStubRuntimeScript(dir, mode), turnAdmissionTimeoutMs: 45 })
    try {
      const result = await session.run({ text: 'Admission exists only in the journal until teardown' })
      expect(result).toMatchObject({ status: 'interrupted', error: { code: 'model_timeout' } })
      expect(activeWhenCancelling).toBe('admitting')
      expect(await cancellation).toEqual({ confirmed: true, settled: true })
      expect(session.getState().lifecycle).toBe('unavailable')
      expect(events.filter((event) => event.type === 'run.state' && event.status === 'started')).toHaveLength(1)
      expect(events.filter((event) => event.type === 'run.completed')).toHaveLength(1)
      const page = await readSessionMessages({ sessionId }, { homeDir })
      expect(page.turns.map(({ runId }) => runId)).toEqual([result.runId])
    } finally {
      await session.dispose()
    }
  })

  it('handles admission rejection, pre/post admission crashes, mid-turn persistence failure locking, and post-seal cancel', async () => {
    const dir = makeTempDir('sdk-sealing-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })

    // 1. Admission denied (turn.started fsync failed) -> send() rejects, NO run.state:started or run.completed, session locked
    const denyEvents: AgentEvent[] = []
    const sDeny = await SessionOwner.create(
      { workspaceRoot: dir, sessionId: 'deny-1', model: BASE_MODEL, onEvent: (e) => denyEvents.push(e) },
      { homeDir, runtimePath: createStubRuntimeScript(dir, 'deny-admission') },
    )
    await expect(sDeny.send({ text: 'fail before start' })).rejects.toMatchObject({ code: 'session_persistence_failed' })
    expect(denyEvents.some((e) => e.type === 'run.state' && e.status === 'started')).toBe(false)
    expect(denyEvents.some((e) => e.type === 'run.completed')).toBe(false)
    await sDeny.dispose()

    // 2. Crash before admission -> send() rejects without run.started or run.completed
    const crashBeforeEvents: AgentEvent[] = []
    const sCrashBefore = await SessionOwner.create(
      { workspaceRoot: dir, sessionId: 'crash-before', model: BASE_MODEL, onEvent: (e) => crashBeforeEvents.push(e) },
      { homeDir, runtimePath: createStubRuntimeScript(dir, 'crash-before-admission') },
    )
    await expect(sCrashBefore.send({ text: 'die before write' })).rejects.toMatchObject({ code: 'runtime_crashed' })
    expect(crashBeforeEvents.some((e) => e.type === 'run.state' && e.status === 'started')).toBe(false)
    expect(crashBeforeEvents.some((e) => e.type === 'run.completed')).toBe(false)
    await sCrashBefore.dispose()

    // 3. Crash after turn.started but before turn.finished -> send() resolves, finalizes interrupted
    const crashMidEvents: AgentEvent[] = []
    const sCrashMid = await SessionOwner.create(
      { workspaceRoot: dir, sessionId: 'crash-mid', model: BASE_MODEL, onEvent: (e) => crashMidEvents.push(e) },
      { homeDir, runtimePath: createStubRuntimeScript(dir, 'crash-after-admission-before-finished') },
    )
    const midRes = await sCrashMid.send({ text: 'die mid turn' })
    expect(midRes.runId).toBeTruthy()
    await new Promise((r) => setTimeout(r, 150))
    const midDone = crashMidEvents.find((e) => e.type === 'run.completed')
    expect(midDone?.type === 'run.completed' && midDone.result.status).toBe('interrupted')
    await sCrashMid.dispose()

    // 4. Crash after turn.finished(completed) written on disk before ACK -> resolves completed!
    const crashAckEvents: AgentEvent[] = []
    const sCrashAck = await SessionOwner.create(
      { workspaceRoot: dir, sessionId: 'crash-ack', model: BASE_MODEL, onEvent: (e) => crashAckEvents.push(e) },
      { homeDir, runtimePath: createStubRuntimeScript(dir, 'crash-after-finished-before-ack') },
    )
    await sCrashAck.send({ text: 'die before ack' })
    await new Promise((r) => setTimeout(r, 150))
    const ackDone = crashAckEvents.find((e) => e.type === 'run.completed')
    expect(ackDone?.type === 'run.completed' && ackDone.result.status).toBe('completed')
    await sCrashAck.dispose()

    // 5. Post-admission persistence failure delivers live completed result, emits diagnostic, and blocks next send()
    const failEvents: AgentEvent[] = []
    const sFail = await SessionOwner.create(
      { workspaceRoot: dir, sessionId: 'persist-fail', model: BASE_MODEL, onEvent: (e) => failEvents.push(e) },
      { homeDir, runtimePath: createStubRuntimeScript(dir, 'persist-fail-mid-turn') },
    )
    await sFail.send({ text: 'hello' })
    await new Promise((r) => setTimeout(r, 80))
    const failDone = failEvents.find((e) => e.type === 'run.completed')
    expect(failDone?.type === 'run.completed' && failDone.result).toMatchObject({
      status: 'completed',
      text: 'live text despite write fail',
    })
    expect(failEvents.some((e) => e.type === 'diagnostic' && e.code === 'session_persistence_failed')).toBe(true)
    await expect(sFail.send({ text: 'second turn blocked' })).rejects.toMatchObject({ code: 'session_persistence_failed' })
    await sFail.dispose()

    // 6. Post-seal cancel: confirmed: true, yet respects authoritative completed turn_finished status
    const sealEvents: AgentEvent[] = []
    const sSeal = await SessionOwner.create(
      { workspaceRoot: dir, sessionId: 'post-seal', model: BASE_MODEL, onEvent: (e) => sealEvents.push(e) },
      { homeDir, runtimePath: createStubRuntimeScript(dir, 'post-seal-cancel') },
    )
    await sSeal.send({ text: 'race seal' })
    const cancelRes = await sSeal.cancel()
    expect(cancelRes).toEqual({ confirmed: true })
    const sealDone = sealEvents.find((e) => e.type === 'run.completed')
    expect(sealDone?.type === 'run.completed' && sealDone.result.status).toBe('completed')
    await sSeal.dispose()
  })
})

describe('Adversarial recovery and lifecycle regression checks', () => {
  it('maps turn_failed RPC errors to model_request_error or tool_execution_error without runtime_crashed', () => {
    expect(mapRuntimeErrorCode('turn_failed', 'HTTP 500 Internal Server Error')).toBe('model_request_error')
    expect(mapRuntimeErrorCode('turn_failed', 'Tool Bash execution failed')).toBe('tool_execution_error')
  })

  it('handles HTTP 500 turn_failed, partial EOF fragments, pre-admission cancel, and dispose/exit race cleanly', async () => {
    const dir = makeTempDir('sdk-adv-lifecycle-')
    const homeDir = join(dir, 'home')
    mkdirSync(homeDir, { recursive: true })

    const mkScript = (name: string, body: string): string => {
      const p = join(dir, `${name}.mjs`)
      writeFileSync(
        p,
        `#!/usr/bin/env node
import { createInterface } from 'node:readline'
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const emitEvent = (ev) => send({ jsonrpc: '2.0', method: 'event', params: { threadId: activeThreadId, event: ev } })
let activeThreadId = null
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 'v1', serverInfo: { name: 'stub', version: '1' }, capabilities: ['thread-api', 'session-journal-v1'] } })
    return
  }
  if (msg.method === 'thread/start') {
    activeThreadId = msg.params.threadId
    send({ jsonrpc: '2.0', id: msg.id, result: { threadId: activeThreadId, logId: 'log-1', restored: false, restoredMessageCount: 0 } })
    return
  }
${body}
  if (msg.method === 'thread/stop') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
  }
})
`,
      )
      chmodSync(p, 0o755)
      return p
    }

    // 1. turn_failed RPC (HTTP 500) settles cleanly and dispose does not deadlock
    const rpc500Script = mkScript(
      'rpc-500',
      `  if (msg.method === 'turn/send') {
    emitEvent({ type: 'turn_accepted', logId: 'log-1', runId: msg.params.messageId })
    emitEvent({ type: 'turn_finished', runId: msg.params.messageId, status: 'failed', errorCode: 'model_request_error', errorMessage: 'Upstream HTTP 500' })
    send({ jsonrpc: '2.0', id: msg.id, error: { code: 'turn_failed', message: 'Upstream HTTP 500' } })
    return
  }`,
    )
    const s500Events: AgentEvent[] = []
    const s500 = await SessionOwner.create(
      { workspaceRoot: dir, model: BASE_MODEL, disablePersistence: true, onEvent: (e) => s500Events.push(e) },
      { homeDir, runtimePath: rpc500Script },
    )
    await s500.send({ text: 'trigger 500' })
    await new Promise((r) => setTimeout(r, 80))
    const done500 = s500Events.find((e) => e.type === 'run.completed')
    expect(done500?.type === 'run.completed' && done500.result.status).toBe('failed')
    await s500.dispose()

    // 2. Partial unterminated JSON fragment on stdout EOF must not trigger protocol_mismatch and must preserve prior line
    const partialEofScript = mkScript(
      'partial-eof',
      `  if (msg.method === 'turn/send') {
    emitEvent({ type: 'turn_accepted', logId: 'log-1', runId: msg.params.messageId })
    emitEvent({ type: 'assistant_text', messageId: msg.params.messageId + ':a:1', text: 'complete text' })
    emitEvent({ type: 'turn_finished', runId: msg.params.messageId, status: 'completed' })
    process.stdout.write('{"jsonrpc":"2.0","method":"event"')
    setTimeout(() => process.exit(77), 20)
    return
  }`,
    )
    const partialEvents: AgentEvent[] = []
    const sPartial = await SessionOwner.create(
      { workspaceRoot: dir, model: BASE_MODEL, disablePersistence: true, onEvent: (e) => partialEvents.push(e) },
      { homeDir, runtimePath: partialEofScript },
    )
    await sPartial.send({ text: 'partial eof test' })
    await new Promise((r) => setTimeout(r, 150))
    const partialDone = partialEvents.find((e) => e.type === 'run.completed')
    expect(partialDone?.type === 'run.completed' && partialDone.result.status).toBe('completed')
    expect(partialEvents.some((e) => e.type === 'diagnostic' && e.code === 'protocol_mismatch')).toBe(false)
    await sPartial.dispose()

    // 3. Pre-admission cancel (before turn_accepted) emits NO orphan cancelling/completed events if admission fails
    const preCancelScript = mkScript(
      'pre-cancel',
      `  if (msg.method === 'turn/send') {
    setTimeout(() => {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: 'session_persistence_failed', message: 'Denied on admission' } })
    }, 60)
    return
  }
  if (msg.method === 'turn/interrupt') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    return
  }`,
    )
    const preCancelEvents: AgentEvent[] = []
    const sPreCancel = await SessionOwner.create(
      { workspaceRoot: dir, model: BASE_MODEL, disablePersistence: true, onEvent: (e) => preCancelEvents.push(e) },
      { homeDir, runtimePath: preCancelScript },
    )
    const sendPromise = sPreCancel.send({ text: 'pre cancel race' })
    await new Promise((r) => setTimeout(r, 10))
    const cancelPre = await sPreCancel.cancel()
    expect(cancelPre).toEqual({ confirmed: true })
    await expect(sendPromise).rejects.toMatchObject({ code: 'session_persistence_failed' })
    expect(preCancelEvents.some((e) => e.type === 'run.state' || e.type === 'run.completed')).toBe(false)
    await sPreCancel.dispose()

    // 4. Concurrent dispose + crash does not emit post-closed session.state: unavailable
    const disposeRaceScript = mkScript(
      'dispose-race',
      `  if (msg.method === 'turn/send') {
    emitEvent({ type: 'turn_accepted', logId: 'log-1', runId: msg.params.messageId })
    return
  }`,
    )
    const raceEvents: AgentEvent[] = []
    const sRace = await SessionOwner.create(
      { workspaceRoot: dir, model: BASE_MODEL, disablePersistence: true, onEvent: (e) => raceEvents.push(e) },
      { homeDir, runtimePath: disposeRaceScript },
    )
    await sRace.send({ text: 'dispose race' })
    const raceProc = (sRace as unknown as { client: { proc?: { pid?: number } } }).client.proc
    const disposePromise = sRace.dispose()
    if (raceProc?.pid) process.kill(raceProc.pid, 'SIGKILL')
    await disposePromise
    const closedIdx = raceEvents.findIndex((e) => e.type === 'session.state' && e.state === 'closed')
    const unavailAfterClose = raceEvents.some(
      (e, idx) => idx > closedIdx && e.type === 'session.state' && e.state === 'unavailable',
    )
    expect(closedIdx).toBeGreaterThanOrEqual(0)
    expect(unavailAfterClose).toBe(false)
  })
})

describe('multi-account userId schema, fail-closed validation, and concurrent leases', () => {
  afterEach(() => {
    while (createdDirs.length > 0) {
      rmSync(createdDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('validates accountKey in protocol schemas and fails closed on invalid userId before disk mutation', async () => {
    const validKey = computeAccountKey('alice@corp.com')
    expect(SessionDeleteParamsSchema.safeParse({ sessionId: 's1', accountKey: validKey }).success).toBe(true)
    expect(SessionDeleteParamsSchema.safeParse({ sessionId: 's1', accountKey: 'bad' }).success).toBe(false)
    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/tmp/ws',
        modelConfig: BASE_MODEL,
        accountKey: validKey,
        disablePersistence: true,
        persistenceMode: 'disabled',
      }).success,
    ).toBe(true)
    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/tmp/ws',
        modelConfig: BASE_MODEL,
        accountKey: 'NOT_HEX',
        disablePersistence: true,
        persistenceMode: 'disabled',
      }).success,
    ).toBe(false)

    const dir = makeTempDir('sdk-userid-bad-')
    const nonExistentHome = join(dir, 'no-such-home')
    for (const bad of ['', '   ', 'a\0b', 'line\nbreak', null, 42, 'z'.repeat(1025)]) {
      await expect(
        SessionOwner.create(
          { workspaceRoot: dir, model: BASE_MODEL, userId: bad as never, onEvent: () => {} },
          { homeDir: nonExistentHome },
        ),
      ).rejects.toMatchObject({ code: 'invalid_config' })
      await expect(
        deletePersistedSessionState({ sessionId: 's1', userId: bad as never }, { homeDir: nonExistentHome }),
      ).rejects.toMatchObject({ code: 'invalid_config' })
    }
    expect(existsSync(nonExistentHome)).toBe(false)
  })

  it('allows concurrent persisted sessions with the same sessionId across distinct userId accounts while keeping runtime/ shared and env free of raw userId', async () => {
    const root = makeTempDir('sdk-userid-lease-')
    const ws = join(root, 'ws')
    const homeDir = join(root, 'home')
    mkdirSync(ws, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    const capturedEnvs: Array<Record<string, unknown>> = []
    const runtimeScript = join(root, 'stub-lease.mjs')
    writeFileSync(
      runtimeScript,
      `#!/usr/bin/env node
import { createInterface } from 'node:readline'
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 'v1', serverInfo: { name: 'stub', version: '1' }, capabilities: ['thread-api', 'session-journal-v1'] } })
    return
  }
  if (msg.method === 'thread/start') {
    send({ jsonrpc: '2.0', id: msg.id, result: {
      threadId: msg.params.threadId,
      logId: 'log-' + (msg.params.accountKey || 'default'),
      restored: false,
      restoredMessageCount: 0,
      _envAccountKey: process.env.LOOM_AGENT_SDK_ACCOUNT_KEY ?? null,
      _configDir: process.env.LOOM_CONFIG_DIR ?? null,
    } })
    return
  }
  if (msg.method === 'thread/stop') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
  }
})
`,
    )
    chmodSync(runtimeScript, 0o755)

    // Spy on child env via separate file per user in a wrapper stub that records LOOM_AGENT_SDK_ACCOUNT_KEY
    const envLogFile = join(root, 'envs.jsonl')
    const recordingScript = join(root, 'record-env.mjs')
    writeFileSync(
      recordingScript,
      `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
appendFileSync(${JSON.stringify(envLogFile)}, JSON.stringify({
  configDir: process.env.LOOM_CONFIG_DIR ?? null,
  accountKey: process.env.LOOM_AGENT_SDK_ACCOUNT_KEY ?? null,
}) + '\\n')
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 'v1', serverInfo: { name: 'stub', version: '1' }, capabilities: ['thread-api', 'session-journal-v1'] } })
    return
  }
  if (msg.method === 'thread/start') {
    send({ jsonrpc: '2.0', id: msg.id, result: { threadId: msg.params.threadId, logId: 'log-ok', restored: false, restoredMessageCount: 0 } })
    return
  }
  if (msg.method === 'thread/stop') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
  }
})
`,
    )
    chmodSync(recordingScript, 0o755)

    const sharedSid = 'concurrent-same-sid'
    const sDefault = await SessionOwner.create(
      { workspaceRoot: ws, model: BASE_MODEL, sessionId: sharedSid, persistence: 'create_or_resume', onEvent: () => {} },
      { homeDir, runtimePath: recordingScript },
    )
    const sAlice = await SessionOwner.create(
      { workspaceRoot: ws, model: BASE_MODEL, sessionId: sharedSid, userId: 'alice@corp.com', persistence: 'create_or_resume', onEvent: () => {} },
      { homeDir, runtimePath: recordingScript },
    )
    const sBob = await SessionOwner.create(
      { workspaceRoot: ws, model: BASE_MODEL, sessionId: sharedSid, userId: 'bob@corp.com', persistence: 'create_or_resume', onEvent: () => {} },
      { homeDir, runtimePath: recordingScript },
    )

    // Same user + same sessionId still hits session_busy
    await expect(
      SessionOwner.create(
        { workspaceRoot: ws, model: BASE_MODEL, sessionId: sharedSid, userId: 'alice@corp.com', persistence: 'create_or_resume', onEvent: () => {} },
        { homeDir, runtimePath: recordingScript },
      ),
    ).rejects.toMatchObject({ code: 'session_busy' })

    const records = readFileSync(envLogFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    for (const r of records) capturedEnvs.push(r)
    expect(capturedEnvs).toHaveLength(3)
    const sharedRuntimeDir = join(homeDir, '.loom', 'agent-sdk', 'runtime')
    expect(capturedEnvs[0]).toEqual({ configDir: sharedRuntimeDir, accountKey: null })
    expect(capturedEnvs[1]).toEqual({ configDir: sharedRuntimeDir, accountKey: computeAccountKey('alice@corp.com') })
    expect(capturedEnvs[2]).toEqual({ configDir: sharedRuntimeDir, accountKey: computeAccountKey('bob@corp.com') })
    expect(readFileSync(envLogFile, 'utf8')).not.toContain('alice@corp.com')
    expect(readFileSync(envLogFile, 'utf8')).not.toContain('bob@corp.com')

    // An old host can still be using the unsuffixed path while new instances start.
    const oldHostDir = getSessionEphemeralArtifactsPath(deriveSdkStoragePaths(homeDir, 'alice@corp.com'), sharedSid)
    mkdirSync(oldHostDir, { recursive: true })
    const oldHostFile = join(oldHostDir, 'old-host.txt')
    writeFileSync(oldHostFile, 'other host file')
    const disabled1 = await SessionOwner.create(
      { workspaceRoot: ws, model: BASE_MODEL, sessionId: sharedSid, userId: 'alice@corp.com', persistence: 'disabled', onEvent: () => {} },
      { homeDir, runtimePath: recordingScript },
    )
    const disabled2 = await SessionOwner.create(
      { workspaceRoot: ws, model: BASE_MODEL, sessionId: sharedSid, userId: 'alice@corp.com', persistence: 'disabled', onEvent: () => {} },
      { homeDir, runtimePath: recordingScript },
    )
    expect((disabled1 as unknown as { ephemeralArtifactsDir?: string }).ephemeralArtifactsDir).not.toBe(
      (disabled2 as unknown as { ephemeralArtifactsDir?: string }).ephemeralArtifactsDir,
    )
    await Promise.all([disabled1.dispose(), disabled2.dispose()])
    expect(readFileSync(oldHostFile, 'utf8')).toBe('other host file')

    // A protocol error still reports unavailable, while failed Runtime cleanup retains the lease.
    let sawUnavailableResolve!: () => void
    const sawUnavailable = new Promise<void>((resolve) => {
      sawUnavailableResolve = resolve
    })
    const protoErrScript = join(root, 'proto-err.mjs')
    writeFileSync(
      protoErrScript,
      `#!/usr/bin/env node
import { createInterface } from 'node:readline'
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 'v1', serverInfo: { name: 'stub', version: '1' }, capabilities: ['thread-api', 'session-journal-v1'] } })
    return
  }
  if (msg.method === 'thread/start') {
    send({ jsonrpc: '2.0', id: msg.id, result: { threadId: msg.params.threadId, logId: 'log-proto', restored: false, restoredMessageCount: 0 } })
    return
  }
  if (msg.method === 'turn/send') {
    process.stdout.write('not-valid-json-frame\\n')
  }
})
`,
    )
    chmodSync(protoErrScript, 0o755)
    const protoOptions = {
      workspaceRoot: ws,
      model: BASE_MODEL,
      sessionId: 'proto-lease-release',
      userId: 'alice@corp.com',
      persistence: 'create_or_resume' as const,
      onEvent: () => {},
    }
    const sProto = await SessionOwner.create(
      {
        ...protoOptions,
        onEvent: (ev) => {
          if (ev.type === 'session.state' && ev.state === 'unavailable') {
            sawUnavailableResolve()
          }
        },
      },
      { homeDir, runtimePath: protoErrScript },
    )
    const client = (sProto as unknown as { client: { dispose: () => Promise<void> } }).client
    const disposeClient = client.dispose
    client.dispose = async () => {
      throw new Error('Simulated dispose failure')
    }
    const reopen = () => SessionOwner.create(protoOptions, { homeDir, runtimePath: recordingScript })
    try {
      try {
        const send = sProto.send({ text: 'trigger protocol mismatch' })
        const rejection = expect(send).rejects.toMatchObject({ code: 'protocol_mismatch' })
        await sawUnavailable
        await rejection
        await expect(reopen()).rejects.toMatchObject({ code: 'session_busy' })
      } finally {
        client.dispose = disposeClient
      }
      const reacquired = await reopen()
      await reacquired.dispose()
    } finally {
      await Promise.all([sProto.dispose(), sDefault.dispose(), sAlice.dispose(), sBob.dispose()])
    }
  })
})
