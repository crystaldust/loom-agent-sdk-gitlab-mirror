import { afterEach, describe, expect, test } from 'bun:test'
import {
  appendFileSync,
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
import {
  computeAccountKey,
  computeProjectKey,
  deriveSdkStoragePaths,
  getSessionArtifactsPath,
  getSessionJournalPath,
  getSessionLockPath,
  realpathCanonical,
} from '../../../../src/internalDeps.js'
import { JOURNAL_FORMAT } from '../../../../src/journalSchema.js'
import { checkDirectProviderToolInputPath } from '../utils/permissions/filesystem.js'
import { validateDirectProviderRpc } from './directProviderRpc.js'
import { getProtectedSdkGlobExclusions, getProtectedSdkRoots } from './directProviderState.js'
import { scanAndPrepareDomainKnowledge } from './domainKnowledge.js'
import {
  deletePersistedSessionUnderLock,
  deriveExpectedJournalFile,
  openOrCreateSessionJournal,
  resolveRuntimeStoragePathsFromEnv,
  SessionBusyError,
  SessionNotFoundError,
} from './sessionJournal.js'
import { SessionRecoveryError } from './threadRecovery.js'
import { cleanupOldSessionFiles } from '../utils/cleanup.js'
import { utimesSync } from 'node:fs'

const tempDirs: string[] = []

function makeHome(): { homeDir: string; workspaceRoot: string } {
  const root = realpathCanonical(mkdtempSync(join(tmpdir(), 'session-journal-test-')))
  tempDirs.push(root)
  const homeDir = join(root, 'home')
  const workspaceRoot = join(root, 'ws')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(workspaceRoot, { recursive: true })
  return { homeDir, workspaceRoot }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('sessionJournal', () => {
  test('creates header atomically with "type" first, enforces lock contention, and keeps lock file on delete', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const projectKey = computeProjectKey(workspaceRoot)
    const sessionId = 'sess-1'
    const journalFile = getSessionJournalPath(sdkPaths, projectKey, sessionId)
    const lockFile = getSessionLockPath(sdkPaths, sessionId)
    const artifactsDir = getSessionArtifactsPath(sdkPaths, sessionId)

    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey,
        journalFile,
        lockFile,
        artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionNotFoundError)

    const opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'create_or_resume',
    })
    expect(opened.restored).toBe(false)
    expect(opened.messages).toEqual([])

    const firstLine = readFileSync(journalFile, 'utf8').trimEnd()
    expect(firstLine.startsWith('{"type":"session.created"')).toBe(true)
    expect(JSON.parse(firstLine)).toMatchObject({
      format: JOURNAL_FORMAT,
      version: 1,
      sessionId,
      threadId: sessionId,
      logId: opened.logId,
      projectKey,
      workspaceRoot,
    })

    // Second open and delete both see active lock and reject with SessionBusyError
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey,
        journalFile,
        lockFile,
        artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionBusyError)

    await expect(deletePersistedSessionUnderLock({ sdkHomeDir: homeDir, sessionId })).rejects.toBeInstanceOf(
      SessionBusyError,
    )

    opened.writer.close()
    opened.lock.release()

    const del = await deletePersistedSessionUnderLock({ sdkHomeDir: homeDir, sessionId })
    expect(del.deleted).toBe(true)
    expect(existsSync(journalFile)).toBe(false)
    expect(existsSync(artifactsDir)).toBe(false)
    expect(lstatSync(lockFile).isFile()).toBe(true)
  })

  test('encodes textRef, switches to context.base every 16th completed turn or on compaction, and restores verbatim', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const projectKey = computeProjectKey(workspaceRoot)
    const sessionId = 'sess-patch-16'
    const journalFile = getSessionJournalPath(sdkPaths, projectKey, sessionId)
    const lockFile = getSessionLockPath(sdkPaths, sessionId)
    const artifactsDir = getSessionArtifactsPath(sdkPaths, sessionId)

    let opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'create_or_resume',
    })

    const runningMsgs: any[] = []
    for (let i = 1; i <= 18; i++) {
      const runId = `run-${i}`
      const userText = `Prompt ${i}`
      const asstText = `Answer ${i}`
      opened.writer.appendTurnStarted({ runId, text: userText })
      opened.writer.appendMessageCompleted({ runId, messageId: `${runId}:a:1`, text: asstText })
      runningMsgs.push(
        { type: 'user', message: { role: 'user', content: userText } },
        { type: 'assistant', message: { id: `m-${i}`, role: 'assistant', content: [{ type: 'text', text: asstText }] } },
      )
      opened.writer.commitCompletedTurn({
        runId,
        messages: runningMsgs,
        maxTurns: i === 2 ? 7 : undefined,
        compacted: false,
      })
    }

    // Trigger explicit compaction on turn 19 -> replaces prefix with compact_boundary + compactSummary (native text, not textRef)
    const run19 = 'run-19'
    opened.writer.appendTurnStarted({ runId: run19, text: 'Compact now' })
    opened.writer.appendMessageCompleted({ runId: run19, messageId: `${run19}:a:1`, text: 'After compact' })
    const compactedMsgs: any[] = [
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'After compact' } },
      { type: 'user', message: { role: 'user', content: 'Rewritten prompt: Compact now' } },
      { type: 'assistant', message: { id: 'm-19', role: 'assistant', content: [{ type: 'text', text: 'After compact' }] } },
    ]
    opened.writer.commitCompletedTurn({
      runId: run19,
      messages: compactedMsgs,
      maxTurns: 12,
      compacted: true,
    })

    opened.writer.close()
    opened.lock.release()

    const lines = readFileSync(journalFile, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l))
    const contextTypes = lines.filter((r) => r.type === 'context.base' || r.type === 'context.patch')
    expect(contextTypes.map((r) => r.type)).toEqual([
      'context.base', // turn 1
      ...Array(15).fill('context.patch'), // turns 2..16 (15 patches)
      'context.base', // turn 17 (16th completed turn since turn 1 base!)
      'context.patch', // turn 18
      'context.base', // turn 19 (compaction)
    ])

    // Verify turn 2 patch used keepPrefixCount=2 and textRef instead of duplicate raw text strings
    const turn2Patch = contextTypes[1]
    expect(turn2Patch.keepPrefixCount).toBe(2)
    expect(turn2Patch.appendMessages[0].message.content).toMatchObject({
      textRef: { recordType: 'turn.started', messageId: 'run-2' },
    })
    expect(turn2Patch.appendMessages[1].message.content[0]).toMatchObject({
      type: 'text',
      textRef: { recordType: 'message.completed', messageId: 'run-2:a:1' },
    })

    // Compact summary in turn 19 stayed native string (even though text happened to match 'After compact')
    const turn19Base = contextTypes[18]
    expect(turn19Base.messages[1].message.content).toBe('After compact')
    // Prompt rewritten with wrapper also stayed native
    expect(turn19Base.messages[2].message.content).toBe('Rewritten prompt: Compact now')

    // Reopen and verify full decoded restoration + maxTurns + cross-workspace preservation
    const otherWorkspace = join(homeDir, 'other-ws')
    mkdirSync(otherWorkspace, { recursive: true })
    opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot: otherWorkspace,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'resume_only',
    })
    expect(opened.restored).toBe(true)
    expect(opened.maxTurns).toBe(12)
    expect(opened.messages).toEqual(compactedMsgs)
    opened.writer.close()
    opened.lock.release()
  })

  test('repairs truncated half-line tail, backfills interrupted turn, and keeps latest completed checkpoint', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const projectKey = computeProjectKey(workspaceRoot)
    const sessionId = 'sess-crash-repair'
    const journalFile = getSessionJournalPath(sdkPaths, projectKey, sessionId)
    const lockFile = getSessionLockPath(sdkPaths, sessionId)
    const artifactsDir = getSessionArtifactsPath(sdkPaths, sessionId)

    let opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'create_or_resume',
    })
    opened.writer.appendTurnStarted({ runId: 'r1', text: 'turn 1' })
    opened.writer.appendMessageCompleted({ runId: 'r1', messageId: 'r1:a:1', text: 'ans 1' })
    opened.writer.commitCompletedTurn({
      runId: 'r1',
      messages: [
        { type: 'user', message: { role: 'user', content: 'turn 1' } },
        { type: 'assistant', message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'ans 1' }] } },
      ] as any[],
      maxTurns: 5,
    })

    // Simulate turn 2 starting + emitting one block + writing partial unclosed garbage without LF
    opened.writer.appendTurnStarted({ runId: 'r2', text: 'turn 2 crashed' })
    opened.writer.appendMessageCompleted({ runId: 'r2', messageId: 'r2:a:1', text: 'partial ans 2' })
    opened.writer.close()
    opened.lock.release()

    appendFileSync(journalFile, '{"type":"message.completed","partial_unterminated":')

    opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'resume_only',
    })
    expect(opened.restored).toBe(true)
    expect(opened.messages).toHaveLength(2) // Only r1 checkpoint restored
    expect(opened.maxTurns).toBe(5)
    opened.writer.close()
    opened.lock.release()

    const records = readFileSync(journalFile, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l))
    expect(records.at(-1)).toMatchObject({
      type: 'turn.finished',
      runId: 'r2',
      status: 'interrupted',
    })
  })

  test('rejects corrupt checkpoint, duplicate sessionId across projects, and residual artifacts', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const projectKey = computeProjectKey(workspaceRoot)
    const sessionId = 'sess-bad'
    const journalFile = getSessionJournalPath(sdkPaths, projectKey, sessionId)
    const lockFile = getSessionLockPath(sdkPaths, sessionId)
    const artifactsDir = getSessionArtifactsPath(sdkPaths, sessionId)

    const opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'create_or_resume',
    })
    opened.writer.appendTurnStarted({ runId: 'r1', text: 'hi' })
    opened.writer.commitCompletedTurn({
      runId: 'r1',
      messages: [{ type: 'user', message: { role: 'user', content: 'hi' } }] as any[],
    })
    opened.writer.close()
    opened.lock.release()

    // Corrupt context.base line while leaving header intact
    const mutated = readFileSync(journalFile, 'utf8').replace('"content"', '"bad":')
    writeFileSync(journalFile, mutated.replace('context.base', 'context.base').replace('bad"::', 'bad":'))
    // Break JSON syntax explicitly on the context.base line
    const lines = readFileSync(journalFile, 'utf8').trimEnd().split('\n')
    lines[2] = '{"type":"context.base","corrupt":true'
    writeFileSync(journalFile, lines.join('\n') + '\n')
    const snapshot = readFileSync(journalFile, 'utf8')

    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey,
        journalFile,
        lockFile,
        artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)
    // Original file preserved untouched
    expect(readFileSync(journalFile, 'utf8')).toBe(snapshot)

    // Residual artifacts without main journal block recreating the same sessionId
    rmSync(journalFile)
    mkdirSync(artifactsDir, { recursive: true })
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey,
        journalFile,
        lockFile,
        artifactsDir,
        persistenceMode: 'create_or_resume',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)

    // Maintenance delete clears residual artifacts so creation succeeds again with a new logId
    expect((await deletePersistedSessionUnderLock({ sdkHomeDir: homeDir, sessionId })).deleted).toBe(true)
    const recreated = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'create_or_resume',
    })
    expect(recreated.logId).toBeTruthy()
    recreated.writer.close()
    recreated.lock.release()

    // Duplicate sessionId across two project dirs fails with SessionRecoveryError
    const otherProj = '0'.repeat(64)
    mkdirSync(join(sdkPaths.sdkProjectsDir, otherProj), { recursive: true })
    writeFileSync(join(sdkPaths.sdkProjectsDir, otherProj, `${sessionId}.jsonl`), '{}\n')
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey,
        journalFile,
        lockFile,
        artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)

    // Symlink project dir or journal rejected cleanly
    rmSync(join(sdkPaths.sdkProjectsDir, otherProj), { recursive: true, force: true })
    const symlinkTarget = join(homeDir, 'outside.jsonl')
    writeFileSync(symlinkTarget, '{}\n')
    rmSync(journalFile)
    symlinkSync(symlinkTarget, journalFile)
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey,
        journalFile,
        lockFile,
        artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)
  })

  test('isolates SDK second-level journals from legacy cleanupOldSessionFiles under the same home root', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const projectKey = computeProjectKey(workspaceRoot)
    const sessionId = 'sdk-isolated-1'
    const journalFile = getSessionJournalPath(sdkPaths, projectKey, sessionId)
    const lockFile = getSessionLockPath(sdkPaths, sessionId)
    const artifactsDir = getSessionArtifactsPath(sdkPaths, sessionId)

    const opened = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      sessionId,
      threadId: sessionId,
      workspaceRoot,
      projectKey,
      journalFile,
      lockFile,
      artifactsDir,
      persistenceMode: 'create_or_resume',
    })
    opened.writer.appendTurnStarted({ runId: 'r1', text: 'sdk kept' })
    opened.writer.close()
    opened.lock.release()

    // Plant an expired legacy first-level session file under <homeDir>/.loom/projects/legacy-proj/
    const legacyDir = join(sdkPaths.projectsRootDir, 'legacy-proj')
    const legacyFile = join(legacyDir, '11111111-1111-4111-8111-111111111111.jsonl')
    mkdirSync(legacyDir, { recursive: true })
    writeFileSync(legacyFile, '{"type":"user"}\n')

    const oldEpochSec = (Date.now() - 45 * 24 * 60 * 60 * 1000) / 1000
    utimesSync(legacyFile, oldEpochSec, oldEpochSec)
    utimesSync(journalFile, oldEpochSec, oldEpochSec)

    const prevLoomCfg = process.env.LOOM_CONFIG_DIR
    process.env.LOOM_CONFIG_DIR = sdkPaths.loomDir
    try {
      await cleanupOldSessionFiles()
    } finally {
      if (prevLoomCfg === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevLoomCfg
    }

    // Legacy file was purged by retention cleanup while SDK second-level journal remained untouched!
    expect(existsSync(legacyFile)).toBe(false)
    expect(existsSync(journalFile)).toBe(true)
  })

  test('deletePersistedSessionUnderLock skips creating .lock when nothing exists, and create rejects projectKey mismatch', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const missingId = 'never-existed-1'
    const deletedRes = await deletePersistedSessionUnderLock({ sdkHomeDir: homeDir, sessionId: missingId })
    expect(deletedRes.deleted).toBe(false)
    expect(existsSync(getSessionLockPath(sdkPaths, missingId))).toBe(false)

    const sessionId = 'mismatched-pk-1'
    const wrongPk = 'b'.repeat(64)
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey: wrongPk,
        journalFile: getSessionJournalPath(sdkPaths, wrongPk, sessionId),
        lockFile: getSessionLockPath(sdkPaths, sessionId),
        artifactsDir: getSessionArtifactsPath(sdkPaths, sessionId),
        persistenceMode: 'create_or_resume',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)
  })

  test('accountKey isolates journal, lock, artifacts, delete, env paths, and protects all user subtrees', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const aliceKey = computeAccountKey('alice@corp.com')
    const bobKey = computeAccountKey('bob@corp.com')
    const sessionId = 'shared-runtime-sid'

    const defaultInfo = deriveExpectedJournalFile(homeDir, workspaceRoot, sessionId)
    const aliceInfo = deriveExpectedJournalFile(homeDir, workspaceRoot, sessionId, aliceKey)
    const bobInfo = deriveExpectedJournalFile(homeDir, workspaceRoot, sessionId, bobKey)

    expect(defaultInfo.paths.runtimeConfigDir).toBe(aliceInfo.paths.runtimeConfigDir)
    expect(aliceInfo.paths.runtimeConfigDir).toBe(bobInfo.paths.runtimeConfigDir)
    expect(aliceInfo.journalFile).not.toBe(bobInfo.journalFile)
    expect(aliceInfo.journalFile).not.toBe(defaultInfo.journalFile)

    const openFor = (info: ReturnType<typeof deriveExpectedJournalFile>, accountKey?: string) =>
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        accountKey,
        sessionId,
        threadId: sessionId,
        workspaceRoot,
        projectKey: info.projectKey,
        journalFile: info.journalFile,
        lockFile: info.lockFile,
        artifactsDir: info.artifactsDir,
        persistenceMode: 'create_or_resume',
      })

    const dOpen = await openFor(defaultInfo)
    dOpen.writer.appendTurnStarted({ runId: 'd1', text: 'default hello' })
    dOpen.writer.close()
    dOpen.lock.release()

    const aOpen = await openFor(aliceInfo, aliceKey)
    aOpen.writer.appendTurnStarted({ runId: 'a1', text: 'alice hello' })
    aOpen.writer.close()
    aOpen.lock.release()

    const bOpen = await openFor(bobInfo, bobKey)
    bOpen.writer.appendTurnStarted({ runId: 'b1', text: 'bob hello' })
    bOpen.writer.close()
    bOpen.lock.release()

    // Alice's header has her accountKey and Alice-only sessionId cannot be resumed under bobKey
    const aliceFirstLine = readFileSync(aliceInfo.journalFile, 'utf8').split('\n')[0]!
    expect(JSON.parse(aliceFirstLine).accountKey).toBe(aliceKey)
    const aliceOnlyInfo = deriveExpectedJournalFile(homeDir, workspaceRoot, 'alice-only-sid', aliceKey)
    const aOnly = await openOrCreateSessionJournal({
      sdkHomeDir: homeDir,
      accountKey: aliceKey,
      sessionId: 'alice-only-sid',
      threadId: 'alice-only-sid',
      workspaceRoot,
      projectKey: aliceOnlyInfo.projectKey,
      journalFile: aliceOnlyInfo.journalFile,
      lockFile: aliceOnlyInfo.lockFile,
      artifactsDir: aliceOnlyInfo.artifactsDir,
      persistenceMode: 'create_or_resume',
    })
    aOnly.writer.close()
    aOnly.lock.release()

    const aliceOnlyUnderBob = deriveExpectedJournalFile(homeDir, workspaceRoot, 'alice-only-sid', bobKey)
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        accountKey: bobKey,
        sessionId: 'alice-only-sid',
        threadId: 'alice-only-sid',
        workspaceRoot,
        projectKey: aliceOnlyUnderBob.projectKey,
        journalFile: aliceOnlyUnderBob.journalFile,
        lockFile: aliceOnlyUnderBob.lockFile,
        artifactsDir: aliceOnlyUnderBob.artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionNotFoundError)

    // Copying a journal with mismatched accountKey into Bob's directory rejects fail-closed
    const tamperedInfo = deriveExpectedJournalFile(homeDir, workspaceRoot, 'tampered-acct-sid', bobKey)
    mkdirSync(join(tamperedInfo.paths.sdkProjectsDir, tamperedInfo.projectKey), { recursive: true })
    writeFileSync(
      tamperedInfo.journalFile,
      JSON.stringify({
        type: 'session.created',
        format: JOURNAL_FORMAT,
        version: 1,
        sessionId: 'tampered-acct-sid',
        threadId: 'tampered-acct-sid',
        logId: 'log-tampered',
        projectKey: tamperedInfo.projectKey,
        accountKey: aliceKey,
        workspaceRoot,
        seq: 1,
        ts: Date.now(),
      }) + '\n',
    )
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        accountKey: bobKey,
        sessionId: 'tampered-acct-sid',
        threadId: 'tampered-acct-sid',
        workspaceRoot,
        projectKey: tamperedInfo.projectKey,
        journalFile: tamperedInfo.journalFile,
        lockFile: tamperedInfo.lockFile,
        artifactsDir: tamperedInfo.artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)

    // Un-scoped delete skips users/<accountKey>/ and keeps alice/bob intact
    expect((await deletePersistedSessionUnderLock({ sdkHomeDir: homeDir, sessionId })).deleted).toBe(true)
    expect(existsSync(defaultInfo.journalFile)).toBe(false)
    expect(existsSync(aliceInfo.journalFile)).toBe(true)
    expect(existsSync(bobInfo.journalFile)).toBe(true)

    // Deleting alice removes only alice's archive & artifacts while keeping bob intact
    expect((await deletePersistedSessionUnderLock({ sdkHomeDir: homeDir, accountKey: aliceKey, sessionId })).deleted).toBe(true)
    expect(existsSync(aliceInfo.journalFile)).toBe(false)
    expect(existsSync(bobInfo.journalFile)).toBe(true)

    // resolveRuntimeStoragePathsFromEnv honors LOOM_AGENT_SDK_ACCOUNT_KEY and fails closed on malformed values
    const prevHome = process.env.LOOM_AGENT_SDK_HOME
    const prevAcct = process.env.LOOM_AGENT_SDK_ACCOUNT_KEY
    process.env.LOOM_AGENT_SDK_HOME = homeDir
    process.env.LOOM_AGENT_SDK_ACCOUNT_KEY = aliceKey
    try {
      const envPaths = resolveRuntimeStoragePathsFromEnv()
      expect(envPaths.accountKey).toBe(aliceKey)
      expect(envPaths.runtimeConfigDir).toBe(defaultInfo.paths.runtimeConfigDir)

      // Protection boundaries still guard common roots covering BOTH default and bob's subtrees
      const roots = getProtectedSdkRoots({
        threadId: sessionId,
        sessionId,
        sdkPaths: envPaths,
        artifactsDir: aliceInfo.artifactsDir,
        journalFile: aliceInfo.journalFile,
        lockFile: aliceInfo.lockFile,
      })
      expect(roots).toContain(envPaths.baseSdkProjectsDir)
      expect(roots).toContain(envPaths.baseSdkStateDir)

      const prevDirect = process.env.LOOM_DIRECT_PROVIDER
      process.env.LOOM_DIRECT_PROVIDER = '1'
      try {
        const exclusions = getProtectedSdkGlobExclusions(join(homeDir, '.loom'), {
          threadId: sessionId,
          sdkPaths: envPaths,
        })
        expect(exclusions).toContain('!**/projects/agent-sdk/**')
        expect(exclusions).toContain('!**/agent-sdk/**')
      } finally {
        if (prevDirect === undefined) delete process.env.LOOM_DIRECT_PROVIDER
        else process.env.LOOM_DIRECT_PROVIDER = prevDirect
      }

      process.env.LOOM_AGENT_SDK_ACCOUNT_KEY = 'not-valid-hex'
      expect(() => resolveRuntimeStoragePathsFromEnv()).toThrow()
    } finally {
      if (prevHome === undefined) delete process.env.LOOM_AGENT_SDK_HOME
      else process.env.LOOM_AGENT_SDK_HOME = prevHome
      if (prevAcct === undefined) delete process.env.LOOM_AGENT_SDK_ACCOUNT_KEY
      else process.env.LOOM_AGENT_SDK_ACCOUNT_KEY = prevAcct
    }
  })

  test('enforces header check before truncation/artifacts creation, blocks disablePersistence artifactsDir spoofing, and shields domainKnowledge/validateInput', async () => {
    const { homeDir, workspaceRoot } = makeHome()
    const aliceKey = computeAccountKey('alice@corp.com')
    const bobKey = computeAccountKey('bob@corp.com')
    const sid = 'hdr-before-mut'
    const bobInfo = deriveExpectedJournalFile(homeDir, workspaceRoot, sid, bobKey)

    // 1. Mismatched accountKey journal with incomplete trailing line must NOT be truncated or create artifactsDir
    mkdirSync(join(bobInfo.paths.sdkProjectsDir, bobInfo.projectKey), { recursive: true })
    const rawHeader = JSON.stringify({
      type: 'session.created',
      format: JOURNAL_FORMAT,
      version: 1,
      sessionId: sid,
      threadId: sid,
      logId: 'log-mismatch',
      projectKey: bobInfo.projectKey,
      accountKey: aliceKey,
      workspaceRoot,
      seq: 1,
      ts: Date.now(),
    }) + '\n{"partial":true'
    writeFileSync(bobInfo.journalFile, rawHeader)
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        accountKey: bobKey,
        sessionId: sid,
        threadId: sid,
        workspaceRoot,
        projectKey: bobInfo.projectKey,
        journalFile: bobInfo.journalFile,
        lockFile: bobInfo.lockFile,
        artifactsDir: bobInfo.artifactsDir,
        persistenceMode: 'resume_only',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)
    expect(readFileSync(bobInfo.journalFile, 'utf8')).toBe(rawHeader)
    expect(existsSync(bobInfo.artifactsDir)).toBe(false)

    // 2. Out-of-scope lockFile fails fail-closed
    const freshSid = 'bad-lock-target'
    const freshAlice = deriveExpectedJournalFile(homeDir, workspaceRoot, freshSid, aliceKey)
    await expect(
      openOrCreateSessionJournal({
        sdkHomeDir: homeDir,
        accountKey: aliceKey,
        sessionId: freshSid,
        threadId: freshSid,
        workspaceRoot,
        projectKey: freshAlice.projectKey,
        journalFile: freshAlice.journalFile,
        lockFile: bobInfo.lockFile,
        artifactsDir: freshAlice.artifactsDir,
        persistenceMode: 'create_or_resume',
      }),
    ).rejects.toBeInstanceOf(SessionRecoveryError)

    // 3. Regular file named users fails deletePersistedSessionUnderLock closed
    const regTmpHome = join(homeDir, 'sub-reg-home')
    const regTmpPaths = deriveSdkStoragePaths(regTmpHome)
    mkdirSync(regTmpPaths.sdkProjectsDir, { recursive: true })
    writeFileSync(join(regTmpPaths.sdkProjectsDir, 'users'), 'regular-file')
    await expect(deletePersistedSessionUnderLock({ sdkHomeDir: regTmpHome, sessionId: 'any-sid' })).rejects.toBeInstanceOf(
      SessionRecoveryError,
    )

    // 4. directProviderRpc blocks spoofed artifactsDir under disablePersistence=true and validates LOOM_AGENT_SDK_HOME
    const prevHome = process.env.LOOM_AGENT_SDK_HOME
    const prevAcct = process.env.LOOM_AGENT_SDK_ACCOUNT_KEY
    const prevDirect = process.env.LOOM_DIRECT_PROVIDER
    const prevAppServer = process.env.LOOM_APP_SERVER
    process.env.LOOM_AGENT_SDK_HOME = homeDir
    process.env.LOOM_AGENT_SDK_ACCOUNT_KEY = aliceKey
    process.env.LOOM_DIRECT_PROVIDER = '1'
    process.env.LOOM_APP_SERVER = '1'
    try {
      const rpcRes = validateDirectProviderRpc(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'thread/start',
          params: {
            cwd: workspaceRoot,
            threadId: sid,
            sessionId: sid,
            accountKey: aliceKey,
            disablePersistence: true,
            persistenceMode: 'disabled',
            artifactsDir: bobInfo.artifactsDir,
            modelConfig: {
              protocol: 'anthropic-messages',
              baseUrl: 'https://api.deepseek.com/anthropic',
              model: 'deepseek-chat',
              apiKey: 'sk-rpc-test-key',
              maxContextTokens: 64000,
              maxOutputTokens: 8192,
            },
          },
        },
        true,
        [],
      )
      expect(rpcRes.ok).toBe(false)
      if (!rpcRes.ok) expect(rpcRes.code).toBe('invalid_params')

      // 5. scanAndPrepareDomainKnowledge skips protected SDK directories & symlinks under ~/.loom
      const safeDkDir = join(homeDir, '.loom', 'safe-docs')
      const bobUiDir = join(bobInfo.artifactsDir, 'user-inputs')
      mkdirSync(safeDkDir, { recursive: true })
      mkdirSync(bobUiDir, { recursive: true })
      writeFileSync(join(safeDkDir, 'README.md'), 'SAFE_DOMAIN_DOC')
      writeFileSync(join(bobUiDir, 'secret-bob.md'), 'SECRET_BOB_MD')
      symlinkSync(bobInfo.paths.sdkStateDir, join(homeDir, '.loom', 'link-to-bob'))
      const dkRes = scanAndPrepareDomainKnowledge(join(homeDir, '.loom'), undefined, {
        threadId: sid,
        sessionId: sid,
        sdkPaths: deriveSdkStoragePaths(homeDir, aliceKey),
        artifactsDir: freshAlice.artifactsDir,
      })
      expect(dkRes.status).toBe('loaded')
      expect(dkRes.contextBlock).toContain('SAFE_DOMAIN_DOC')
      expect(dkRes.contextBlock).not.toContain('secret-bob.md')
      expect(dkRes.contextBlock).not.toContain('SECRET_BOB_MD')

      // 6. checkDirectProviderToolInputPath blocks probing Bob's non-existent or existing paths identically
      expect(checkDirectProviderToolInputPath(bobInfo.journalFile, false)).toMatchObject({ result: false, errorCode: 1 })
      expect(checkDirectProviderToolInputPath(join(bobInfo.paths.sdkProjectsDir, 'nonexistent.jsonl'), true)).toMatchObject({
        result: false,
        errorCode: 1,
      })
    } finally {
      if (prevHome === undefined) delete process.env.LOOM_AGENT_SDK_HOME
      else process.env.LOOM_AGENT_SDK_HOME = prevHome
      if (prevAcct === undefined) delete process.env.LOOM_AGENT_SDK_ACCOUNT_KEY
      else process.env.LOOM_AGENT_SDK_ACCOUNT_KEY = prevAcct
      if (prevDirect === undefined) delete process.env.LOOM_DIRECT_PROVIDER
      else process.env.LOOM_DIRECT_PROVIDER = prevDirect
      if (prevAppServer === undefined) delete process.env.LOOM_APP_SERVER
      else process.env.LOOM_APP_SERVER = prevAppServer
    }
  })
})
