import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isWorkspaceBindingInScope, prepareWorkspaceBinding, verifyOrPersistWorkspaceBinding } from '../../../../src/container/workspaceBinding.js'
import { AgentSdkError } from '../../../../src/errors.js'
import {
  computeProjectKey,
  deriveSdkStoragePathsFromAccountKey,
  ensureSdkDirectoryChain,
  getSessionArtifactsPath,
  getSessionJournalPath,
  getSessionLockPath,
  inspectHomeDirReadOnly,
  inspectRelativeChainReadOnly,
  normalizeAccountKeyInput,
  normalizePathKey,
  SDK_USERS_DIR_NAME,
  type SdkStoragePaths,
  validateSessionIdInput,
} from '../../../../src/internalDeps.js'
import {
  findLastLfBeforeSync,
  locateUniqueJournalCandidate,
  openSafeJournalFile,
  parseAndValidateJournalHeaderLine,
  readAndValidateJournalHeader,
  readExactRangeSync,
} from '../../../../src/journalFiles.js'
import {
  CONTEXT_BASE_INTERVAL_TURNS,
  ContextBaseRecordSchema,
  ContextPatchRecordSchema,
  isContextLineFast,
  JOURNAL_FORMAT,
  JOURNAL_VERSION,
  JournalRecordSchema,
  JournalTextRefSchema,
  MessageCompletedRecordSchema,
  serializeJournalRecord,
  type JournalRecord,
  type JournalTextRef,
  type SessionCreatedRecord,
  type TurnFinishedRecord,
  TurnFinishedRecordSchema,
  TurnStartedRecordSchema,
} from '../../../../src/journalSchema.js'
import type { AttachmentDescriptor } from '../../../../src/types.js'
import type { WorkspaceBindingInput, WorkspaceHistoryBinding } from '../../../../src/protocol/workspaceScope.js'
import type { Message } from '../types/message.js'
import { randomUUID } from '../utils/crypto.js'
import { acquireSessionLock, applyPosixCloexecIfSupported, type SessionLockHandle } from './sessionLock.js'
import { assertValidContextForRecovery, MessageSchema, SessionRecoveryError } from './threadRecovery.js'

export class SessionNotFoundError extends Error {
  readonly code = 'session_not_found' as const
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'SessionNotFoundError'
    if (cause !== undefined) {
      ;(this as Error & { cause?: unknown }).cause = cause
    }
  }
}

export class SessionBusyError extends Error {
  readonly code = 'session_busy' as const
  constructor(message: string) {
    super(message)
    this.name = 'SessionBusyError'
  }
}

export class SessionPersistenceError extends Error {
  readonly code = 'session_persistence_failed' as const
  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'SessionPersistenceError'
    if (cause !== undefined) {
      ;(this as Error & { cause?: unknown }).cause = cause
    }
  }
}

export interface CommittedTextEntry {
  offset: number
  recordType: 'turn.started' | 'message.completed'
  messageId: string
  text: string
}

interface CompletedCheckpointMeta {
  finishedOffset: number
  turnsSinceBase: number
  messages: Message[]
  maxTurns?: number
}

export interface OpenJournalOptions {
  sdkHomeDir?: string
  accountKey?: string
  sessionId: string
  threadId: string
  workspaceRoot: string
  projectKey: string
  journalFile: string
  lockFile: string
  artifactsDir: string
  persistenceMode: 'create_or_resume' | 'resume_only'
  workspaceBinding?: WorkspaceBindingInput
}

export interface OpenedSessionJournal {
  writer: SessionJournalWriter
  lock: SessionLockHandle
  logId: string
  journalFile: string
  artifactsDir: string
  restored: boolean
  messages: Message[]
  restoredMessageCount: number
  maxTurns?: number
}

const READ_CHUNK_SIZE = 65_536
const HEADER_MAX_BYTES = 131_072
const WIN32_RENAME_DELAY = new Int32Array(new SharedArrayBuffer(4))

function fsyncDirectoryBestEffort(dirPath: string): void {
  if (process.platform === 'win32') return
  let fd: number | undefined
  try {
    const nodeConstants = constants as Record<string, number>
    fd = openSync(dirPath, constants.O_RDONLY | (nodeConstants.O_CLOEXEC ?? 0))
    fsyncSync(fd)
  } catch {
    // Some filesystems disallow fsync on directory descriptors.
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

function renameSyncSafely(fromPath: string, toPath: string): void {
  const attempts = process.platform === 'win32' ? 4 : 1
  for (let i = 0; i < attempts; i++) {
    try {
      renameSync(fromPath, toPath)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && i < attempts - 1) {
        Atomics.wait(WIN32_RENAME_DELAY, 0, 0, 25 * (i + 1))
        continue
      }
      throw err
    }
  }
}

function writeAllSync(fd: number, buf: Buffer, fileOffset: number): void {
  let written = 0
  while (written < buf.length) {
    const n = writeSync(fd, buf, written, buf.length - written, fileOffset + written)
    if (n <= 0) {
      throw new Error('Short write returned 0 bytes')
    }
    written += n
  }
}

function makeJournalRecoveryError(message: string, cause?: unknown): SessionRecoveryError {
  return new SessionRecoveryError(message, cause)
}

function openJournalRw(filePath: string): { fd: number; size: number } {
  const opened = openSafeJournalFile({
    filePath,
    access: 'rw',
    makeError: makeJournalRecoveryError,
    onFdOpened: applyPosixCloexecIfSupported,
  })
  return { fd: opened.fd, size: opened.size }
}

function scanSessionTmpFiles(options: {
  sdkProjectsDir: string
  sessionId: string
  skipUsersDir: boolean
  deleteMatches: boolean
}): boolean {
  const { sdkProjectsDir, sessionId, skipUsersDir, deleteMatches } = options
  const tmpPrefixA = `.${sessionId}.jsonl.tmp.`
  const tmpPrefixB = `${sessionId}.jsonl.tmp.`
  let entries: string[]
  try {
    entries = readdirSync(sdkProjectsDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new SessionRecoveryError(`Cannot read SDK projects directory (${sdkProjectsDir})`, err)
  }

  let matched = false
  for (const projName of entries) {
    const projDir = join(sdkProjectsDir, projName)
    let st
    try {
      st = lstatSync(projDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new SessionRecoveryError(`Cannot inspect SDK project directory (${projDir})`, err)
    }
    if (st.isSymbolicLink()) {
      throw new SessionRecoveryError(`SDK project directory must not be a symlink: ${projDir}`)
    }
    if (skipUsersDir && projName === SDK_USERS_DIR_NAME) {
      if (!st.isDirectory()) {
        throw new SessionRecoveryError(`SDK users path is not a directory: ${projDir}`)
      }
      continue
    }
    if (!st.isDirectory()) continue

    let files: string[]
    try {
      files = readdirSync(projDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new SessionRecoveryError(`Cannot read SDK project directory (${projDir})`, err)
    }
    for (const name of files) {
      if (name.startsWith(tmpPrefixA) || name.startsWith(tmpPrefixB)) {
        if (!deleteMatches) return true
        rmSync(join(projDir, name), { recursive: true, force: true })
        matched = true
      }
    }
  }
  return matched
}

function hashText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function structuralEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (typeof a !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!structuralEqual(a[i], b[i])) return false
    }
    return true
  }
  const recA = a as Record<string, unknown>
  const recB = b as Record<string, unknown>
  const keysA = Object.keys(recA)
  const keysB = Object.keys(recB)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false
    if (!structuralEqual(recA[key], recB[key])) return false
  }
  return true
}

function resolveTextRef(
  refRaw: unknown,
  contextOffset: number,
  committedByOffset: ReadonlyMap<number, CommittedTextEntry>,
): string {
  const parsed = JournalTextRefSchema.safeParse(refRaw)
  if (!parsed.success) {
    throw new SessionRecoveryError(`Invalid textRef structure in context checkpoint: ${parsed.error.issues[0]?.message ?? 'bad textRef'}`)
  }
  const ref = parsed.data
  if (ref.offset <= 0 || ref.offset >= contextOffset) {
    throw new SessionRecoveryError(`Out-of-bounds textRef offset ${ref.offset} (context offset ${contextOffset})`)
  }
  const target = committedByOffset.get(ref.offset)
  if (!target) {
    throw new SessionRecoveryError(`Missing textRef target at byte offset ${ref.offset}`)
  }
  if (target.recordType !== ref.recordType || target.messageId !== ref.messageId) {
    throw new SessionRecoveryError(
      `textRef identity mismatch at offset ${ref.offset}: expected (${ref.recordType}, ${ref.messageId}), got (${target.recordType}, ${target.messageId})`,
    )
  }
  return target.text
}

function decodeContextMessages(
  rawMessages: unknown[],
  contextOffset: number,
  committedByOffset: ReadonlyMap<number, CommittedTextEntry>,
): Message[] {
  const decoded: Message[] = []
  for (const rawMsg of rawMessages) {
    if (typeof rawMsg !== 'object' || rawMsg === null || Array.isArray(rawMsg)) {
      throw new SessionRecoveryError('Invalid message element in context checkpoint')
    }
    const clone = { ...(rawMsg as Record<string, unknown>) }
    if ((clone.type === 'user' || clone.type === 'assistant') && typeof clone.message === 'object' && clone.message !== null) {
      const inner = { ...(clone.message as Record<string, unknown>) }
      const content = inner.content
      if (typeof content === 'object' && content !== null && !Array.isArray(content) && 'textRef' in content) {
        inner.content = resolveTextRef((content as { textRef: unknown }).textRef, contextOffset, committedByOffset)
      } else if (Array.isArray(content)) {
        inner.content = content.map((block) => {
          if (typeof block !== 'object' || block === null || Array.isArray(block)) return block
          const b = block as Record<string, unknown>
          if (b.type === 'text' && 'textRef' in b) {
            const { textRef, ...rest } = b
            return {
              ...rest,
              text: resolveTextRef(textRef, contextOffset, committedByOffset),
            }
          }
          return block
        })
      }
      clone.message = inner
    }
    const validated = MessageSchema.safeParse(clone)
    if (!validated.success) {
      throw new SessionRecoveryError(`Corrupt native message in context checkpoint: ${validated.error.issues[0]?.message ?? 'invalid message'}`)
    }
    decoded.push(validated.data as Message)
  }
  return decoded
}

function hasCompactBoundary(messages: readonly Message[]): boolean {
  for (const msg of messages) {
    if (msg.type === 'system' && msg.subtype === 'compact_boundary') {
      return true
    }
  }
  return false
}

export class SessionJournalWriter {
  private fd: number
  private fileSize: number
  private nextSeq: number
  readonly logId: string
  readonly sessionId: string
  readonly threadId: string
  readonly journalFile: string
  private lastCompleted: CompletedCheckpointMeta | null
  private closed = false
  private readonly textIndex = new Map<string, CommittedTextEntry[]>()
  private readonly committedByOffset = new Map<number, CommittedTextEntry>()

  constructor(params: {
    fd: number
    fileSize: number
    nextSeq: number
    logId: string
    sessionId: string
    threadId: string
    journalFile: string
    lastCompleted: CompletedCheckpointMeta | null
    committedEntries: readonly CommittedTextEntry[]
  }) {
    this.fd = params.fd
    this.fileSize = params.fileSize
    this.nextSeq = params.nextSeq
    this.logId = params.logId
    this.sessionId = params.sessionId
    this.threadId = params.threadId
    this.journalFile = params.journalFile
    this.lastCompleted = params.lastCompleted
    for (const entry of params.committedEntries) {
      this.registerCommittedEntry(entry)
    }
  }

  getCommittedState(): {
    messages: Message[]
    maxTurns?: number
    lastCompletedFinishedOffset?: number
  } {
    return {
      messages: this.lastCompleted ? [...this.lastCompleted.messages] : [],
      maxTurns: this.lastCompleted?.maxTurns,
      lastCompletedFinishedOffset: this.lastCompleted?.finishedOffset,
    }
  }

  private registerCommittedEntry(entry: CommittedTextEntry): void {
    this.committedByOffset.set(entry.offset, entry)
    const digest = hashText(entry.text)
    const list = this.textIndex.get(digest)
    if (list) {
      list.push(entry)
    } else {
      this.textIndex.set(digest, [entry])
    }
  }

  private findVerbatimTextRef(text: string): JournalTextRef | undefined {
    const candidates = this.textIndex.get(hashText(text))
    if (!candidates) return undefined
    for (let i = candidates.length - 1; i >= 0; i--) {
      const candidate = candidates[i]!
      if (candidate.text === text) {
        return {
          offset: candidate.offset,
          recordType: candidate.recordType,
          messageId: candidate.messageId,
        }
      }
    }
    return undefined
  }

  private encodeMessageForCheckpoint(msg: Message): unknown {
    if (msg.type !== 'user' && msg.type !== 'assistant') {
      return msg
    }
    if (msg.type === 'user' && 'isCompactSummary' in msg && msg.isCompactSummary === true) {
      return msg
    }
    const content = msg.message?.content
    if (typeof content === 'string') {
      const ref = this.findVerbatimTextRef(content)
      if (!ref) return msg
      return {
        ...msg,
        message: {
          ...msg.message,
          content: { textRef: ref },
        },
      }
    }
    if (!Array.isArray(content)) return msg
    let changed = false
    const encodedBlocks = content.map((block) => {
      if (typeof block !== 'object' || block === null || Array.isArray(block)) return block
      const b = block as Record<string, unknown>
      if (b.type === 'text' && typeof b.text === 'string') {
        const ref = this.findVerbatimTextRef(b.text)
        if (ref) {
          changed = true
          const { text: _omitted, ...rest } = b
          return { ...rest, textRef: ref }
        }
      }
      return block
    })
    if (!changed) return msg
    return {
      ...msg,
      message: {
        ...msg.message,
        content: encodedBlocks,
      },
    }
  }

  private appendRecordSync(record: JournalRecord, sync: boolean): number {
    if (this.closed) {
      throw new SessionPersistenceError('Journal writer is already closed')
    }
    const offset = this.fileSize
    const serialized = serializeJournalRecord(record)
    const buf = Buffer.from(serialized, 'utf8')
    try {
      writeAllSync(this.fd, buf, offset)
      this.fileSize = offset + buf.length
      if (sync) {
        fsyncSync(this.fd)
      }
      return offset
    } catch (err) {
      throw new SessionPersistenceError(
        `Failed writing journal record "${record.type}" (${this.journalFile}): ${err instanceof Error ? err.message : String(err)}`,
        err,
      )
    }
  }

  appendTurnStarted(input: { runId: string; text: string; attachments?: AttachmentDescriptor[]; ts?: number }): number {
    const seq = this.nextSeq++
    const offset = this.appendRecordSync(
      {
        type: 'turn.started',
        runId: input.runId,
        messageId: input.runId,
        text: input.text,
        ...(input.attachments ? { attachments: input.attachments } : {}),
        seq,
        ts: input.ts ?? Date.now(),
      },
      true,
    )
    this.registerCommittedEntry({
      offset,
      recordType: 'turn.started',
      messageId: input.runId,
      text: input.text,
    })
    return offset
  }

  appendMessageCompleted(input: { runId: string; messageId: string; text: string; ts?: number }): number {
    const seq = this.nextSeq++
    const offset = this.appendRecordSync(
      {
        type: 'message.completed',
        runId: input.runId,
        messageId: input.messageId,
        role: 'assistant',
        text: input.text,
        seq,
        ts: input.ts ?? Date.now(),
      },
      false,
    )
    this.registerCommittedEntry({
      offset,
      recordType: 'message.completed',
      messageId: input.messageId,
      text: input.text,
    })
    return offset
  }

  commitCompletedTurn(input: {
    runId: string
    messages: Message[]
    maxTurns?: number
    compacted?: boolean
  }): { contextOffset: number; finishedOffset: number } {
    assertValidContextForRecovery(input.messages)

    const prev = this.lastCompleted
    let useBase = prev === null || input.compacted === true
    let keepPrefixCount = 0

    if (!useBase && prev) {
      const limit = Math.min(prev.messages.length, input.messages.length)
      while (keepPrefixCount < limit) {
        const a = prev.messages[keepPrefixCount]
        const b = input.messages[keepPrefixCount]
        if (a !== b && !structuralEqual(a, b)) break
        keepPrefixCount++
      }
      if (
        prev.turnsSinceBase + 1 >= CONTEXT_BASE_INTERVAL_TURNS ||
        input.messages.length < prev.messages.length ||
        hasCompactBoundary(input.messages.slice(keepPrefixCount))
      ) {
        useBase = true
      }
    }

    const now = Date.now()
    let contextOffset: number
    let nextTurnsSinceBase: number

    if (useBase || !prev) {
      contextOffset = this.appendRecordSync(
        {
          type: 'context.base',
          runId: input.runId,
          seq: this.nextSeq++,
          ts: now,
          ...(input.maxTurns !== undefined ? { maxTurns: input.maxTurns } : {}),
          messages: input.messages.map((m) => this.encodeMessageForCheckpoint(m)),
        },
        true,
      )
      nextTurnsSinceBase = 0
    } else {
      contextOffset = this.appendRecordSync(
        {
          type: 'context.patch',
          runId: input.runId,
          seq: this.nextSeq++,
          ts: now,
          prevFinishedOffset: prev.finishedOffset,
          keepPrefixCount,
          appendMessages: input.messages.slice(keepPrefixCount).map((m) => this.encodeMessageForCheckpoint(m)),
          ...(input.maxTurns !== undefined ? { maxTurns: input.maxTurns } : {}),
        },
        true,
      )
      nextTurnsSinceBase = prev.turnsSinceBase + 1
    }

    const finishedOffset = this.appendRecordSync(
      {
        type: 'turn.finished',
        runId: input.runId,
        status: 'completed',
        contextOffset,
        seq: this.nextSeq++,
        ts: Date.now(),
      },
      true,
    )

    this.lastCompleted = {
      finishedOffset,
      turnsSinceBase: nextTurnsSinceBase,
      messages: [...input.messages],
      maxTurns: input.maxTurns,
    }
    return { contextOffset, finishedOffset }
  }

  commitNonCompletedTurn(input: {
    runId: string
    status: 'failed' | 'cancelled' | 'interrupted'
    errorCode?: string
    errorMessage?: string
  }): number {
    return this.appendRecordSync(
      {
        type: 'turn.finished',
        runId: input.runId,
        status: input.status,
        ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
        ...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}),
        seq: this.nextSeq++,
        ts: Date.now(),
      },
      true,
    )
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      closeSync(this.fd)
    } catch {
      // Ignore already-closed errors.
    }
  }
}

export async function openOrCreateSessionJournal(options: OpenJournalOptions): Promise<OpenedSessionJournal> {
  const realHomeDir = inspectHomeDirReadOnly(options.sdkHomeDir, false, 'session_recovery_failed')
  if (!realHomeDir) {
    throw new SessionRecoveryError('SDK home directory does not exist')
  }
  const accountKey = normalizeAccountKeyInput(options.accountKey)
  const sdkPaths = deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)
  const sessionId = validateSessionIdInput(options.sessionId)
  if (normalizePathKey(options.lockFile) !== normalizePathKey(getSessionLockPath(sdkPaths, sessionId))) {
    throw new SessionRecoveryError(`Session lockFile must stay inside SDK locks directory: ${options.lockFile}`)
  }
  if (normalizePathKey(options.artifactsDir) !== normalizePathKey(getSessionArtifactsPath(sdkPaths, sessionId))) {
    throw new SessionRecoveryError(`Session artifactsDir must stay inside SDK artifacts directory: ${options.artifactsDir}`)
  }
  ensureSdkDirectoryChain(sdkPaths.realHomeDir, sdkPaths.locksDirSegments, 'session_recovery_failed')

  const lock = await acquireSessionLock(options.lockFile)
  if (!lock) {
    throw new SessionBusyError(`Persisted session "${sessionId}" is currently locked by another active runtime`)
  }

  let writer: SessionJournalWriter | undefined
  try {
    const match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeJournalRecoveryError })

    if (!match) {
      if (options.persistenceMode === 'resume_only') {
        throw new SessionNotFoundError(`No persisted session "${sessionId}" found`)
      }
      if (computeProjectKey(options.workspaceRoot) !== options.projectKey) {
        throw new SessionRecoveryError(
          `Workspace hash mismatch for new session "${sessionId}": expected ${computeProjectKey(options.workspaceRoot)}, got ${options.projectKey}`,
        )
      }
      if (
        normalizePathKey(options.journalFile) !==
        normalizePathKey(getSessionJournalPath(sdkPaths, options.projectKey, sessionId))
      ) {
        throw new SessionRecoveryError(`Session journalFile must stay inside SDK projects directory: ${options.journalFile}`)
      }

      // Check leftover artifacts before allowing new journal creation for this sessionId.
      const artifactsCheck = inspectRelativeChainReadOnly(
        sdkPaths.realHomeDir,
        [...sdkPaths.artifactsRootSegments, sessionId],
        'dir',
        'session_recovery_failed',
      )
      if (artifactsCheck.exists) {
        throw new SessionRecoveryError(
          `Residual persisted artifacts already exist without a journal for session "${sessionId}" (${artifactsCheck.path})`,
        )
      }

      const projectDir = ensureSdkDirectoryChain(
        sdkPaths.realHomeDir,
        [...sdkPaths.sdkProjectsSegments, options.projectKey],
        'session_recovery_failed',
      )

      const logId = randomUUID()
      const header: SessionCreatedRecord = {
        type: 'session.created',
        format: JOURNAL_FORMAT,
        version: JOURNAL_VERSION,
        sessionId,
        threadId: options.threadId,
        logId,
        projectKey: options.projectKey,
        ...(accountKey ? { accountKey } : {}),
        workspaceRoot: options.workspaceRoot,
        seq: 1,
        ts: Date.now(),
      }
      const headerBuf = Buffer.from(serializeJournalRecord(header), 'utf8')
      const tmpPath = join(projectDir, `.${sessionId}.jsonl.tmp.${randomUUID()}`)
      const tmpFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | ((constants as Record<string, number>).O_NOFOLLOW ?? 0)
      let renamed = false
      const tmpFd = openSync(tmpPath, tmpFlags, 0o600)
      try {
        try {
          applyPosixCloexecIfSupported(tmpFd)
          writeAllSync(tmpFd, headerBuf, 0)
          fsyncSync(tmpFd)
        } finally {
          closeSync(tmpFd)
        }
        renameSyncSafely(tmpPath, options.journalFile)
        renamed = true
      } finally {
        if (!renamed) {
          try {
            rmSync(tmpPath, { force: true })
          } catch {
            // Best-effort cleanup of incomplete tmp header file.
          }
        }
      }
      fsyncDirectoryBestEffort(projectDir)

      const artifactsDir = ensureSdkDirectoryChain(
        sdkPaths.realHomeDir,
        [...sdkPaths.artifactsRootSegments, sessionId],
        'session_recovery_failed',
      )

      if (options.workspaceBinding) {
        verifyOrPersistWorkspaceBinding({ sdkPaths, sessionId, existingJournal: false, binding: options.workspaceBinding })
      }

      const { fd, size } = openJournalRw(options.journalFile)
      writer = new SessionJournalWriter({
        fd,
        fileSize: size,
        nextSeq: 2,
        logId,
        sessionId,
        threadId: options.threadId,
        journalFile: options.journalFile,
        lastCompleted: null,
        committedEntries: [],
      })
      return {
        writer,
        lock,
        logId,
        journalFile: options.journalFile,
        artifactsDir,
        restored: false,
        messages: [],
        restoredMessageCount: 0,
      }
    }

    // Existing journal found (possibly in a different workspace projectKey than the caller's cwd).
    const { fd, size } = openJournalRw(match.journalPath)
    let fdOwnedByWriter = false
    try {
      if (size === 0) {
        throw new SessionRecoveryError(`Session journal header is empty: ${match.journalPath}`)
      }
      const lastLf = findLastLfBeforeSync(fd, size)
      if (lastLf === -1) {
        throw new SessionRecoveryError(`Session journal has incomplete header without newline: ${match.journalPath}`)
      }
      let validSize = lastLf + 1

      // Verify line-0 header identity & accountKey BEFORE truncating tails or creating artifactsDir.
      readAndValidateJournalHeader({
        fd,
        validEnd: validSize,
        expectedSessionId: sessionId,
        expectedThreadId: options.threadId,
        expectedProjectKey: match.projectKey,
        expectedAccountKey: sdkPaths.accountKey,
        filePath: match.journalPath,
        makeError: makeJournalRecoveryError,
      })

      const persistWorkspaceBinding = options.workspaceBinding && prepareWorkspaceBinding({
        sdkPaths, sessionId, existingJournal: true, binding: options.workspaceBinding,
      })

      // Stream and index all complete lines in [0, validSize).
      let cursorOffset = 0
      let lineIndex = 0
      let header: SessionCreatedRecord | undefined
      let lastSeq = 0
      const committedEntries: CommittedTextEntry[] = []
      const committedByOffset = new Map<number, CommittedTextEntry>()
      const rawLineByOffset = new Map<number, string>()
      const turnStartedOrder: string[] = []
      const finishedRunIds = new Set<string>()
      const finishedByOffset = new Map<number, TurnFinishedRecord>()
      let lastCompletedFinishedOffset: number | undefined

      const scanLine = (lineStr: string, lineOffset: number) => {
        if (lineStr.length === 0) {
          throw new SessionRecoveryError(`Unexpected blank line at offset ${lineOffset} in ${match.journalPath}`)
        }
        if (lineIndex === 0) {
          if (Buffer.byteLength(lineStr, 'utf8') > HEADER_MAX_BYTES) {
            throw new SessionRecoveryError(`Oversized session header in ${match.journalPath}`)
          }
          header = parseAndValidateJournalHeaderLine({
            headerLine: lineStr,
            expectedSessionId: sessionId,
            expectedThreadId: options.threadId,
            expectedProjectKey: match.projectKey,
            expectedAccountKey: sdkPaths.accountKey,
            filePath: match.journalPath,
            makeError: makeJournalRecoveryError,
          })
          lastSeq = header.seq
          lineIndex++
          return
        }
        lineIndex++

        if (isContextLineFast(lineStr)) {
          // Defer deep validation of context.* payloads until we walk the active checkpoint chain,
          // but store exact line at offset and verify seq monotonically increases.
          let shallow: unknown
          try {
            shallow = JSON.parse(lineStr)
          } catch (err) {
            throw new SessionRecoveryError(`Malformed JSON in context record at offset ${lineOffset}`, err)
          }
          if (typeof shallow !== 'object' || shallow === null || typeof (shallow as { seq?: unknown }).seq !== 'number') {
            throw new SessionRecoveryError(`Invalid context record metadata at offset ${lineOffset}`)
          }
          const seq = (shallow as { seq: number }).seq
          if (!Number.isInteger(seq) || seq <= lastSeq) {
            throw new SessionRecoveryError(`Non-monotonic seq ${seq} (expected > ${lastSeq}) at offset ${lineOffset}`)
          }
          lastSeq = seq
          rawLineByOffset.set(lineOffset, lineStr)
          return
        }

        let raw: unknown
        try {
          raw = JSON.parse(lineStr)
        } catch (err) {
          throw new SessionRecoveryError(`Malformed JSON record at offset ${lineOffset} in ${match.journalPath}`, err)
        }
        const parsed = JournalRecordSchema.safeParse(raw)
        if (!parsed.success) {
          throw new SessionRecoveryError(
            `Invalid journal record at offset ${lineOffset}: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
          )
        }
        const rec = parsed.data
        if (rec.type === 'session.created') {
          throw new SessionRecoveryError(`Unexpected duplicate session.created record at offset ${lineOffset}`)
        }
        if (rec.seq <= lastSeq) {
          throw new SessionRecoveryError(`Non-monotonic seq ${rec.seq} (expected > ${lastSeq}) at offset ${lineOffset}`)
        }
        lastSeq = rec.seq

        if (rec.type === 'turn.started') {
          const entry: CommittedTextEntry = {
            offset: lineOffset,
            recordType: 'turn.started',
            messageId: rec.messageId,
            text: rec.text,
          }
          committedEntries.push(entry)
          committedByOffset.set(lineOffset, entry)
          turnStartedOrder.push(rec.runId)
        } else if (rec.type === 'message.completed') {
          const entry: CommittedTextEntry = {
            offset: lineOffset,
            recordType: 'message.completed',
            messageId: rec.messageId,
            text: rec.text,
          }
          committedEntries.push(entry)
          committedByOffset.set(lineOffset, entry)
        } else if (rec.type === 'turn.finished') {
          finishedRunIds.add(rec.runId)
          finishedByOffset.set(lineOffset, rec)
          if (rec.status === 'completed') {
            lastCompletedFinishedOffset = lineOffset
          }
        }
      }

      let pendingChunk = Buffer.alloc(0)
      while (cursorOffset < validSize) {
        const chunkEnd = Math.min(validSize, cursorOffset + READ_CHUNK_SIZE)
        const nextBytes = readExactRangeSync(fd, cursorOffset, chunkEnd)
        const combined = pendingChunk.length > 0 ? Buffer.concat([pendingChunk, nextBytes]) : nextBytes
        const combinedStartOffset = cursorOffset - pendingChunk.length
        let lineStartInBuf = 0
        for (let i = 0; i < combined.length; i++) {
          if (combined[i] === 0x0a) {
            const lineSlice = combined.subarray(lineStartInBuf, i).toString('utf8')
            scanLine(lineSlice, combinedStartOffset + lineStartInBuf)
            lineStartInBuf = i + 1
          }
        }
        pendingChunk = lineStartInBuf < combined.length ? Buffer.from(combined.subarray(lineStartInBuf)) : Buffer.alloc(0)
        cursorOffset = chunkEnd
      }
      if (pendingChunk.length > 0) {
        throw new SessionRecoveryError(`Trailing partial data after validSize in ${match.journalPath}`)
      }
      if (!header) {
        throw new SessionRecoveryError(`Missing session.created header in ${match.journalPath}`)
      }

      // Reconstruct model context from the latest completed turn's checkpoint chain.
      let restoredMessages: Message[] = []
      let restoredMaxTurns: number | undefined
      let lastCompleted: CompletedCheckpointMeta | null = null

      if (lastCompletedFinishedOffset !== undefined) {
        type ChainStep =
          | { kind: 'base'; offset: number; record: ReturnType<typeof ContextBaseRecordSchema.parse>; finishedOffset: number }
          | { kind: 'patch'; offset: number; record: ReturnType<typeof ContextPatchRecordSchema.parse>; finishedOffset: number }

        const chain: ChainStep[] = []
        const visited = new Set<number>()
        let currFinishedOffset: number | undefined = lastCompletedFinishedOffset

        while (currFinishedOffset !== undefined) {
          if (visited.has(currFinishedOffset)) {
            throw new SessionRecoveryError(`Cycle detected in context checkpoint chain at offset ${currFinishedOffset}`)
          }
          visited.add(currFinishedOffset)
          const fin = finishedByOffset.get(currFinishedOffset)
          if (!fin || fin.status !== 'completed' || fin.contextOffset === undefined) {
            throw new SessionRecoveryError(`Invalid completed turn.finished checkpoint pointer at offset ${currFinishedOffset}`)
          }
          const ctxOffset = fin.contextOffset
          if (ctxOffset <= 0 || ctxOffset >= currFinishedOffset) {
            throw new SessionRecoveryError(`Context offset ${ctxOffset} out of range for turn.finished at ${currFinishedOffset}`)
          }
          const rawCtx = rawLineByOffset.get(ctxOffset)
          if (rawCtx === undefined) {
            throw new SessionRecoveryError(`Missing context record at offset ${ctxOffset} referenced by ${currFinishedOffset}`)
          }
          let parsedCtxJson: unknown
          try {
            parsedCtxJson = JSON.parse(rawCtx)
          } catch (err) {
            throw new SessionRecoveryError(`Corrupt context JSON at offset ${ctxOffset}`, err)
          }
          const ctxType = (parsedCtxJson as { type?: unknown })?.type
          if (ctxType === 'context.base') {
            const baseParsed = ContextBaseRecordSchema.safeParse(parsedCtxJson)
            if (!baseParsed.success) {
              throw new SessionRecoveryError(`Invalid context.base schema at offset ${ctxOffset}`)
            }
            if (baseParsed.data.runId !== fin.runId) {
              throw new SessionRecoveryError(`context.base runId mismatch at offset ${ctxOffset}`)
            }
            chain.push({ kind: 'base', offset: ctxOffset, record: baseParsed.data, finishedOffset: currFinishedOffset })
            currFinishedOffset = undefined
          } else if (ctxType === 'context.patch') {
            const patchParsed = ContextPatchRecordSchema.safeParse(parsedCtxJson)
            if (!patchParsed.success) {
              throw new SessionRecoveryError(`Invalid context.patch schema at offset ${ctxOffset}`)
            }
            if (patchParsed.data.runId !== fin.runId) {
              throw new SessionRecoveryError(`context.patch runId mismatch at offset ${ctxOffset}`)
            }
            if (patchParsed.data.prevFinishedOffset >= ctxOffset) {
              throw new SessionRecoveryError(`context.patch prevFinishedOffset ${patchParsed.data.prevFinishedOffset} must precede ${ctxOffset}`)
            }
            chain.push({ kind: 'patch', offset: ctxOffset, record: patchParsed.data, finishedOffset: currFinishedOffset })
            currFinishedOffset = patchParsed.data.prevFinishedOffset
          } else {
            throw new SessionRecoveryError(`Unexpected record type at context offset ${ctxOffset}`)
          }
        }

        chain.reverse()
        if (chain.length === 0 || chain[0]!.kind !== 'base') {
          throw new SessionRecoveryError('Context checkpoint chain must start with context.base')
        }

        const baseStep = chain[0]!
        let working = decodeContextMessages(baseStep.record.messages, baseStep.offset, committedByOffset)
        restoredMaxTurns = baseStep.record.maxTurns

        for (let i = 1; i < chain.length; i++) {
          const step = chain[i]!
          if (step.kind !== 'patch') {
            throw new SessionRecoveryError('Unexpected nested context.base inside patch chain')
          }
          if (step.record.keepPrefixCount > working.length) {
            throw new SessionRecoveryError(
              `Invalid context.patch keepPrefixCount ${step.record.keepPrefixCount} > current context length ${working.length}`,
            )
          }
          const appendDecoded = decodeContextMessages(step.record.appendMessages, step.offset, committedByOffset)
          working = [...working.slice(0, step.record.keepPrefixCount), ...appendDecoded]
          restoredMaxTurns = step.record.maxTurns
        }

        assertValidContextForRecovery(working)
        restoredMessages = working
        lastCompleted = {
          finishedOffset: lastCompletedFinishedOffset,
          turnsSinceBase: chain.length - 1,
          messages: [...restoredMessages],
          maxTurns: restoredMaxTurns,
        }
      }

      // Repair the validated journal and commit the binding while still holding its lock.
      const artifactsDir = ensureSdkDirectoryChain(
        sdkPaths.realHomeDir,
        [...sdkPaths.artifactsRootSegments, sessionId],
        'session_recovery_failed',
      )
      const hasPartialTail = validSize < size
      if (hasPartialTail) ftruncateSync(fd, validSize)

      let backfilledAny = false
      for (const openRunId of turnStartedOrder) {
        if (finishedRunIds.has(openRunId)) continue
        const rec: TurnFinishedRecord = {
          type: 'turn.finished',
          runId: openRunId,
          status: 'interrupted',
          errorCode: 'runtime_crashed',
          errorMessage: 'Runtime terminated before turn completion',
          seq: ++lastSeq,
          ts: Date.now(),
        }
        const buf = Buffer.from(serializeJournalRecord(rec), 'utf8')
        writeAllSync(fd, buf, validSize)
        validSize += buf.length
        finishedRunIds.add(openRunId)
        backfilledAny = true
      }
      if (hasPartialTail || backfilledAny) fsyncSync(fd)
      persistWorkspaceBinding?.()

      writer = new SessionJournalWriter({
        fd,
        fileSize: validSize,
        nextSeq: lastSeq + 1,
        logId: header.logId,
        sessionId,
        threadId: options.threadId,
        journalFile: match.journalPath,
        lastCompleted,
        committedEntries,
      })
      fdOwnedByWriter = true

      return {
        writer,
        lock,
        logId: header.logId,
        journalFile: match.journalPath,
        artifactsDir,
        restored: true,
        messages: restoredMessages,
        restoredMessageCount: restoredMessages.length,
        maxTurns: restoredMaxTurns,
      }
    } finally {
      if (!fdOwnedByWriter) {
        try {
          closeSync(fd)
        } catch {
          // Ignore cleanup close error.
        }
      }
    }
  } catch (err) {
    writer?.close()
    lock.release()
    throw err
  }
}

export async function deletePersistedSessionUnderLock(options: {
  sdkHomeDir?: string
  accountKey?: string
  sessionId: string
  workspaceBinding?: WorkspaceHistoryBinding
  expectedLogId?: string | null
}): Promise<{ deleted: boolean }> {
  let sessionId: string
  try {
    sessionId = validateSessionIdInput(options.sessionId)
  } catch (err) {
    throw err
  }
  const accountKey = normalizeAccountKeyInput(options.accountKey)

  const realHomeDir = inspectHomeDirReadOnly(options.sdkHomeDir, true, 'session_recovery_failed')
  if (!realHomeDir) return { deleted: false }
  const sdkPaths = deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)

  const lockFile = getSessionLockPath(sdkPaths, sessionId)
  const projectsCheck = inspectRelativeChainReadOnly(
    sdkPaths.realHomeDir,
    sdkPaths.sdkProjectsSegments,
    'dir',
    'session_recovery_failed',
  )
  const artifactsCheck = inspectRelativeChainReadOnly(
    sdkPaths.realHomeDir,
    [...sdkPaths.artifactsRootSegments, sessionId],
    'dir',
    'session_recovery_failed',
  )

  if (!projectsCheck.exists && !artifactsCheck.exists) {
    return { deleted: false }
  }

  const preMatch = projectsCheck.exists
    ? locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeJournalRecoveryError })
    : null
  const preTmp = projectsCheck.exists
    ? scanSessionTmpFiles({
        sdkProjectsDir: sdkPaths.sdkProjectsDir,
        sessionId,
        skipUsersDir: !sdkPaths.accountKey,
        deleteMatches: false,
      })
    : false
  if (!preMatch && !preTmp && !artifactsCheck.exists) {
    return { deleted: false }
  }

  ensureSdkDirectoryChain(sdkPaths.realHomeDir, sdkPaths.locksDirSegments, 'session_recovery_failed')
  const lock = await acquireSessionLock(lockFile)
  if (!lock) {
    throw new SessionBusyError(`Persisted session "${sessionId}" is currently active and cannot be deleted`)
  }

  try {
    const match = locateUniqueJournalCandidate({ sdkPaths, sessionId, makeError: makeJournalRecoveryError })
    if (options.workspaceBinding && !isWorkspaceBindingInScope(sdkPaths, sessionId, options.workspaceBinding)) {
      return { deleted: false }
    }
    if (options.expectedLogId !== undefined && match) {
      const { fd, size } = openSafeJournalFile({ filePath: match.journalPath, access: 'ro', makeError: makeJournalRecoveryError })
      try {
        const { header } = readAndValidateJournalHeader({
          fd, validEnd: size, expectedSessionId: sessionId, expectedProjectKey: match.projectKey,
          expectedAccountKey: sdkPaths.accountKey, filePath: match.journalPath, makeError: makeJournalRecoveryError,
        })
        if (options.expectedLogId !== header.logId) {
          throw new SessionRecoveryError(`Persisted session journal changed before deletion: ${sessionId}`)
        }
      } finally {
        closeSync(fd)
      }
    }
    const existedJournal = match !== null
    const artifactsReCheck = inspectRelativeChainReadOnly(
      sdkPaths.realHomeDir,
      [...sdkPaths.artifactsRootSegments, sessionId],
      'dir',
      'session_recovery_failed',
    )

    // Remove the main journal first so the session immediately becomes invisible.
    if (match) {
      rmSync(match.journalPath, { force: true })
      const tmpPrefixA = `.${sessionId}.jsonl.tmp.`
      const tmpPrefixB = `${sessionId}.jsonl.tmp.`
      for (const name of readdirSync(match.projectDir)) {
        if (name.startsWith(tmpPrefixA) || name.startsWith(tmpPrefixB)) {
          rmSync(join(match.projectDir, name), { recursive: true, force: true })
        }
      }
      fsyncDirectoryBestEffort(match.projectDir)
    }

    // Also clean any dangling tmp files across project dirs if main journal was already unlinked.
    const cleanedTmp = !match && projectsCheck.exists
      ? scanSessionTmpFiles({
          sdkProjectsDir: sdkPaths.sdkProjectsDir,
          sessionId,
          skipUsersDir: !sdkPaths.accountKey,
          deleteMatches: true,
        })
      : false

    if (artifactsReCheck.exists) {
      try {
        rmSync(artifactsReCheck.path, { recursive: true, force: false })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new SessionRecoveryError(
            `Failed to remove session artifacts for "${sessionId}": ${err instanceof Error ? err.message : String(err)}`,
            err,
          )
        }
      }
    }

    return { deleted: existedJournal || cleanedTmp || artifactsReCheck.exists }
  } finally {
    lock.release()
  }
}

export function resolveRuntimeStoragePathsFromEnv(): SdkStoragePaths {
  const realHomeDir = inspectHomeDirReadOnly(process.env.LOOM_AGENT_SDK_HOME, false, 'session_recovery_failed')
  if (!realHomeDir) {
    throw new AgentSdkError('session_recovery_failed', 'Unable to resolve SDK home directory')
  }
  let accountKey: string | undefined
  try {
    accountKey = normalizeAccountKeyInput(process.env.LOOM_AGENT_SDK_ACCOUNT_KEY)
  } catch (err) {
    throw new AgentSdkError(
      'session_recovery_failed',
      err instanceof Error ? err.message : 'Invalid LOOM_AGENT_SDK_ACCOUNT_KEY',
      err,
    )
  }
  return deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)
}

export function deriveExpectedJournalFile(
  realHomeDir: string,
  workspaceRoot: string,
  sessionId: string,
  accountKey?: string,
): { paths: SdkStoragePaths; projectKey: string; journalFile: string; lockFile: string; artifactsDir: string } {
  const paths = deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)
  const projectKey = computeProjectKey(workspaceRoot)
  return {
    paths,
    projectKey,
    journalFile: getSessionJournalPath(paths, projectKey, sessionId),
    lockFile: getSessionLockPath(paths, sessionId),
    artifactsDir: getSessionArtifactsPath(paths, sessionId),
  }
}
