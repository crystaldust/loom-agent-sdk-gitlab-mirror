import {
  closeSync,
  lstatSync,
  readdirSync,
} from 'node:fs'
import { join } from 'node:path'
import { isWorkspaceBindingInScope } from './container/workspaceBinding.js'
import { AgentSdkError, mapRuntimeErrorCode, scrubApiKey } from './errors.js'
import {
  ACCOUNT_KEY_PATTERN,
  computeProjectKey,
  deriveSdkStoragePathsFromAccountKey,
  getSessionJournalPath,
  inspectHomeDirReadOnly,
  inspectRelativeChainReadOnly,
  type InternalSdkDeps,
  PROJECT_KEY_PATTERN,
  resolveAccountKeyFromUserId,
  resolveReadOnlyStoragePaths,
  SDK_USERS_DIR_NAME,
  type SdkStoragePaths,
  SESSION_ID_PATTERN,
  validateSessionIdInput,
  WINDOWS_RESERVED_NAMES,
} from './internalDeps.js'
import {
  enumerateSdkProjectDirs,
  findLastLfBeforeSync,
  JOURNAL_READ_CHUNK_BYTES,
  type JournalLocation,
  locateUniqueJournalCandidate,
  openSafeJournalFile,
  readAndValidateJournalHeader,
  readExactRangeSync,
} from './journalFiles.js'
import {
  DEFAULT_GET_MESSAGES_LIMIT_TURNS,
  DEFAULT_LIST_SESSIONS_LIMIT,
  isContextLineFast,
  JournalRecordSchema,
  type JournalFinishedStatus,
  MAX_GET_MESSAGES_LIMIT_TURNS,
  MAX_LIST_SESSIONS_LIMIT,
  type SessionCreatedRecord,
  type TurnFinishedRecord,
  type TurnStartedRecord,
} from './journalSchema.js'
import type { PersistedMessage, PersistedSessionSummary, PersistedTurn } from './types.js'
import type { WorkspaceHistoryBinding } from './protocol/workspaceScope.js'

const BACKWARD_CHUNK_BYTES = JOURNAL_READ_CHUNK_BYTES

interface ListCursorPayload {
  updatedAt: number
  sessionId: string
  accountKey?: string
}

interface MessagesCursorPayload {
  logId: string
  offset: number
}

export interface JournalRunInspection {
  foundJournal: boolean
  matchingLog: boolean
  hasTurnStarted: boolean
  turnFinishedStatus?: JournalFinishedStatus
  errorCode?: string
  errorMessage?: string
}

export interface PersistedOpenPlan {
  sessionId: string
  projectKey: string
  journalFile: string
  lockFile: string
  artifactsDir: string
  existing: boolean
}

function encodeCursor(payload: object): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

function decodeBase64UrlJson(cursor: unknown, label: string): Record<string, unknown> {
  if (typeof cursor !== 'string' || cursor.length === 0 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new AgentSdkError('invalid_config', `Invalid ${label} cursor format`)
  }
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8')
    const reEncoded = Buffer.from(raw, 'utf8').toString('base64url')
    if (reEncoded !== cursor) {
      throw new AgentSdkError('invalid_config', `Malformed ${label} cursor encoding`)
    }
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new AgentSdkError('invalid_config', `Invalid ${label} cursor payload`)
    }
    return parsed as Record<string, unknown>
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    throw new AgentSdkError('invalid_config', `Invalid ${label} cursor`, err)
  }
}

function makeStoreRecoveryError(message: string, cause?: unknown): AgentSdkError {
  return new AgentSdkError('session_recovery_failed', message, cause)
}

function decodeListCursor(cursor: string, expectedAccountKey?: string): ListCursorPayload {
  const obj = decodeBase64UrlJson(cursor, 'listSessions')
  const keys = Object.keys(obj)
  const hasAccountKey = Object.prototype.hasOwnProperty.call(obj, 'accountKey')
  const allowedKeyCount = hasAccountKey ? 3 : 2
  if (
    keys.length !== allowedKeyCount ||
    typeof obj.updatedAt !== 'number' ||
    !Number.isFinite(obj.updatedAt) ||
    obj.updatedAt < 0 ||
    typeof obj.sessionId !== 'string' ||
    !SESSION_ID_PATTERN.test(obj.sessionId) ||
    WINDOWS_RESERVED_NAMES.test(obj.sessionId) ||
    (hasAccountKey && (typeof obj.accountKey !== 'string' || !ACCOUNT_KEY_PATTERN.test(obj.accountKey)))
  ) {
    throw new AgentSdkError('invalid_config', 'Invalid listSessions cursor fields')
  }
  const cursorAccountKey = typeof obj.accountKey === 'string' ? obj.accountKey : undefined
  if (cursorAccountKey !== expectedAccountKey) {
    throw new AgentSdkError('invalid_config', 'listSessions cursor does not belong to the requested account')
  }
  return {
    updatedAt: obj.updatedAt,
    sessionId: obj.sessionId,
    ...(cursorAccountKey ? { accountKey: cursorAccountKey } : {}),
  }
}

function decodeMessagesCursor(cursor: string): MessagesCursorPayload {
  const obj = decodeBase64UrlJson(cursor, 'getSessionMessages')
  const keys = Object.keys(obj)
  if (
    keys.length !== 2 ||
    typeof obj.logId !== 'string' ||
    obj.logId.length === 0 ||
    typeof obj.offset !== 'number' ||
    !Number.isInteger(obj.offset) ||
    obj.offset <= 0
  ) {
    throw new AgentSdkError('invalid_config', 'Invalid getSessionMessages before cursor fields')
  }
  return { logId: obj.logId, offset: obj.offset }
}

function openValidatedJournalHandle(
  filePath: string,
  expectedSessionId: string,
  expectedProjectKey: string,
  expectedAccountKey?: string,
): { fd: number; size: number; mtimeMs: number; validEnd: number; header: SessionCreatedRecord; headerEndOffset: number } {
  const opened = openSafeJournalFile({
    filePath,
    access: 'ro',
    makeError: makeStoreRecoveryError,
  })
  try {
    if (opened.size === 0) {
      throw makeStoreRecoveryError(`Empty session journal: ${filePath}`)
    }
    const lastLf = findLastLfBeforeSync(opened.fd, opened.size)
    if (lastLf === -1) {
      throw makeStoreRecoveryError(`Incomplete session header in ${filePath}`)
    }
    const validEnd = lastLf + 1
    const { header, headerEndOffset } = readAndValidateJournalHeader({
      fd: opened.fd,
      validEnd,
      expectedSessionId,
      expectedProjectKey,
      expectedAccountKey,
      filePath,
      makeError: makeStoreRecoveryError,
    })
    return {
      fd: opened.fd,
      size: opened.size,
      mtimeMs: opened.mtimeMs,
      validEnd,
      header,
      headerEndOffset,
    }
  } catch (err) {
    try {
      closeSync(opened.fd)
    } catch {
      // Ignore cleanup close error.
    }
    throw err
  }
}

export async function listPersistedSessions(
  options?: { limit?: number; cursor?: string; userId?: string },
  internalDeps?: InternalSdkDeps,
): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }> {
  if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw new AgentSdkError('invalid_config', 'listSessions options must be an object when provided')
  }
  const limit = options?.limit !== undefined ? options.limit : DEFAULT_LIST_SESSIONS_LIMIT
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIST_SESSIONS_LIMIT) {
    throw new AgentSdkError(
      'invalid_config',
      `listSessions.limit must be an integer between 1 and ${MAX_LIST_SESSIONS_LIMIT}`,
    )
  }
  const accountKey = resolveAccountKeyFromUserId(options?.userId)
  const cursor = options?.cursor !== undefined ? decodeListCursor(options.cursor, accountKey) : undefined

  const sdkPaths = resolveReadOnlyStoragePaths(internalDeps, accountKey, 'session_recovery_failed')
  if (!sdkPaths) {
    return { sessions: [], nextCursor: null }
  }
  const candidateCountBySessionId = new Map<string, number>()
  const validBySessionId = new Map<string, PersistedSessionSummary>()

  const listed = enumerateSdkProjectDirs({
    sdkPaths,
    errorCode: 'session_recovery_failed',
    makeError: makeStoreRecoveryError,
    onTopLevelJournal(dirName) {
      const topCandidateId = dirName.slice(0, -'.jsonl'.length)
      if (SESSION_ID_PATTERN.test(topCandidateId) && !WINDOWS_RESERVED_NAMES.test(topCandidateId)) {
        candidateCountBySessionId.set(topCandidateId, (candidateCountBySessionId.get(topCandidateId) ?? 0) + 2)
        validBySessionId.delete(topCandidateId)
      }
    },
  })
  if (!listed) {
    return { sessions: [], nextCursor: null }
  }

  for (const { dirName, projectDir } of listed.projectDirs) {
    let files: string[]
    try {
      files = readdirSync(projectDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new AgentSdkError('session_recovery_failed', `Cannot read project directory (${projectDir})`, err)
    }

    const isValidProjectKey = PROJECT_KEY_PATTERN.test(dirName)
    for (const fileName of files) {
      if (!fileName.endsWith('.jsonl')) continue
      const candidateId = fileName.slice(0, -'.jsonl'.length)
      if (!SESSION_ID_PATTERN.test(candidateId) || WINDOWS_RESERVED_NAMES.test(candidateId)) continue

      if (!isValidProjectKey) {
        candidateCountBySessionId.set(candidateId, (candidateCountBySessionId.get(candidateId) ?? 0) + 2)
        validBySessionId.delete(candidateId)
        continue
      }

      candidateCountBySessionId.set(candidateId, (candidateCountBySessionId.get(candidateId) ?? 0) + 1)
      if ((candidateCountBySessionId.get(candidateId) ?? 0) > 1) {
        validBySessionId.delete(candidateId)
        continue
      }

      const filePath = join(projectDir, fileName)
      let fd: number | undefined
      try {
        if (internalDeps?.historyWorkspaceBinding &&
          !isWorkspaceBindingInScope(sdkPaths, candidateId, internalDeps.historyWorkspaceBinding)) continue
        const opened = openValidatedJournalHandle(filePath, candidateId, dirName, sdkPaths.accountKey)
        fd = opened.fd
        validBySessionId.set(candidateId, {
          sessionId: opened.header.sessionId,
          workspaceRoot: opened.header.workspaceRoot,
          createdAt: opened.header.ts,
          updatedAt: opened.mtimeMs,
        })
      } catch {
        // Individual damaged/corrupted/unreadable headers are omitted cleanly in listSessions.
        validBySessionId.delete(candidateId)
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd)
          } catch {
            // Ignore cleanup close error.
          }
        }
      }
    }
  }

  const allValid = [...validBySessionId.values()].filter(
    (item) => candidateCountBySessionId.get(item.sessionId) === 1,
  )

  allValid.sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    if (b.sessionId < a.sessionId) return -1
    if (b.sessionId > a.sessionId) return 1
    return 0
  })

  const filtered = cursor
    ? allValid.filter(
        (item) =>
          item.updatedAt < cursor.updatedAt ||
          (item.updatedAt === cursor.updatedAt && item.sessionId < cursor.sessionId),
      )
    : allValid

  const page = filtered.slice(0, limit)
  const hasMore = filtered.length > limit
  const last = page[page.length - 1]
  const nextCursor = hasMore && last
    ? encodeCursor({
        updatedAt: last.updatedAt,
        sessionId: last.sessionId,
        ...(sdkPaths.accountKey ? { accountKey: sdkPaths.accountKey } : {}),
      })
    : null

  return { sessions: page, nextCursor }
}

/**
 * Iterate complete lines in `[minOffset, maxEndOffset)` in reverse order (from end down toward start)
 * using only chunked pread calls on the single open file descriptor. Context records are skipped
 * via prefix match without parsing their JSON payload.
 */
function* reverseIterateCompleteLines(
  fd: number,
  minOffset: number,
  maxEndOffset: number,
): Generator<{ startOffset: number; rawLine: string }> {
  if (minOffset >= maxEndOffset) return
  const endByte = readExactRangeSync(fd, maxEndOffset - 1, maxEndOffset)
  let cursor = endByte.length === 1 && endByte[0] === 0x0a ? maxEndOffset - 1 : maxEndOffset
  let trailingPieces: Buffer[] = []
  let carryLength = 0

  while (cursor > minOffset) {
    const readStart = Math.max(minOffset, cursor - BACKWARD_CHUNK_BYTES)
    const chunk = readExactRangeSync(fd, readStart, cursor)
    if (chunk.length === 0) break

    let lineEndInChunk = chunk.length
    for (let i = chunk.length - 1; i >= 0; i--) {
      if (chunk[i] === 0x0a) {
        const piece = chunk.subarray(i + 1, lineEndInChunk)
        const fullLine =
          trailingPieces.length > 0
            ? Buffer.concat([piece, ...trailingPieces], piece.length + carryLength)
            : piece
        trailingPieces = []
        carryLength = 0
        yield { startOffset: readStart + i + 1, rawLine: fullLine.toString('utf8') }
        lineEndInChunk = i
      }
    }

    if (lineEndInChunk > 0) {
      const prefix = chunk.subarray(0, lineEndInChunk)
      trailingPieces.unshift(Buffer.from(prefix))
      carryLength += prefix.length
    }
    cursor = readStart
  }

  const firstLine =
    trailingPieces.length > 0 ? Buffer.concat(trailingPieces, carryLength).toString('utf8') : ''
  yield { startOffset: minOffset, rawLine: firstLine }
}

function readSingleLineFromOffset(fd: number, startOffset: number, validEnd: number): string {
  const chunks: Buffer[] = []
  let pos = startOffset
  while (pos < validEnd) {
    const end = Math.min(validEnd, pos + BACKWARD_CHUNK_BYTES)
    const chunk = readExactRangeSync(fd, pos, end)
    if (chunk.length === 0) break
    const lf = chunk.indexOf(0x0a)
    if (lf !== -1) {
      chunks.push(chunk.subarray(0, lf))
      return Buffer.concat(chunks).toString('utf8')
    }
    chunks.push(chunk)
    pos = end
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function validateHistoryLimitTurns(raw: unknown, label = 'getSessionMessages.limitTurns'): number {
  const limitTurns = raw === undefined ? DEFAULT_GET_MESSAGES_LIMIT_TURNS : raw
  if (typeof limitTurns !== 'number' || !Number.isInteger(limitTurns) || limitTurns < 1 || limitTurns > MAX_GET_MESSAGES_LIMIT_TURNS) {
    throw new AgentSdkError('invalid_config', `${label} must be an integer between 1 and ${MAX_GET_MESSAGES_LIMIT_TURNS}`)
  }
  return limitTurns
}

export async function readSessionMessages(
  options: { sessionId: string; userId?: string; before?: string; limitTurns?: number },
  internalDeps?: InternalSdkDeps,
): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'getSessionMessages options with sessionId are required')
  }
  const sessionId = validateSessionIdInput(options.sessionId)
  const accountKey = resolveAccountKeyFromUserId(options.userId)
  const limitTurns = validateHistoryLimitTurns(options.limitTurns)
  const beforeCursor = options.before !== undefined ? decodeMessagesCursor(options.before) : undefined

  const sdkPaths = resolveReadOnlyStoragePaths(internalDeps, accountKey, 'session_recovery_failed')
  if (!sdkPaths) {
    throw new AgentSdkError('session_not_found', `No persisted session "${sessionId}" found`)
  }
  if (internalDeps?.historyWorkspaceBinding &&
    !isWorkspaceBindingInScope(sdkPaths, sessionId, internalDeps.historyWorkspaceBinding)) {
    throw new AgentSdkError('session_not_found', `No persisted session "${sessionId}" found`)
  }
  return readAccountSessionMessages(sdkPaths, sessionId, limitTurns, { beforeCursor })
}

export function readAccountSessionMessages(
  sdkPaths: SdkStoragePaths,
  sessionId: string,
  limitTurns: number,
  {
    beforeCursor,
    expectedLogId,
    apiKeyForRedaction,
  }: { beforeCursor?: MessagesCursorPayload; expectedLogId?: string; apiKeyForRedaction?: string },
): { turns: PersistedTurn[]; nextCursor: string | null } {
  const match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeStoreRecoveryError })
  if (!match) {
    throw new AgentSdkError('session_not_found', `No persisted session "${sessionId}" found`)
  }

  const { fd, validEnd, header, headerEndOffset } = openValidatedJournalHandle(
    match.journalPath,
    sessionId,
    match.projectKey,
    sdkPaths.accountKey,
  )
  try {
    if (expectedLogId !== undefined && header.logId !== expectedLogId) {
      throw makeStoreRecoveryError(`Session "${sessionId}" journal changed during restoration`)
    }
    let scanEndOffset = validEnd
    let initialAnchorSeq: number | undefined
    if (beforeCursor !== undefined) {
      if (beforeCursor.logId !== header.logId) {
        throw new AgentSdkError('invalid_config', 'before cursor does not belong to the active session log')
      }
      if (beforeCursor.offset < headerEndOffset || beforeCursor.offset >= validEnd) {
        throw new AgentSdkError('invalid_config', 'before cursor offset is out of range for session journal')
      }
      const prevByte = readExactRangeSync(fd, beforeCursor.offset - 1, beforeCursor.offset)
      if (prevByte.length !== 1 || prevByte[0] !== 0x0a) {
        throw new AgentSdkError('invalid_config', 'before cursor does not align with a record boundary')
      }
      const anchorLine = readSingleLineFromOffset(fd, beforeCursor.offset, validEnd)
      if (isContextLineFast(anchorLine)) {
        throw new AgentSdkError('invalid_config', 'before cursor does not point to a turn.started record')
      }
      let anchorJson: unknown
      try {
        anchorJson = JSON.parse(anchorLine)
      } catch {
        throw new AgentSdkError('session_recovery_failed', `Corrupt record at cursor offset ${beforeCursor.offset}`)
      }
      const anchorParsed = JournalRecordSchema.safeParse(anchorJson)
      if (!anchorParsed.success) {
        throw new AgentSdkError('session_recovery_failed', `Corrupt record schema at cursor offset ${beforeCursor.offset}`)
      }
      if (anchorParsed.data.type !== 'turn.started') {
        throw new AgentSdkError('invalid_config', 'before cursor does not point to a turn.started record')
      }
      initialAnchorSeq = anchorParsed.data.seq
      scanEndOffset = beforeCursor.offset
    }

    if (scanEndOffset <= headerEndOffset) {
      return { turns: [], nextCursor: null }
    }

    interface CollectedTurn {
      runId: string
      startOffset: number
      startSeq: number
      finished?: TurnFinishedRecord
      messages: Array<PersistedMessage & { seq: number }>
    }

    const startedRunIds = new Set<string>()
    const finishedRunIds = new Set<string>()
    const finishedBeforeStarted = new Map<string, TurnFinishedRecord>()
    const assistantBeforeStarted = new Map<string, Array<PersistedMessage & { seq: number }>>()
    const collectedOrder: CollectedTurn[] = []
    let hasEarlierTurn = false
    let pageFull = false
    let prevSeenHigherSeq: number | undefined = initialAnchorSeq

    for (const { startOffset, rawLine } of reverseIterateCompleteLines(fd, headerEndOffset, scanEndOffset)) {
      if (rawLine.length === 0) {
        throw new AgentSdkError('session_recovery_failed', `Unexpected blank line at offset ${startOffset}`)
      }
      if (isContextLineFast(rawLine)) continue

      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(rawLine)
      } catch (err) {
        throw new AgentSdkError('session_recovery_failed', `Corrupt JSON record at offset ${startOffset}`, err)
      }
      const parsed = JournalRecordSchema.safeParse(parsedJson)
      if (!parsed.success) {
        throw new AgentSdkError(
          'session_recovery_failed',
          `Invalid journal record at offset ${startOffset}: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
        )
      }
      const rec = parsed.data
      if (rec.type === 'session.created') {
        throw new AgentSdkError('session_recovery_failed', `Unexpected session.created record at offset ${startOffset}`)
      }
      if (rec.seq <= header.seq) {
        throw new AgentSdkError('session_recovery_failed', `Record seq ${rec.seq} must exceed header seq at offset ${startOffset}`)
      }
      if (prevSeenHigherSeq !== undefined && rec.seq >= prevSeenHigherSeq) {
        throw new AgentSdkError('session_recovery_failed', `Non-monotonic record seq ${rec.seq} at offset ${startOffset}`)
      }
      prevSeenHigherSeq = rec.seq

      if (pageFull) {
        if (rec.type === 'turn.started') {
          hasEarlierTurn = true
          break
        }
        continue
      }

      if (rec.type === 'turn.finished') {
        if (finishedRunIds.has(rec.runId)) {
          throw new AgentSdkError('session_recovery_failed', `Duplicate turn.finished record for run "${rec.runId}"`)
        }
        finishedRunIds.add(rec.runId)
        finishedBeforeStarted.set(rec.runId, rec)
        continue
      }

      if (rec.type === 'message.completed') {
        const list = assistantBeforeStarted.get(rec.runId) ?? []
        list.push({
          messageId: rec.messageId,
          role: 'assistant',
          text: rec.text,
          timestamp: rec.ts,
          seq: rec.seq,
        })
        assistantBeforeStarted.set(rec.runId, list)
        continue
      }

      if (rec.type === 'turn.started') {
        const started: TurnStartedRecord = rec
        if (startedRunIds.has(started.runId)) {
          throw new AgentSdkError('session_recovery_failed', `Duplicate turn.started record for run "${started.runId}"`)
        }
        startedRunIds.add(started.runId)
        const pendingMsgs = assistantBeforeStarted.get(started.runId) ?? []
        assistantBeforeStarted.delete(started.runId)
        const finished = finishedBeforeStarted.get(started.runId)
        finishedBeforeStarted.delete(started.runId)

        const turn: CollectedTurn = {
          runId: started.runId,
          startOffset,
          startSeq: started.seq,
          finished,
          messages: [
            {
              messageId: started.messageId,
              role: 'user',
              text: started.text,
              ...(started.attachments ? { attachments: started.attachments.map(item => ({
                ...item, available: finished?.status === 'completed',
              })) } : {}),
              timestamp: started.ts,
              seq: started.seq,
            },
            ...pendingMsgs,
          ],
        }
        collectedOrder.push(turn)
        if (collectedOrder.length >= limitTurns) {
          pageFull = true
        }
      }
    }

    if (assistantBeforeStarted.size > 0 || finishedBeforeStarted.size > 0) {
      throw new AgentSdkError('session_recovery_failed', `Orphaned assistant or terminal record found in ${match.journalPath}`)
    }

    if (collectedOrder.length === 0) {
      return { turns: [], nextCursor: null }
    }

    collectedOrder.sort((a, b) => a.startSeq - b.startSeq)
    const oldestTurn = collectedOrder[0]!
    const turns: PersistedTurn[] = collectedOrder.map((t) => {
      t.messages.sort((a, b) => a.seq - b.seq)
      const rawErrorMessage =
        typeof t.finished?.errorMessage === 'string' && t.finished.errorMessage.trim().length > 0
          ? t.finished.errorMessage
          : undefined
      const error =
        t.finished &&
        (t.finished.status === 'failed' || t.finished.status === 'interrupted') &&
        (t.finished.errorCode !== undefined || t.finished.errorMessage !== undefined)
          ? {
              code:
                t.finished.status === 'interrupted' && !t.finished.errorCode
                  ? 'runtime_crashed'
                  : mapRuntimeErrorCode(t.finished.errorCode, rawErrorMessage),
              message: scrubApiKey(rawErrorMessage ?? `Run ${t.finished.status}`, apiKeyForRedaction),
            }
          : undefined
      return {
        runId: t.runId,
        status: t.finished ? t.finished.status : 'pending',
        messages: t.messages.map(({ messageId, role, text, timestamp, attachments }) => ({
          messageId,
          role,
          text,
          timestamp,
          ...(attachments ? { attachments } : {}),
        })),
        ...(error ? { error } : {}),
      }
    })

    const nextCursor = hasEarlierTurn
      ? encodeCursor({ logId: header.logId, offset: oldestTurn.startOffset })
      : null

    return { turns, nextCursor }
  } finally {
    closeSync(fd)
  }
}

export async function hasPersistedSessionState(
  options: { sessionId: string; userId?: string },
  internalDeps?: InternalSdkDeps,
): Promise<boolean> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'options with sessionId are required')
  }
  const sessionId = validateSessionIdInput(options.sessionId)
  const accountKey = resolveAccountKeyFromUserId(options.userId)
  const sdkPaths = resolveReadOnlyStoragePaths(internalDeps, accountKey, 'session_recovery_failed')
  if (!sdkPaths) return false
  return readPersistedSessionLogId(sdkPaths, sessionId, internalDeps?.historyWorkspaceBinding) !== undefined
}

export function readPersistedSessionLogId(
  sdkPaths: SdkStoragePaths,
  sessionId: string,
  workspaceBinding?: WorkspaceHistoryBinding,
): string | undefined {
  if (workspaceBinding && !isWorkspaceBindingInScope(sdkPaths, sessionId, workspaceBinding)) return undefined
  const match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeStoreRecoveryError })
  if (!match) return undefined

  const { fd, header } = openValidatedJournalHandle(match.journalPath, sessionId, match.projectKey, sdkPaths.accountKey)
  closeSync(fd)
  return header.logId
}

export function resolvePersistedOpenPlan(
  sdkPaths: SdkStoragePaths,
  sessionId: string,
  realWorkspaceRoot: string,
  persistenceMode: 'create_or_resume' | 'resume_only',
): PersistedOpenPlan {
  const match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeStoreRecoveryError })
  if (match) {
    // Also check header identity upfront so corrupt/mismatched headers fail fast.
    const { fd } = openValidatedJournalHandle(match.journalPath, sessionId, match.projectKey, sdkPaths.accountKey)
    closeSync(fd)
    return {
      sessionId,
      projectKey: match.projectKey,
      journalFile: match.journalPath,
      lockFile: join(sdkPaths.locksDir, `${sessionId}.lock`),
      artifactsDir: join(sdkPaths.artifactsRootDir, sessionId),
      existing: true,
    }
  }

  if (persistenceMode === 'resume_only') {
    throw new AgentSdkError('session_not_found', `No persisted session "${sessionId}" found`)
  }

  const artifactsCheck = inspectRelativeChainReadOnly(
    sdkPaths.realHomeDir,
    [...sdkPaths.artifactsRootSegments, sessionId],
    'dir',
    'session_recovery_failed',
  )
  if (artifactsCheck.exists) {
    throw new AgentSdkError(
      'session_recovery_failed',
      `Residual persisted artifacts already exist without a journal for session "${sessionId}"`,
    )
  }

  const projectKey = computeProjectKey(realWorkspaceRoot)
  return {
    sessionId,
    projectKey,
    journalFile: getSessionJournalPath(sdkPaths, projectKey, sessionId),
    lockFile: join(sdkPaths.locksDir, `${sessionId}.lock`),
    artifactsDir: join(sdkPaths.artifactsRootDir, sessionId),
    existing: false,
  }
}

export function inspectJournalRunForRecovery(
  sdkPaths: SdkStoragePaths,
  sessionId: string,
  expectedLogId: string,
  runId: string,
): JournalRunInspection {
  let match: JournalLocation | null
  try {
    match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeStoreRecoveryError })
  } catch {
    return { foundJournal: false, matchingLog: false, hasTurnStarted: false }
  }
  if (!match) {
    return { foundJournal: false, matchingLog: false, hasTurnStarted: false }
  }

  let fd: number | undefined
  try {
    const opened = openValidatedJournalHandle(match.journalPath, sessionId, match.projectKey, sdkPaths.accountKey)
    fd = opened.fd
    if (opened.header.logId !== expectedLogId) {
      return { foundJournal: true, matchingLog: false, hasTurnStarted: false }
    }

    let hasTurnStarted = false
    let finishedRec: TurnFinishedRecord | undefined
    for (const { rawLine } of reverseIterateCompleteLines(fd, opened.headerEndOffset, opened.validEnd)) {
      if (!rawLine || isContextLineFast(rawLine)) continue
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(rawLine)
      } catch {
        continue
      }
      const parsed = JournalRecordSchema.safeParse(parsedJson)
      if (!parsed.success) continue
      const rec = parsed.data
      if (rec.type === 'turn.finished' && rec.runId === runId && !finishedRec) {
        finishedRec = rec
      } else if (rec.type === 'turn.started' && rec.runId === runId) {
        hasTurnStarted = true
        break
      }
    }

    return {
      foundJournal: true,
      matchingLog: true,
      hasTurnStarted,
      turnFinishedStatus: finishedRec?.status,
      errorCode: finishedRec?.errorCode,
      errorMessage: finishedRec?.errorMessage,
    }
  } catch {
    return { foundJournal: true, matchingLog: false, hasTurnStarted: false }
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close error.
      }
    }
  }
}

export function inspectLatestJournalRunBySessionId(
  sdkPaths: SdkStoragePaths,
  sessionId: string,
  runId: string,
  expectedLogId?: string,
): JournalRunInspection {
  if (expectedLogId) {
    return inspectJournalRunForRecovery(sdkPaths, sessionId, expectedLogId, runId)
  }
  let match: JournalLocation | null
  try {
    match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeStoreRecoveryError })
  } catch {
    return { foundJournal: false, matchingLog: false, hasTurnStarted: false }
  }
  if (!match) {
    return { foundJournal: false, matchingLog: false, hasTurnStarted: false }
  }
  let fd: number | undefined
  let logId: string | undefined
  try {
    const opened = openValidatedJournalHandle(match.journalPath, sessionId, match.projectKey, sdkPaths.accountKey)
    fd = opened.fd
    logId = opened.header.logId
  } catch {
    return { foundJournal: true, matchingLog: false, hasTurnStarted: false }
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close error.
      }
    }
  }
  return inspectJournalRunForRecovery(sdkPaths, sessionId, logId, runId)
}
