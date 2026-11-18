import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  computeProjectKey,
  inspectRelativeChainReadOnly,
  PROJECT_KEY_PATTERN,
  SDK_USERS_DIR_NAME,
  type SdkStoragePaths,
} from './internalDeps.js'
import {
  JOURNAL_FORMAT,
  JOURNAL_VERSION,
  SessionCreatedRecordSchema,
  type SessionCreatedRecord,
} from './journalSchema.js'
import type { AgentErrorCode } from './types.js'
import { getWindowsLocalPathIssue } from './windowsLocalPath.js'

export const JOURNAL_READ_CHUNK_BYTES = 65_536
export const JOURNAL_HEADER_MAX_BYTES = 131_072

export interface SafeJournalFileHandle {
  fd: number
  size: number
  mtimeMs: number
}

export interface JournalLocation {
  projectKey: string
  projectDir: string
  journalPath: string
}

export type JournalFileErrorFactory<E extends Error = Error> = (message: string, cause?: unknown) => E

export function readExactRangeSync(fd: number, startOffset: number, endOffset: number): Buffer {
  const total = endOffset - startOffset
  if (total <= 0) return Buffer.alloc(0)
  const out = Buffer.allocUnsafe(total)
  let pos = 0
  while (pos < total) {
    const n = readSync(fd, out, pos, total - pos, startOffset + pos)
    if (n === 0) break
    pos += n
  }
  return pos === total ? out : out.subarray(0, pos)
}

export function findLastLfBeforeSync(
  fd: number,
  size: number,
  chunkSize = JOURNAL_READ_CHUNK_BYTES,
): number {
  if (size <= 0) return -1
  const buf = Buffer.allocUnsafe(Math.min(chunkSize, size))
  let end = size
  while (end > 0) {
    const start = Math.max(0, end - buf.length)
    const len = end - start
    const n = readSync(fd, buf, 0, len, start)
    if (n <= 0) break
    for (let i = n - 1; i >= 0; i--) {
      if (buf[i] === 0x0a) {
        return start + i
      }
    }
    end = start
  }
  return -1
}

export function openSafeJournalFile<E extends Error>(options: {
  filePath: string
  access: 'ro' | 'rw'
  makeError: JournalFileErrorFactory<E>
  onFdOpened?: (fd: number) => void
}): SafeJournalFileHandle {
  const { filePath, access, makeError, onFdOpened } = options
  const issue = getWindowsLocalPathIssue(filePath, filePath)
  if (issue) {
    throw makeError(`Unsafe session journal path (${filePath}): ${issue}`)
  }

  let pathStat
  try {
    pathStat = lstatSync(filePath)
  } catch (err) {
    throw makeError(`Cannot inspect session journal (${filePath}): ${err instanceof Error ? err.message : String(err)}`, err)
  }
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    throw makeError(`Session journal must be a regular non-symlink file: ${filePath}`)
  }

  const nodeConstants = constants as Record<string, number>
  const accessFlag = access === 'rw' ? constants.O_RDWR : constants.O_RDONLY
  const flags = accessFlag | (nodeConstants.O_NOFOLLOW ?? 0) | (nodeConstants.O_CLOEXEC ?? 0)

  let fd: number
  try {
    fd = openSync(filePath, flags, 0o600)
  } catch (err) {
    throw makeError(`Cannot open session journal (${filePath}): ${err instanceof Error ? err.message : String(err)}`, err)
  }

  try {
    onFdOpened?.(fd)
    const fdStat = fstatSync(fd)
    if (!fdStat.isFile() || fdStat.dev !== pathStat.dev || fdStat.ino !== pathStat.ino) {
      throw makeError(`Session journal handle identity mismatch: ${filePath}`)
    }
    return { fd, size: fdStat.size, mtimeMs: fdStat.mtimeMs }
  } catch (err) {
    try {
      closeSync(fd)
    } catch {
      // Ignore cleanup close error.
    }
    if (err instanceof Error) throw err
    throw makeError(`Cannot stat session journal (${filePath}): ${String(err)}`, err)
  }
}

export function parseAndValidateJournalHeaderLine<E extends Error>(options: {
  headerLine: string
  expectedSessionId: string
  expectedThreadId?: string
  expectedProjectKey: string
  expectedAccountKey?: string
  filePath: string
  makeError: JournalFileErrorFactory<E>
}): SessionCreatedRecord {
  const {
    headerLine,
    expectedSessionId,
    expectedThreadId = expectedSessionId,
    expectedProjectKey,
    expectedAccountKey,
    filePath,
    makeError,
  } = options

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(headerLine)
  } catch (err) {
    throw makeError(`Corrupt session.created JSON header in ${filePath}`, err)
  }

  const parsed = SessionCreatedRecordSchema.safeParse(parsedJson)
  if (!parsed.success) {
    throw makeError(
      `Invalid session.created header in ${filePath}: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
    )
  }

  const header = parsed.data
  if (header.format !== JOURNAL_FORMAT || header.version !== JOURNAL_VERSION) {
    throw makeError(`Unsupported journal format/version in ${filePath}`)
  }
  if (header.sessionId !== expectedSessionId) {
    throw makeError(`Journal sessionId "${header.sessionId}" does not match filename "${expectedSessionId}"`)
  }
  if (header.threadId !== expectedThreadId) {
    throw makeError(`Journal threadId "${header.threadId}" does not match expected thread "${expectedThreadId}"`)
  }
  if (header.projectKey !== expectedProjectKey) {
    throw makeError(`Journal projectKey "${header.projectKey}" does not match directory "${expectedProjectKey}"`)
  }
  if (header.accountKey !== expectedAccountKey) {
    throw makeError(
      `Journal accountKey "${header.accountKey ?? 'none'}" does not match expected account "${expectedAccountKey ?? 'none'}"`,
    )
  }
  if (computeProjectKey(header.workspaceRoot) !== header.projectKey) {
    throw makeError(`Journal workspaceRoot "${header.workspaceRoot}" hash does not match projectKey "${header.projectKey}"`)
  }
  return header
}

export function readAndValidateJournalHeader<E extends Error>(options: {
  fd: number
  validEnd: number
  expectedSessionId: string
  expectedThreadId?: string
  expectedProjectKey: string
  expectedAccountKey?: string
  filePath: string
  makeError: JournalFileErrorFactory<E>
}): { header: SessionCreatedRecord; headerEndOffset: number } {
  const {
    fd,
    validEnd,
    expectedSessionId,
    expectedThreadId = expectedSessionId,
    expectedProjectKey,
    expectedAccountKey,
    filePath,
    makeError,
  } = options

  const maxBytes = Math.min(validEnd, JOURNAL_HEADER_MAX_BYTES)
  if (maxBytes <= 0) {
    throw makeError(`Empty session journal header: ${filePath}`)
  }
  const headBuf = readExactRangeSync(fd, 0, maxBytes)
  const nlIdx = headBuf.indexOf(0x0a)
  if (nlIdx === -1) {
    throw makeError(`Incomplete or oversized header without newline: ${filePath}`)
  }

  const headerLine = headBuf.subarray(0, nlIdx).toString('utf8')
  const header = parseAndValidateJournalHeaderLine({
    headerLine,
    expectedSessionId,
    expectedThreadId,
    expectedProjectKey,
    expectedAccountKey,
    filePath,
    makeError,
  })
  return { header, headerEndOffset: nlIdx + 1 }
}

export function enumerateSdkProjectDirs<E extends Error>(options: {
  sdkPaths: SdkStoragePaths
  errorCode?: AgentErrorCode
  makeError: JournalFileErrorFactory<E>
  onTopLevelJournal?: (entryName: string, entryPath: string) => void
}): { projectsDir: string; projectDirs: Array<{ dirName: string; projectDir: string }> } | null {
  const { sdkPaths, errorCode = 'session_recovery_failed', makeError, onTopLevelJournal } = options
  const projectsCheck = inspectRelativeChainReadOnly(
    sdkPaths.realHomeDir,
    sdkPaths.sdkProjectsSegments,
    'dir',
    errorCode,
  )
  if (!projectsCheck.exists) return null

  const rootIssue = getWindowsLocalPathIssue(projectsCheck.path, projectsCheck.path)
  if (rootIssue) {
    throw makeError(`Unsafe SDK projects directory: ${rootIssue}`)
  }

  let entries: string[]
  try {
    entries = readdirSync(projectsCheck.path)
  } catch (err) {
    throw makeError(`Cannot read SDK projects directory (${projectsCheck.path})`, err)
  }

  const projectDirs: Array<{ dirName: string; projectDir: string }> = []
  for (const dirName of entries) {
    const entryPath = join(projectsCheck.path, dirName)
    const entryIssue = getWindowsLocalPathIssue(dirName, entryPath)
    if (entryIssue) {
      throw makeError(`Unsafe SDK project entry "${dirName}": ${entryIssue}`)
    }

    let entryStat
    try {
      entryStat = lstatSync(entryPath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw makeError(`Cannot inspect SDK project directory (${entryPath})`, err)
    }
    if (entryStat.isSymbolicLink()) {
      throw makeError(`SDK project entry must not be a symlink: ${entryPath}`)
    }
    if (!sdkPaths.accountKey && dirName === SDK_USERS_DIR_NAME) {
      if (!entryStat.isDirectory()) {
        throw makeError(`SDK storage path is not a directory: ${entryPath}`)
      }
      continue
    }
    if (dirName.endsWith('.jsonl')) {
      onTopLevelJournal?.(dirName, entryPath)
      continue
    }
    if (!entryStat.isDirectory()) continue
    projectDirs.push({ dirName, projectDir: entryPath })
  }

  return { projectsDir: projectsCheck.path, projectDirs }
}

export function locateUniqueJournalCandidate<E extends Error>(options: {
  sdkPaths: SdkStoragePaths
  sessionId: string
  makeError: JournalFileErrorFactory<E>
}): JournalLocation | null {
  const { sdkPaths, sessionId, makeError } = options
  const targetName = `${sessionId}.jsonl`
  const listed = enumerateSdkProjectDirs({
    sdkPaths,
    errorCode: 'session_recovery_failed',
    makeError,
    onTopLevelJournal(entryName) {
      if (entryName === targetName) {
        throw makeError(`Unexpected journal directly in ${sdkPaths.sdkProjectsDir}`)
      }
    },
  })
  if (!listed) return null

  const matches: JournalLocation[] = []
  for (const { dirName, projectDir } of listed.projectDirs) {
    const journalPath = join(projectDir, targetName)
    let fileStat
    try {
      fileStat = lstatSync(journalPath)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw makeError(`Cannot inspect session journal (${journalPath})`, err)
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw makeError(`Session journal must be a regular non-symlink file: ${journalPath}`)
    }
    if (!PROJECT_KEY_PATTERN.test(dirName)) {
      throw makeError(`Session journal resides in non-conforming project directory "${dirName}"`)
    }
    matches.push({ projectKey: dirName, projectDir, journalPath })
  }

  if (matches.length > 1) {
    throw makeError(`Duplicate persisted journals exist for sessionId "${sessionId}"`)
  }
  return matches[0] ?? null
}
