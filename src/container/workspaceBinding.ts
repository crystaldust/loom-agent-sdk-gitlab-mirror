import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { AgentSdkError, errorMessage } from '../errors.js'
import { inspectRelativeChainReadOnly, type SdkStoragePaths } from '../internalDeps.js'
import type { WorkspaceBindingInput, WorkspaceHistoryBinding } from '../protocol/workspaceScope.js'

export const WORKSPACE_BINDING_FILENAME = 'workspace-binding.json'
export const WORKSPACE_BINDING_FORMAT = 'loom-container-workspace-binding' as const
export const WORKSPACE_BINDING_VERSION = 1 as const
const MAX_BINDING_FILE_BYTES = 16 * 1024

export const WorkspaceBindingRecordSchema = z.object({
  format: z.literal(WORKSPACE_BINDING_FORMAT),
  version: z.literal(WORKSPACE_BINDING_VERSION),
  sessionId: z.string().min(1),
  containerWorkspaceRoot: z.string().startsWith('/'),
  hostWorkspaceSourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  workspaceId: z.string().min(1).optional(),
  updatedAt: z.number().finite().nonnegative(),
}).strict()

export type WorkspaceBindingRecord = z.infer<typeof WorkspaceBindingRecordSchema>

function readSafeBindingFile(filePath: string): WorkspaceBindingRecord {
  let pathStat
  try {
    pathStat = lstatSync(filePath)
  } catch (err) {
    throw new AgentSdkError(
      'session_recovery_failed',
      `Missing or unreadable container workspace binding metadata (${filePath})`,
      err,
    )
  }
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    throw new AgentSdkError('session_recovery_failed', `Workspace binding metadata must be a regular non-symlink file: ${filePath}`)
  }

  const nodeConstants = constants as Record<string, number>
  const flags = constants.O_RDONLY | (nodeConstants.O_NOFOLLOW ?? 0) | (nodeConstants.O_NONBLOCK ?? 0)
  let fd: number | undefined
  try {
    fd = openSync(filePath, flags)
    const fdStat = fstatSync(fd)
    if (!fdStat.isFile() || fdStat.dev !== pathStat.dev || fdStat.ino !== pathStat.ino) {
      throw new AgentSdkError('session_recovery_failed', `Workspace binding file identity changed during read: ${filePath}`)
    }
    if (fdStat.size <= 0 || fdStat.size > MAX_BINDING_FILE_BYTES) {
      throw new AgentSdkError('session_recovery_failed', `Workspace binding metadata has invalid size (${fdStat.size} bytes): ${filePath}`)
    }
    const buf = Buffer.allocUnsafe(fdStat.size)
    const bytesRead = readSync(fd, buf, 0, fdStat.size, 0)
    const parsedJson = JSON.parse(buf.subarray(0, bytesRead).toString('utf8')) as unknown
    const parsed = WorkspaceBindingRecordSchema.safeParse(parsedJson)
    if (!parsed.success) {
      throw new AgentSdkError('session_recovery_failed', `Invalid workspace binding metadata in ${filePath}: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`)
    }
    return parsed.data
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    throw new AgentSdkError('session_recovery_failed', `Failed to parse workspace binding metadata (${filePath}): ${errorMessage(err)}`, err)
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

function writeAtomicBindingFile(dirPath: string, filePath: string, record: WorkspaceBindingRecord): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  const tmpPath = join(dirPath, `.${WORKSPACE_BINDING_FILENAME}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`)
  const nodeConstants = constants as Record<string, number>
  const flags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (nodeConstants.O_NOFOLLOW ?? 0)
  const payload = Buffer.from(JSON.stringify(record, null, 2) + '\n', 'utf8')

  let fd: number | undefined
  try {
    fd = openSync(tmpPath, flags, 0o600)
    writeSync(fd, payload, 0, payload.length, 0)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmpPath, filePath)
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
    try { rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
    throw new AgentSdkError(
      'session_recovery_failed',
      `Failed to persist container workspace binding for session "${record.sessionId}": ${errorMessage(err)}`,
      err,
    )
  }
}

function resolveBindingFile(sdkPaths: SdkStoragePaths, sessionId: string): string {
  const artifactsDirCheck = inspectRelativeChainReadOnly(
    sdkPaths.realHomeDir,
    [...sdkPaths.artifactsRootSegments, sessionId],
    'dir',
    'session_recovery_failed',
  )
  return join(artifactsDirCheck.path, WORKSPACE_BINDING_FILENAME)
}

function bindingMatches(stored: WorkspaceBindingRecord, sessionId: string, binding: WorkspaceHistoryBinding): boolean {
  return stored.sessionId === sessionId &&
    stored.hostWorkspaceSourceHash === binding.hostWorkspaceSourceHash &&
    stored.containerWorkspaceRoot === binding.containerWorkspaceRoot &&
    stored.workspaceId === binding.workspaceId
}

export function isWorkspaceBindingInScope(
  sdkPaths: SdkStoragePaths,
  sessionId: string,
  binding: WorkspaceHistoryBinding,
): boolean {
  try {
    return bindingMatches(readSafeBindingFile(resolveBindingFile(sdkPaths, sessionId)), sessionId, binding)
  } catch (err) {
    if (err instanceof AgentSdkError && err.code === 'session_recovery_failed') return false
    throw err
  }
}

interface WorkspaceBindingOptions {
  sdkPaths: SdkStoragePaths
  sessionId: string
  existingJournal: boolean
  binding: WorkspaceBindingInput
}

export function verifyOrPersistWorkspaceBinding(options: WorkspaceBindingOptions): void {
  prepareWorkspaceBinding(options)?.()
}

export function prepareWorkspaceBinding(options: WorkspaceBindingOptions): (() => void) | undefined {
  const { sdkPaths, sessionId, existingJournal, binding } = options
  const bindingFilePath = resolveBindingFile(sdkPaths, sessionId)

  if (existingJournal) {
    const stored = readSafeBindingFile(bindingFilePath)
    if (stored.sessionId !== sessionId) {
      throw new AgentSdkError(
        'session_recovery_failed',
        `Workspace binding sessionId mismatch for session "${sessionId}"`,
      )
    }

    if (bindingMatches(stored, sessionId, binding)) return undefined

    if (binding.allowWorkspaceRebind !== true) {
      const reasons: string[] = []
      if (stored.hostWorkspaceSourceHash !== binding.hostWorkspaceSourceHash) reasons.push('host workspace directory changed')
      if (stored.containerWorkspaceRoot !== binding.containerWorkspaceRoot) reasons.push(`container workspaceRoot changed (${stored.containerWorkspaceRoot} -> ${binding.containerWorkspaceRoot})`)
      if (stored.workspaceId !== binding.workspaceId) reasons.push(`workspaceId changed (${stored.workspaceId ?? 'none'} -> ${binding.workspaceId ?? 'none'})`)
      throw new AgentSdkError(
        'session_recovery_failed',
        `Persisted session "${sessionId}" belongs to a different workspace (${reasons.join('; ')}). Pass allowWorkspaceRebind: true to explicitly migrate this session.`,
      )
    }
  }

  return () => writeAtomicBindingFile(dirname(bindingFilePath), bindingFilePath, {
    format: WORKSPACE_BINDING_FORMAT,
    version: WORKSPACE_BINDING_VERSION,
    sessionId,
    containerWorkspaceRoot: binding.containerWorkspaceRoot,
    hostWorkspaceSourceHash: binding.hostWorkspaceSourceHash,
    ...(binding.workspaceId ? { workspaceId: binding.workspaceId } : {}),
    updatedAt: Date.now(),
  })
}
