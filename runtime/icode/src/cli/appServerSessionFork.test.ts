import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createThreadState, disposeThreadState, getSessionId } from '../bootstrap/state.js'
import { runInThread } from '../bootstrap/threadContext.js'
import { createUserMessage, createAssistantMessage } from '../utils/messages.js'
import {
  flushSessionStorage,
  getProjectDir,
  getTranscriptPath,
  recordTranscript,
} from '../utils/sessionStorage.js'
import { captureConversationCheckpoint } from '../services/conversationFork/snapshot.js'
import { AppServerNormalizer } from './appServerNormalizer.js'
import { harness, noopRunner, until } from './appServerDaemonTestHarness.js'
import { createProductionTurnRunner, type DaemonRuntime } from './appServerTurnRunner.js'
import { getDefaultAppState } from '../state/AppStateStore.js'

const tempRoots: string[] = []
const previousConfigDir = process.env.LOOM_CONFIG_DIR
const previousTestPersistence = process.env.TEST_ENABLE_SESSION_PERSISTENCE

afterEach(async () => {
  if (previousConfigDir === undefined) {
    delete process.env.LOOM_CONFIG_DIR
  } else {
    process.env.LOOM_CONFIG_DIR = previousConfigDir
  }
  if (previousTestPersistence === undefined) {
    delete process.env.TEST_ENABLE_SESSION_PERSISTENCE
  } else {
    process.env.TEST_ENABLE_SESSION_PERSISTENCE = previousTestPersistence
  }
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('appServerSessionFork', () => {
  it('isolates Project sessionFile and pendingEntries across concurrent daemon threads', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'daemon-fork-isolation-')))
    tempRoots.push(base)
    process.env.LOOM_CONFIG_DIR = join(base, 'config')
    process.env.TEST_ENABLE_SESSION_PERSISTENCE = '1'
    const cwd = join(base, 'workspace')
    await mkdir(cwd, { recursive: true })

    const threadA = `thread-a-${randomUUID()}`
    const threadB = `thread-b-${randomUUID()}`
    createThreadState(threadA, { cwd })
    createThreadState(threadB, { cwd })

    try {
      let pathA = ''
      let pathB = ''
      let sessionIdA = ''
      let sessionIdB = ''

      await Promise.all([
        runInThread({ threadId: threadA }, async () => {
          sessionIdA = getSessionId()
          pathA = getTranscriptPath()
          const userA = createUserMessage({ content: 'Question from thread A' })
          const assistantA = createAssistantMessage({ content: 'Answer for thread A' })
          await recordTranscript([userA, assistantA])
          await flushSessionStorage()
        }),
        runInThread({ threadId: threadB }, async () => {
          sessionIdB = getSessionId()
          pathB = getTranscriptPath()
          const userB = createUserMessage({ content: 'Question from thread B' })
          const assistantB = createAssistantMessage({ content: 'Answer for thread B' })
          await recordTranscript([userB, assistantB])
          await flushSessionStorage()
        }),
      ])

      expect(sessionIdA).not.toBe(sessionIdB)
      expect(pathA).not.toBe(pathB)

      const contentA = await readFile(pathA, 'utf8')
      const contentB = await readFile(pathB, 'utf8')
      expect(contentA).toContain('Question from thread A')
      expect(contentA).not.toContain('Question from thread B')
      expect(contentB).toContain('Question from thread B')
      expect(contentB).not.toContain('Question from thread A')
    } finally {
      disposeThreadState(threadA)
      disposeThreadState(threadB)
    }
  })

  it('AppServerNormalizer preserves forkCheckpoint on result events', () => {
    const normalizer = new AppServerNormalizer({ tickMs: 0 })
    const checkpoint = {
      version: 1,
      engineSessionId: randomUUID(),
      turnId: 'turn-1',
      leafMessageUuid: randomUUID(),
      anchorMessageId: 'msg-assistant-1',
      transcriptBytes: 512,
      sha256: 'a'.repeat(64),
    }

    const events = normalizer.process({
      type: 'result',
      subtype: 'success',
      duration_ms: 120,
      is_error: false,
      num_turns: 1,
      forkCheckpoint: checkpoint,
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({
      type: 'result',
      subtype: 'success',
      durationMs: 120,
      isError: false,
      numTurns: 1,
      forkCheckpoint: checkpoint,
    })
  })

  it('daemon handles conversation/fork RPC (with or without version: 1) and thread/start resumeEngineSessionId', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'daemon-fork-rpc-')))
    tempRoots.push(base)
    process.env.LOOM_CONFIG_DIR = join(base, 'config')
    const cwd = join(base, 'workspace')
    await mkdir(cwd, { recursive: true })

    const engineSessionId = randomUUID()
    const firstUuid = randomUUID()
    const lastUuid = randomUUID()
    const directory = getProjectDir(cwd.normalize('NFC'))
    await mkdir(directory, { recursive: true })
    const stamp = {
      sessionId: engineSessionId,
      isSidechain: false,
      timestamp: new Date().toISOString(),
      cwd,
    }
    const entries = [
      {
        ...stamp,
        type: 'user',
        uuid: firstUuid,
        parentUuid: null,
        message: { role: 'user', content: 'Parent prompt' },
      },
      {
        ...stamp,
        type: 'assistant',
        uuid: lastUuid,
        parentUuid: firstUuid,
        message: {
          id: 'msg-anchor-1',
          role: 'assistant',
          content: [{ type: 'text', text: 'Parent reply' }],
        },
      },
    ]
    const transcriptPath = join(directory, `${engineSessionId}.jsonl`)
    await writeFile(transcriptPath, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')

    const checkpoint = await captureConversationCheckpoint({
      path: transcriptPath,
      engineSessionId,
      turnId: 'turn-1',
      leafMessageUuid: lastUuid,
      anchorMessageId: 'msg-anchor-1',
    })

    const fakeRuntime: DaemonRuntime = {
      commands: [],
      baseTools: [],
      agents: [],
      toolPermissionContext: getDefaultAppState().toolPermissionContext,
      mcp: { clients: [], tools: [], commands: [] },
      bootstrapCwd: cwd,
    }
    const prod = createProductionTurnRunner(fakeRuntime, () => {}, {
      integrationRuntimeOptions: { bootstrapTimeoutMs: 0 },
    })

    const h = harness(noopRunner, {
      onResumeEngineSession: prod.resumeEngineSession,
      onSeedHistory: prod.seedInitialMessages,
      onThreadStop: prod.disposeThread,
    })

    // Omit version: 1 to simulate Kotlin/C# DTO serialization
    const { version: _v, ...checkpointWithoutVersion } = checkpoint
    const childEngineSessionId = randomUUID()
    h.ch.push({
      id: 1,
      method: 'conversation/fork',
      params: {
        cwd,
        operationId: childEngineSessionId,
        checkpoint: checkpointWithoutVersion,
      },
    })
    await until(() => !!h.resultFor(1) || !!h.errorFor(1))
    expect(h.errorFor(1)).toBeUndefined()
    const forkRes = h.resultFor(1)!.result
    expect(forkRes.engineSessionId).toBe(childEngineSessionId)
    expect(forkRes.checkpoint.engineSessionId).toBe(childEngineSessionId)

    // Resume the forked engine session via thread/start
    h.ch.push({
      id: 2,
      method: 'thread/start',
      params: {
        cwd,
        resumeEngineSessionId: childEngineSessionId,
        forkResourceAliases: [
          {
            originalPath: '/tmp/old/call-1.txt',
            currentPath: '/tmp/new/call-1.txt',
          },
        ],
      },
    })
    await until(() => !!h.resultFor(2) || !!h.errorFor(2))
    expect(h.errorFor(2)).toBeUndefined()
    expect(typeof h.resultFor(2)!.result.threadId).toBe('string')

    // Missing engine session fails closed with resume_engine_session_error
    h.ch.push({
      id: 3,
      method: 'thread/start',
      params: {
        cwd,
        resumeEngineSessionId: randomUUID(),
      },
    })
    await until(() => !!h.resultFor(3) || !!h.errorFor(3))
    expect(h.errorFor(3)?.error.code).toBe('resume_engine_session_error')

    // 容错加载器可返回残缺的非空历史；原生恢复边界必须拒绝损坏行与缺失父链。
    for (const [index, malformed] of [true, false].entries()) {
      const damagedId = randomUUID()
      const damagedPath = join(directory, `${damagedId}.jsonl`)
      const damagedAssistant = {
        ...entries[1], sessionId: damagedId,
        parentUuid: malformed ? firstUuid : randomUUID(),
      }
      await writeFile(damagedPath, [
        ...(malformed ? ['{malformed extra row}', JSON.stringify({ ...entries[0], sessionId: damagedId })] : []),
        JSON.stringify(damagedAssistant),
      ].join('\n') + '\n')
      const id = 4 + index
      h.ch.push({ id, method: 'thread/start', params: { cwd, resumeEngineSessionId: damagedId } })
      await until(() => !!h.resultFor(id) || !!h.errorFor(id))
      expect(h.errorFor(id)?.error.code).toBe('resume_engine_session_error')
    }

    h.ch.close()
    await h.done
  })

  it('resumeEngineSession strips synthetic continuation on mid-turn interrupt, skips recoveryFile double-load, registers copied user-inputs dir, and emits initial token_usage', async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'daemon-fork-hardening-')))
    tempRoots.push(base)
    process.env.LOOM_CONFIG_DIR = join(base, 'config')
    const cwd = join(base, 'workspace')
    await mkdir(cwd, { recursive: true })

    const engineSessionId = randomUUID()
    const u1 = randomUUID()
    const a1 = randomUUID()
    const u2 = randomUUID()
    const toolAsst = randomUUID()
    const toolRes = randomUUID()
    const directory = getProjectDir(cwd.normalize('NFC'))
    await mkdir(directory, { recursive: true })
    const userInputsDir = join(directory, engineSessionId, 'user-inputs')
    const copiedInputPath = join(userInputsDir, `${'b'.repeat(32)}.txt`)
    await mkdir(userInputsDir, { recursive: true })
    await writeFile(copiedInputPath, 'COPIED_LARGE_PROMPT')

    const baseMs = Date.now()
    const makeStamp = (offsetMs: number) => ({
      sessionId: engineSessionId,
      isSidechain: false,
      timestamp: new Date(baseMs + offsetMs).toISOString(),
      cwd,
    })
    const entries = [
      {
        ...makeStamp(0),
        type: 'user',
        uuid: u1,
        parentUuid: null,
        message: { role: 'user', content: 'Turn 1 user' },
      },
      {
        ...makeStamp(1000),
        type: 'assistant',
        uuid: a1,
        parentUuid: u1,
        message: {
          id: 'msg-a1',
          role: 'assistant',
          content: [{ type: 'text', text: 'Turn 1 assistant' }],
          usage: {
            input_tokens: 12_000,
            output_tokens: 500,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
      },
      {
        ...makeStamp(2000),
        type: 'user',
        uuid: u2,
        parentUuid: a1,
        message: { role: 'user', content: 'Interrupted turn 2' },
      },
      {
        ...makeStamp(3000),
        type: 'assistant',
        uuid: toolAsst,
        parentUuid: u2,
        message: {
          id: 'msg-tool-2',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'tu-2', name: 'Read', input: { file_path: 'a.txt' } }],
        },
      },
      {
        ...makeStamp(4000),
        type: 'user',
        uuid: toolRes,
        parentUuid: toolAsst,
        toolUseResult: 'file contents',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu-2', content: 'file contents' }],
        },
      },
    ]
    const transcriptPath = join(directory, `${engineSessionId}.jsonl`)
    await writeFile(transcriptPath, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')

    const targetThreadId = 'thread-hardening-10'
    const recoveryFile = join(base, 'recovery.json')
    await writeFile(
      recoveryFile,
      JSON.stringify({
        version: 1,
        threadId: targetThreadId,
        messages: [
          {
            type: 'user',
            uuid: randomUUID(),
            timestamp: new Date().toISOString(),
            message: { role: 'user', content: 'DUPLICATE_RECOVERY_MSG' },
          },
        ],
      }),
    )

    const fakeRuntime: DaemonRuntime = {
      commands: [],
      baseTools: [],
      agents: [],
      toolPermissionContext: getDefaultAppState().toolPermissionContext,
      mcp: { clients: [], tools: [], commands: [] },
      bootstrapCwd: cwd,
    }
    const prod = createProductionTurnRunner(fakeRuntime, () => {}, {
      integrationRuntimeOptions: { bootstrapTimeoutMs: 0 },
    })

    const h = harness(noopRunner, {
      onSetRecoveryFile: prod.setRecoveryFile,
      onResumeEngineSession: prod.resumeEngineSession,
      onSeedHistory: prod.seedInitialMessages,
      onThreadStop: prod.disposeThread,
      onGetInitialTokenUsage: prod.getThreadTokenUsageEvent,
    } as never)

    h.ch.push({
      id: 10,
      method: 'thread/start',
      params: {
        threadId: targetThreadId,
        cwd,
        recoveryFile,
        resumeEngineSessionId: engineSessionId,
        forkResourceAliases: [
          {
            originalPath: `/tmp/old/${'b'.repeat(32)}.txt`,
            currentPath: copiedInputPath,
          },
        ],
      },
    })
    await until(() => !!h.resultFor(10) || !!h.errorFor(10))
    expect(h.errorFor(10)).toBeUndefined()
    const startedThreadId = h.resultFor(10)!.result.threadId as string

    // 1) Initial token_usage event emitted on thread/start with resumeEngineSessionId
    const tokenEvents = h
      .events()
      .filter((w) => w.params.threadId === startedThreadId && w.params.event.type === 'token_usage')
      .map((w) => w.params.event)
    expect(tokenEvents.length).toBeGreaterThanOrEqual(1)
    expect((tokenEvents[0] as { data?: { current?: number } }).data?.current).toBeGreaterThanOrEqual(12_500)
    // The start response releases host registration/flush; the usage must already be buffered then.
    expect(h.writes.findIndex(w => 'method' in w && w.params.event.type === 'token_usage'))
      .toBeLessThan(h.writes.indexOf(h.resultFor(10)!))

    // 2) Resumed session messages do not contain duplicate recoveryFile messages or synthetic "Continue from where you left off."
    const resumedMessages = prod.getThreadMessagesForTest(startedThreadId)
    expect(
      resumedMessages.some((m) => JSON.stringify(m).includes('Interrupted turn 2')),
    ).toBe(true)
    expect(
      resumedMessages.some((m) => JSON.stringify(m).includes('DUPLICATE_RECOVERY_MSG')),
    ).toBe(false)
    expect(
      resumedMessages.some((m) => JSON.stringify(m).includes('Continue from where you left off.')),
    ).toBe(false)
    expect(resumedMessages.at(-1)?.type).toBe('assistant')

    // 3) Copied user-inputs dir is registered in persistedDirsBySession for this session
    const { isPersistedUserInputPath } = await import('../utils/userInputStorage.js')
    const allowedAfterWorktree = runInThread({ threadId: startedThreadId }, () =>
      isPersistedUserInputPath(copiedInputPath),
    )
    expect(allowedAfterWorktree).toBe(true)

    h.ch.close()
    await h.done
  })
})
