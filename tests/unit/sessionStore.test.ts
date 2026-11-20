import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  computeAccountKey,
  computeProjectKey,
  deriveSdkStoragePaths,
  getSessionJournalPath,
  realpathCanonical,
} from '../../src/internalDeps.js'
import { JOURNAL_FORMAT, serializeJournalRecord, type JournalRecord } from '../../src/journalSchema.js'
import {
  hasPersistedSessionState,
  inspectJournalRunForRecovery,
  listPersistedSessions,
  readSessionMessages,
} from '../../src/sessionStore.js'

const createdDirs: string[] = []

function makeEnv(): { root: string; homeDir: string; workspaceRoot: string } {
  const root = realpathCanonical(mkdtempSync(join(tmpdir(), 'sdk-store-test-')))
  createdDirs.push(root)
  const homeDir = join(root, 'home')
  const workspaceRoot = join(root, 'ws')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(workspaceRoot, { recursive: true })
  return { root, homeDir, workspaceRoot }
}

function writeJournal(
  homeDir: string,
  workspaceRoot: string,
  sessionId: string,
  records: JournalRecord[],
  extraTrailingPartial = '',
  mtimeMs?: number,
): string {
  const sdkPaths = deriveSdkStoragePaths(homeDir)
  const projectKey = computeProjectKey(workspaceRoot)
  const filePath = getSessionJournalPath(sdkPaths, projectKey, sessionId)
  mkdirSync(join(sdkPaths.sdkProjectsDir, projectKey), { recursive: true })
  const body = records.map(serializeJournalRecord).join('') + extraTrailingPartial
  writeFileSync(filePath, body, 'utf8')
  if (mtimeMs !== undefined) {
    const sec = mtimeMs / 1000
    utimesSync(filePath, sec, sec)
  }
  return filePath
}

function headerRecord(sessionId: string, workspaceRoot: string, ts: number, logId = `log-${sessionId}`): JournalRecord {
  return {
    type: 'session.created',
    format: JOURNAL_FORMAT,
    version: 1,
    sessionId,
    threadId: sessionId,
    logId,
    projectKey: computeProjectKey(workspaceRoot),
    workspaceRoot,
    seq: 1,
    ts,
  }
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe('sessionStore listSessions & getSessionMessages', () => {
  it('returns empty list when home or projects directory is missing and validates pagination params', async () => {
    const { homeDir } = makeEnv()
    const emptyRes = await listPersistedSessions(undefined, { homeDir: join(homeDir, 'nonexistent') })
    expect(emptyRes).toEqual({ sessions: [], nextCursor: null })

    expect(await listPersistedSessions({}, { homeDir })).toEqual({ sessions: [], nextCursor: null })

    for (const badLimit of [0, -1, 101, 1.5]) {
      await expect(listPersistedSessions({ limit: badLimit }, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
    }
    await expect(listPersistedSessions({ cursor: 'not-valid-cursor!' }, { homeDir })).rejects.toMatchObject({
      code: 'invalid_config',
    })
  })

  it('sorts sessions descending by (updatedAt, sessionId), paginates accurately, skips bad headers, and omits duplicates', async () => {
    const { homeDir, workspaceRoot } = makeEnv()
    const ws2 = join(homeDir, 'ws2')
    mkdirSync(ws2, { recursive: true })
    const sdkPaths = deriveSdkStoragePaths(homeDir)

    // Create 3 valid sessions with distinct mtimes + tie-breaker
    writeJournal(homeDir, workspaceRoot, 's-old', [headerRecord('s-old', workspaceRoot, 100)], '', 1_700_000_100_000)
    writeJournal(homeDir, workspaceRoot, 's-tie-a', [headerRecord('s-tie-a', workspaceRoot, 200)], '', 1_700_000_200_000)
    writeJournal(homeDir, ws2, 's-tie-b', [headerRecord('s-tie-b', ws2, 200)], '', 1_700_000_200_000)

    // Damaged header file (omitted from listSessions without crashing)
    const badPath = getSessionJournalPath(sdkPaths, computeProjectKey(workspaceRoot), 's-corrupt')
    writeFileSync(badPath, '{"type":"session.created"\n')

    // Duplicate sessionId across two projects (both omitted from listSessions)
    writeJournal(homeDir, workspaceRoot, 's-dup', [headerRecord('s-dup', workspaceRoot, 300)], '', 1_700_000_300_000)
    writeJournal(homeDir, ws2, 's-dup', [headerRecord('s-dup', ws2, 300)], '', 1_700_000_300_000)

    const page1 = await listPersistedSessions({ limit: 2 }, { homeDir })
    expect(page1.sessions.map((s) => s.sessionId)).toEqual(['s-tie-b', 's-tie-a'])
    expect(page1.nextCursor).toBeTruthy()

    const page2 = await listPersistedSessions({ limit: 2, cursor: page1.nextCursor! }, { homeDir })
    expect(page2.sessions.map((s) => s.sessionId)).toEqual(['s-old'])
    expect(page2.nextCursor).toBeNull()

    expect(await hasPersistedSessionState({ sessionId: 's-tie-a' }, { homeDir })).toBe(true)
    await expect(hasPersistedSessionState({ sessionId: 's-corrupt' }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
    await expect(hasPersistedSessionState({ sessionId: 's-dup' }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
  })

  it('paginates turns in reverse skipping context payloads, ignores corrupt checkpoint JSON when reading chat, and detects corrupt chat lines', async () => {
    const { homeDir, workspaceRoot } = makeEnv()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const projectKey = computeProjectKey(workspaceRoot)
    const sessionId = 'chat-paged'
    const logId = 'log-chat-1'

    const records: JournalRecord[] = [
      headerRecord(sessionId, workspaceRoot, 1000, logId),
      // Turn 1: completed with context.base
      { type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'First question', seq: 2, ts: 1001 },
      { type: 'message.completed', runId: 'r1', messageId: 'r1:a:1', role: 'assistant', text: 'Block 1A', seq: 3, ts: 1002 },
      { type: 'message.completed', runId: 'r1', messageId: 'r1:a:2', role: 'assistant', text: 'Block 1B', seq: 4, ts: 1003 },
      { type: 'context.base', runId: 'r1', seq: 5, ts: 1004, messages: [] },
      { type: 'turn.finished', runId: 'r1', status: 'completed', contextOffset: 100, seq: 6, ts: 1005 },
      // Turn 2: cancelled
      { type: 'turn.started', runId: 'r2', messageId: 'r2', text: 'Cancelled question', seq: 7, ts: 2001 },
      { type: 'message.completed', runId: 'r2', messageId: 'r2:a:1', role: 'assistant', text: 'Partial before stop', seq: 8, ts: 2002 },
      { type: 'turn.finished', runId: 'r2', status: 'cancelled', seq: 9, ts: 2003 },
      // Turn 3: still running / crashed pending
      { type: 'turn.started', runId: 'r3', messageId: 'r3', text: 'Active question', seq: 10, ts: 3001 },
      { type: 'message.completed', runId: 'r3', messageId: 'r3:a:1', role: 'assistant', text: 'Streaming so far', seq: 11, ts: 3002 },
    ]
    const filePath = writeJournal(
      homeDir,
      workspaceRoot,
      sessionId,
      records,
      '{"type":"message.completed","unterminated_half_line":',
    )

    // Corrupt context.base payload AFTER writing to ensure getSessionMessages skips context.* content without parsing
    const fsLines = require('node:fs').readFileSync(filePath, 'utf8').split('\n')
    const baseIdx = fsLines.findIndex((l: string) => l.startsWith('{"type":"context.base"'))
    fsLines[baseIdx] = '{"type":"context.base","corrupt_payload": ' + 'x'.repeat(200)
    // Also patch r1 turn.finished valid contextOffset check in record parsing (TurnFinishedRecordSchema only checks int > 0)
    require('node:fs').writeFileSync(filePath, fsLines.join('\n'), 'utf8')

    // Page 1: limitTurns=2 returns Turn 2 & Turn 3 in chronological seq order
    const p1 = await readSessionMessages({ sessionId, limitTurns: 2 }, { homeDir })
    expect(p1.turns.map((t) => [t.runId, t.status])).toEqual([
      ['r2', 'cancelled'],
      ['r3', 'pending'],
    ])
    expect(p1.turns[0]!.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(p1.turns[1]!.messages.map((m) => m.text)).toEqual(['Active question', 'Streaming so far'])
    expect(p1.nextCursor).toBeTruthy()

    // Page 2 using cursor returns Turn 1 with null nextCursor (anchor Turn 2 is excluded!)
    const p2 = await readSessionMessages({ sessionId, before: p1.nextCursor!, limitTurns: 2 }, { homeDir })
    expect(p2.turns).toHaveLength(1)
    expect(p2.turns[0]).toMatchObject({ runId: 'r1', status: 'completed' })
    expect(p2.turns[0]!.messages.map((m) => [m.messageId, m.text])).toEqual([
      ['r1', 'First question'],
      ['r1:a:1', 'Block 1A'],
      ['r1:a:2', 'Block 1B'],
    ])
    expect(p2.nextCursor).toBeNull()

    // Bad cursors rejected with invalid_config
    const wrongLogCursor = Buffer.from(JSON.stringify({ logId: 'other-log', offset: 150 })).toString('base64url')
    await expect(readSessionMessages({ sessionId, before: wrongLogCursor }, { homeDir })).rejects.toMatchObject({
      code: 'invalid_config',
    })
    const nonStartOffsetCursor = Buffer.from(JSON.stringify({ logId, offset: 5 })).toString('base64url')
    await expect(readSessionMessages({ sessionId, before: nonStartOffsetCursor }, { homeDir })).rejects.toMatchObject({
      code: 'invalid_config',
    })
    await expect(readSessionMessages({ sessionId: 'missing-id' }, { homeDir })).rejects.toMatchObject({
      code: 'session_not_found',
    })

    // Symlink journal fails read with session_recovery_failed
    const symlinkPath = getSessionJournalPath(sdkPaths, projectKey, 'sym-chat')
    symlinkSync(filePath, symlinkPath)
    await expect(readSessionMessages({ sessionId: 'sym-chat' }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
  })

  it('reports directory permission errors on listSessions when root cannot be read', async () => {
    if (process.getuid?.() === 0) return
    const { homeDir } = makeEnv()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    mkdirSync(sdkPaths.sdkProjectsDir, { recursive: true })
    chmodSync(sdkPaths.sdkProjectsDir, 0o000)
    try {
      await expect(listPersistedSessions({}, { homeDir })).rejects.toMatchObject({
        code: 'session_recovery_failed',
      })
    } finally {
      chmodSync(sdkPaths.sdkProjectsDir, 0o700)
    }
  })

  it('rejects <header>\\n\\n blank lines, orphan records after earlier turns, duplicate run records, non-monotonic seq, corrupt cursors, Windows reserved names, bad options, and symlinks', async () => {
    const { root: dir, homeDir } = makeEnv()
    const sdkPaths = deriveSdkStoragePaths(homeDir)
    const pk = computeProjectKey(dir)

    const mkHdr = (sessionId: string): JournalRecord => ({
      type: 'session.created',
      format: JOURNAL_FORMAT,
      version: 1,
      sessionId,
      threadId: sessionId,
      logId: `log-${sessionId}`,
      projectKey: pk,
      workspaceRoot: dir,
      seq: 1,
      ts: 1000,
    })

    // 1. Blank line immediately after header -> session_recovery_failed (not silently skipped at minOffset)
    const blankSid = 'adv-blank-line'
    const blankFile = getSessionJournalPath(sdkPaths, pk, blankSid)
    mkdirSync(join(sdkPaths.sdkProjectsDir, pk), { recursive: true })
    writeFileSync(
      blankFile,
      serializeJournalRecord(mkHdr(blankSid)) +
        '\n' +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'hi', seq: 2, ts: 1001 }),
    )
    await expect(readSessionMessages({ sessionId: blankSid }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // 2. Orphan turn.finished / message.completed even when an earlier valid turn exists!
    const orphanSid = 'adv-orphan-later'
    const orphanFile = getSessionJournalPath(sdkPaths, pk, orphanSid)
    writeFileSync(
      orphanFile,
      serializeJournalRecord(mkHdr(orphanSid)) +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'turn1', seq: 2, ts: 1001 }) +
        serializeJournalRecord({ type: 'message.completed', runId: 'r1', messageId: 'r1:a:1', role: 'assistant', text: 'ok', seq: 3, ts: 1002 }) +
        serializeJournalRecord({ type: 'turn.finished', runId: 'r1', status: 'completed', contextOffset: 0, seq: 4, ts: 1003 }) +
        serializeJournalRecord({ type: 'message.completed', runId: 'r-orphan', messageId: 'r-orphan:a:1', role: 'assistant', text: 'orphan!', seq: 5, ts: 1004 }),
    )
    await expect(readSessionMessages({ sessionId: orphanSid }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // 3. Duplicate turn.finished or duplicate turn.started for same runId
    const dupFinSid = 'adv-dup-finished'
    writeFileSync(
      getSessionJournalPath(sdkPaths, pk, dupFinSid),
      serializeJournalRecord(mkHdr(dupFinSid)) +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'hi', seq: 2, ts: 1001 }) +
        serializeJournalRecord({ type: 'turn.finished', runId: 'r1', status: 'completed', contextOffset: 0, seq: 3, ts: 1002 }) +
        serializeJournalRecord({ type: 'turn.finished', runId: 'r1', status: 'failed', contextOffset: 0, seq: 4, ts: 1003 }),
    )
    await expect(readSessionMessages({ sessionId: dupFinSid }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    const dupStartSid = 'adv-dup-started'
    writeFileSync(
      getSessionJournalPath(sdkPaths, pk, dupStartSid),
      serializeJournalRecord(mkHdr(dupStartSid)) +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'a', seq: 2, ts: 1001 }) +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'b', seq: 3, ts: 1002 }),
    )
    await expect(readSessionMessages({ sessionId: dupStartSid }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // 4. Non-monotonic seq <= header.seq
    const badSeqSid = 'adv-bad-seq'
    writeFileSync(
      getSessionJournalPath(sdkPaths, pk, badSeqSid),
      serializeJournalRecord(mkHdr(badSeqSid)) +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'a', seq: 1, ts: 1001 }),
    )
    await expect(readSessionMessages({ sessionId: badSeqSid }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // 5. Corrupt cursor target -> session_recovery_failed vs wrong record type -> invalid_config
    const cursorSid = 'adv-cursor-check'
    const hdrLine = serializeJournalRecord(mkHdr(cursorSid))
    const t1Line = serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'one', seq: 2, ts: 1001 })
    const m1Line = serializeJournalRecord({ type: 'message.completed', runId: 'r1', messageId: 'r1:a:1', role: 'assistant', text: 'ans', seq: 3, ts: 1002 })
    const t2Line = serializeJournalRecord({ type: 'turn.started', runId: 'r2', messageId: 'r2', text: 'two', seq: 4, ts: 1003 })
    writeFileSync(getSessionJournalPath(sdkPaths, pk, cursorSid), hdrLine + t1Line + m1Line + t2Line)

    const validPage1 = await readSessionMessages({ sessionId: cursorSid, limitTurns: 1 }, { homeDir })
    expect(validPage1.nextCursor).toBeTruthy()
    const nonTurnStartOffset = Buffer.byteLength(hdrLine + t1Line, 'utf8')
    const wrongTypeCursor = Buffer.from(
      JSON.stringify({ logId: `log-${cursorSid}`, offset: nonTurnStartOffset }),
      'utf8',
    ).toString('base64url')
    await expect(readSessionMessages({ sessionId: cursorSid, before: wrongTypeCursor }, { homeDir })).rejects.toMatchObject({
      code: 'invalid_config',
    })

    // Corrupt record bytes right at a line boundary cursor offset
    const corruptLine = '{broken-json-at-cursor\n'
    const corruptCursorSid = 'adv-corrupt-cursor'
    const cHdr = serializeJournalRecord(mkHdr(corruptCursorSid))
    const cT2 = serializeJournalRecord({ type: 'turn.started', runId: 'r2', messageId: 'r2', text: 'two', seq: 4, ts: 1003 })
    writeFileSync(getSessionJournalPath(sdkPaths, pk, corruptCursorSid), cHdr + corruptLine + cT2)
    const corruptOffset = Buffer.byteLength(cHdr, 'utf8')
    const corruptCursor = Buffer.from(
      JSON.stringify({ logId: `log-${corruptCursorSid}`, offset: corruptOffset }),
      'utf8',
    ).toString('base64url')
    await expect(readSessionMessages({ sessionId: corruptCursorSid, before: corruptCursor }, { homeDir })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // 6. inspectJournalRunForRecovery skips corrupt JSON lines instead of crashing with SyntaxError
    const badJsonSid = 'adv-inspect-bad-json'
    writeFileSync(
      getSessionJournalPath(sdkPaths, pk, badJsonSid),
      serializeJournalRecord(mkHdr(badJsonSid)) +
        serializeJournalRecord({ type: 'turn.started', runId: 'r1', messageId: 'r1', text: 'ok', seq: 2, ts: 1001 }) +
        '{"type":broken\n',
    )
    expect(inspectJournalRunForRecovery(sdkPaths, badJsonSid, `log-${badJsonSid}`, 'r1')).toMatchObject({
      foundJournal: true,
      matchingLog: true,
      hasTurnStarted: true,
    })

    // 7. Options validation & Windows reserved names in decodeListCursor
    await expect(listPersistedSessions([] as never, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
    await expect(listPersistedSessions({ limit: null as never }, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
    await expect(readSessionMessages({ sessionId: validPage1.turns.length ? cursorSid : cursorSid, limitTurns: null as never }, { homeDir })).rejects.toMatchObject({ code: 'invalid_config' })
    const reservedCursor = Buffer.from(
      JSON.stringify({ updatedAt: 1, sessionId: 'con' }),
      'utf8',
    ).toString('base64url')
    await expect(listPersistedSessions({ cursor: reservedCursor }, { homeDir })).rejects.toMatchObject({
      code: 'invalid_config',
    })

    // 8. Symlink directory throws in listPersistedSessions; root stray file conflicts duplicate sessionId cleanly
    const listHome = join(dir, 'list-home')
    const listPaths = deriveSdkStoragePaths(listHome)
    mkdirSync(join(listPaths.sdkProjectsDir, pk), { recursive: true })
    writeFileSync(getSessionJournalPath(listPaths, pk, 'stray-dup'), serializeJournalRecord(mkHdr('stray-dup')))
    writeFileSync(join(listPaths.sdkProjectsDir, 'stray-dup.jsonl'), '{}')
    await expect(listPersistedSessions({}, { homeDir: listHome })).resolves.toEqual({ sessions: [], nextCursor: null })
    await expect(readSessionMessages({ sessionId: 'stray-dup' }, { homeDir: listHome })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
    rmSync(join(listPaths.sdkProjectsDir, pk), { recursive: true, force: true })
    rmSync(join(listPaths.sdkProjectsDir, 'stray-dup.jsonl'))
    const outsideDir = join(dir, 'outside-proj')
    mkdirSync(outsideDir, { recursive: true })
    symlinkSync(outsideDir, join(listPaths.sdkProjectsDir, pk))
    await expect(listPersistedSessions({}, { homeDir: listHome })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
  })
})

describe('sessionStore multi-account userId isolation', () => {
  it('isolates sessions, history, and cursors across default and userId accounts while keeping runtime shared', async () => {
    const { root, homeDir, workspaceRoot } = makeEnv()
    const pk = computeProjectKey(workspaceRoot)
    const users = [undefined, 'alice@corp.com', 'bob@corp.com', 'Alice@corp.com', 'CON', '张飞@公司'] as const

    for (const [idx, userId] of users.entries()) {
      const paths = deriveSdkStoragePaths(homeDir, userId)
      expect(paths.runtimeConfigDir).toBe(join(homeDir, '.loom', 'agent-sdk', 'runtime'))
      if (userId !== undefined) {
        expect(paths.accountKey).toBe(computeAccountKey(userId))
        expect(paths.sdkProjectsDir).toContain(join('.loom', 'projects', 'agent-sdk', 'users', paths.accountKey!))
      } else {
        expect(paths.accountKey).toBeUndefined()
      }

      for (const sid of ['shared-sid', `only-${idx}`]) {
        const journalPath = getSessionJournalPath(paths, pk, sid)
        mkdirSync(join(paths.sdkProjectsDir, pk), { recursive: true })
        const label = userId ?? 'default-unscoped'
        const hdrLine = serializeJournalRecord({
          type: 'session.created',
          format: JOURNAL_FORMAT,
          version: 1,
          sessionId: sid,
          threadId: sid,
          logId: `log-${idx}-${sid}`,
          projectKey: pk,
          ...(paths.accountKey ? { accountKey: paths.accountKey } : {}),
          workspaceRoot,
          seq: 1,
          ts: 1000 + idx,
        })
        const tLine = serializeJournalRecord({
          type: 'turn.started',
          runId: 'r1',
          messageId: 'r1',
          text: `q-${label}-${sid}`,
          seq: 2,
          ts: 2000 + idx,
        })
        const mLine = serializeJournalRecord({
          type: 'message.completed',
          runId: 'r1',
          messageId: 'r1:a:1',
          role: 'assistant',
          text: `a-${label}-${sid}`,
          seq: 3,
          ts: 3000 + idx,
        })
        const ctxOffset = Buffer.byteLength(hdrLine + tLine + mLine, 'utf8')
        const ctxLine = serializeJournalRecord({
          type: 'context.base',
          runId: 'r1',
          messages: [],
          seq: 4,
          ts: 3500 + idx,
        })
        const finLine = serializeJournalRecord({
          type: 'turn.finished',
          runId: 'r1',
          status: 'completed',
          contextOffset: ctxOffset,
          seq: 5,
          ts: 4000 + idx,
        })
        writeFileSync(journalPath, hdrLine + tLine + mLine + ctxLine + finLine)
        const tsSec = (5000 + idx) / 1000
        utimesSync(journalPath, tsSec, tsSec)
      }
    }

    // Extra second page item for alice@corp.com & default to test pagination cursor scoping
    const defaultPaths = deriveSdkStoragePaths(homeDir)
    const alicePaths = deriveSdkStoragePaths(homeDir, 'alice@corp.com')

    for (const [idx, userId] of users.entries()) {
      const label = userId ?? 'default-unscoped'
      const listed = await listPersistedSessions({ userId }, { homeDir })
      expect(listed.sessions.map((s) => s.sessionId).sort()).toEqual([`only-${idx}`, 'shared-sid'])

      const hasShared = await hasPersistedSessionState({ sessionId: 'shared-sid', userId }, { homeDir })
      expect(hasShared).toBe(true)

      const otherIdx = (idx + 1) % users.length
      expect(await hasPersistedSessionState({ sessionId: `only-${otherIdx}`, userId }, { homeDir })).toBe(false)

      const msgs = await readSessionMessages({ sessionId: 'shared-sid', userId }, { homeDir })
      expect(msgs.turns).toHaveLength(1)
      expect(msgs.turns[0]!.messages.map((m) => m.text)).toEqual([
        `q-${label}-shared-sid`,
        `a-${label}-shared-sid`,
      ])
    }

    // Cursor emitted for alice@corp.com must fail with invalid_config for bob@corp.com and default
    const alicePage1 = await listPersistedSessions({ limit: 1, userId: 'alice@corp.com' }, { homeDir })
    expect(alicePage1.nextCursor).toBeTruthy()
    const alicePage2 = await listPersistedSessions(
      { limit: 1, userId: 'alice@corp.com', cursor: alicePage1.nextCursor! },
      { homeDir },
    )
    expect(alicePage2.sessions).toHaveLength(1)
    await expect(
      listPersistedSessions({ cursor: alicePage1.nextCursor!, userId: 'bob@corp.com' }, { homeDir }),
    ).rejects.toMatchObject({ code: 'invalid_config' })
    await expect(
      listPersistedSessions({ cursor: alicePage1.nextCursor! }, { homeDir }),
    ).rejects.toMatchObject({ code: 'invalid_config' })

    const defaultPage1 = await listPersistedSessions({ limit: 1 }, { homeDir })
    expect(defaultPage1.nextCursor).toBeTruthy()
    await expect(
      listPersistedSessions({ cursor: defaultPage1.nextCursor!, userId: 'alice@corp.com' }, { homeDir }),
    ).rejects.toMatchObject({ code: 'invalid_config' })

    // Invalid userId values fail closed with invalid_config (even when homeDir does not exist)
    const missingHome = join(root, 'does-not-exist-home')
    for (const bad of ['', '   ', '\t', 'bad\nuser', 'bad\0user', 'u-\uD800', 'u-\uD801', 'u\u200b', '\uFEFFx', 'a\u0085b', null, 123, 'x'.repeat(1025)]) {
      await expect(listPersistedSessions({ userId: bad as never }, { homeDir: missingHome })).rejects.toMatchObject({
        code: 'invalid_config',
      })
      await expect(readSessionMessages({ sessionId: 'shared-sid', userId: bad as never }, { homeDir: missingHome })).rejects.toMatchObject({
        code: 'invalid_config',
      })
      await expect(hasPersistedSessionState({ sessionId: 'shared-sid', userId: bad as never }, { homeDir: missingHome })).rejects.toMatchObject({
        code: 'invalid_config',
      })
    }

    // Tampered header accountKey inside user's directory or copied into default root fails closed
    const badHeaderSid = 'bad-acct-hdr'
    writeFileSync(
      getSessionJournalPath(alicePaths, pk, badHeaderSid),
      serializeJournalRecord({
        type: 'session.created',
        format: JOURNAL_FORMAT,
        version: 1,
        sessionId: badHeaderSid,
        threadId: badHeaderSid,
        logId: 'log-bad-acct',
        projectKey: pk,
        accountKey: computeAccountKey('bob@corp.com'),
        workspaceRoot,
        seq: 1,
        ts: 1000,
      }),
    )
    await expect(
      hasPersistedSessionState({ sessionId: badHeaderSid, userId: 'alice@corp.com' }, { homeDir }),
    ).rejects.toMatchObject({ code: 'session_recovery_failed' })

    const leakedToDefault = 'leaked-acct-default'
    writeFileSync(
      getSessionJournalPath(defaultPaths, pk, leakedToDefault),
      serializeJournalRecord({
        type: 'session.created',
        format: JOURNAL_FORMAT,
        version: 1,
        sessionId: leakedToDefault,
        threadId: leakedToDefault,
        logId: 'log-leaked',
        projectKey: pk,
        accountKey: alicePaths.accountKey,
        workspaceRoot,
        seq: 1,
        ts: 1000,
      }),
    )
    await expect(
      readSessionMessages({ sessionId: leakedToDefault }, { homeDir }),
    ).rejects.toMatchObject({ code: 'session_recovery_failed' })

    // Symlinked projects/agent-sdk/users directory is rejected even on un-scoped calls
    const symHome = join(root, 'sym-users-home')
    const symPaths = deriveSdkStoragePaths(symHome)
    const outsideUsers = join(root, 'outside-users')
    mkdirSync(symPaths.sdkProjectsDir, { recursive: true })
    mkdirSync(outsideUsers, { recursive: true })
    symlinkSync(outsideUsers, join(symPaths.sdkProjectsDir, 'users'))
    await expect(listPersistedSessions({}, { homeDir: symHome })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // Regular file named projects/agent-sdk/users fails closed identically in both un-scoped and scoped modes
    const regHome = join(root, 'reg-users-home')
    const regPaths = deriveSdkStoragePaths(regHome)
    mkdirSync(regPaths.sdkProjectsDir, { recursive: true })
    writeFileSync(join(regPaths.sdkProjectsDir, 'users'), 'not-a-dir')
    await expect(listPersistedSessions({}, { homeDir: regHome })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
    await expect(listPersistedSessions({ userId: 'alice@corp.com' }, { homeDir: regHome })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })

    // Symlinked top-level *.jsonl entry directly in sdkProjectsDir fails closed even in listPersistedSessions
    const symTopHome = join(root, 'sym-top-jsonl-home')
    const symTopPaths = deriveSdkStoragePaths(symTopHome)
    const strayTarget = join(root, 'stray-target.jsonl')
    mkdirSync(symTopPaths.sdkProjectsDir, { recursive: true })
    writeFileSync(strayTarget, '{}')
    symlinkSync(strayTarget, join(symTopPaths.sdkProjectsDir, 'symtop.jsonl'))
    await expect(listPersistedSessions({}, { homeDir: symTopHome })).rejects.toMatchObject({
      code: 'session_recovery_failed',
    })
  })

  it('surfaces normalized and scrubbed PersistedTurn.error from failed and interrupted turn.finished records', async () => {
    const { homeDir, workspaceRoot } = makeEnv()
    const sessionId = 'turn-errors-history'
    writeJournal(homeDir, workspaceRoot, sessionId, [
      headerRecord(sessionId, workspaceRoot, 1000),
      { type: 'turn.started', runId: 'r-ok', messageId: 'r-ok', text: 'Ok turn', seq: 2, ts: 1001 },
      { type: 'message.completed', runId: 'r-ok', messageId: 'r-ok:a:1', role: 'assistant', text: 'All good', seq: 3, ts: 1002 },
      { type: 'turn.finished', runId: 'r-ok', status: 'completed', contextOffset: 100, seq: 4, ts: 1003 },
      { type: 'turn.started', runId: 'r-ptl', messageId: 'r-ptl', text: 'Too long turn', seq: 5, ts: 2001 },
      {
        type: 'turn.finished',
        runId: 'r-ptl',
        status: 'failed',
        errorCode: 'invalid_request',
        errorMessage: 'Prompt is too long (Bearer sk-history-secret-999)',
        seq: 6,
        ts: 2002,
      },
      { type: 'turn.started', runId: 'r-crash', messageId: 'r-crash', text: 'Interrupted turn', seq: 7, ts: 3001 },
      {
        type: 'turn.finished',
        runId: 'r-crash',
        status: 'interrupted',
        errorMessage: 'Runtime shutdown timed out before turn completion',
        seq: 8,
        ts: 3002,
      },
      { type: 'turn.started', runId: 'r-empty-err', messageId: 'r-empty-err', text: 'Blank error turn', seq: 9, ts: 4001 },
      {
        type: 'turn.finished',
        runId: 'r-empty-err',
        status: 'failed',
        errorCode: 'model_request_error',
        errorMessage: '   ',
        seq: 10,
        ts: 4002,
      },
    ])

    const page = await readSessionMessages({ sessionId, limitTurns: 10 }, { homeDir })
    expect(page.turns).toHaveLength(4)
    expect(page.turns[0]?.error).toBeUndefined()
    expect(page.turns[1]).toMatchObject({
      runId: 'r-ptl',
      status: 'failed',
      error: {
        code: 'context_length_exceeded',
      },
    })
    expect(page.turns[1]?.error?.message).toContain('Prompt is too long')
    expect(page.turns[1]?.error?.message).not.toContain('sk-history-secret-999')
    // interrupted without errorCode must stay runtime_crashed even if errorMessage mentions "timed out"
    expect(page.turns[2]).toMatchObject({
      runId: 'r-crash',
      status: 'interrupted',
      error: {
        code: 'runtime_crashed',
        message: 'Runtime shutdown timed out before turn completion',
      },
    })
    // Empty/whitespace errorMessage falls back cleanly to "Run failed"
    expect(page.turns[3]).toMatchObject({
      runId: 'r-empty-err',
      status: 'failed',
      error: {
        code: 'model_request_error',
        message: 'Run failed',
      },
    })
  })
})
