import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { AgentSdkError } from './errors.js'
import type { WorkspaceBindingInput, WorkspaceHistoryBinding } from './protocol/workspaceScope.js'
import type { ArtifactVerifyCandidateFile } from './protocol/v1.js'
import type { AttachmentReadReply, AttachmentReadRequest } from './attachmentProtocol.js'
import type { AgentErrorCode } from './types.js'
import { getWindowsLocalPathIssue } from './windowsLocalPath.js'

export interface InternalSdkDeps {
  readAttachment?: (request: AttachmentReadRequest, signal: AbortSignal) => Promise<AttachmentReadReply>
  homeDir?: string
  loomRootDir?: string
  runtimePath?: string
  ripgrepPath?: string
  workingDirectory?: string
  baseEnv?: NodeJS.ProcessEnv
  streamBashOutput?: boolean
  workspaceBinding?: WorkspaceBindingInput
  historyWorkspaceBinding?: WorkspaceHistoryBinding
  expectedLogId?: string | null
  verifySubmittedFiles?: (
    files: ArtifactVerifyCandidateFile[],
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  cancelSettleTimeoutMs?: number
  startupSlowThresholdMs?: number
  turnAdmissionTimeoutMs?: number
  terminalAckTimeoutMs?: number
  turnInterruptTimeoutMs?: number
  permissionRespondTimeoutMs?: number
  sessionDeleteTimeoutMs?: number
}

export interface SdkStoragePaths {
  realHomeDir: string
  loomDir: string
  projectsRootDir: string
  baseSdkProjectsDir: string
  sdkProjectsDir: string
  baseSdkStateDir: string
  sdkStateDir: string
  accountKey?: string
  sdkProjectsSegments: readonly string[]
  runtimeConfigSegments: readonly string[]
  locksDirSegments: readonly string[]
  artifactsRootSegments: readonly string[]
  tmpDirSegments: readonly string[]
  runtimeConfigDir: string
  locksDir: string
  artifactsRootDir: string
  tmpDir: string
}

export const SESSION_ID_PATTERN = /^[a-z0-9_-]{1,64}$/
export const PROJECT_KEY_PATTERN = /^[0-9a-f]{64}$/
export const ACCOUNT_KEY_PATTERN = /^[0-9a-f]{64}$/
export const SDK_USERS_DIR_NAME = 'users'
export const MAX_USER_ID_UTF8_BYTES = 1024
export const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f-\u009f\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069]/
export const LONE_SURROGATE_PATTERN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/
export const WINDOWS_RESERVED_NAMES = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])$/i

export function realpathCanonical(targetPath: string): string {
  return process.platform === 'win32'
    ? realpathSync(targetPath)
    : realpathSync.native(targetPath)
}

export function normalizePathKey(targetPath: string): string {
  const abs = resolve(targetPath)
  let realPath: string
  try {
    realPath = realpathCanonical(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      const parent = dirname(abs)
      realPath = parent === abs ? abs : join(normalizePathKey(parent), basename(abs))
      return process.platform === 'win32' ? realPath.toLowerCase() : realPath
    }
    throw err
  }
  return process.platform === 'win32' ? realPath.toLowerCase() : realPath
}

export function validateSessionIdInput(raw: unknown): string {
  if (typeof raw !== 'string' || !SESSION_ID_PATTERN.test(raw) || WINDOWS_RESERVED_NAMES.test(raw)) {
    throw new AgentSdkError(
      'invalid_config',
      'sessionId must be 1-64 lowercase ASCII letters, digits, "_" or "-", and must not use reserved system names',
    )
  }
  return raw
}

export function computeProjectKey(realWorkspaceRoot: string): string {
  return createHash('sha256').update(realWorkspaceRoot, 'utf8').digest('hex')
}

export function validateUserIdInput(raw: unknown): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (
    typeof raw !== 'string' ||
    LONE_SURROGATE_PATTERN.test(raw) ||
    !raw.trim() ||
    CONTROL_CHAR_PATTERN.test(raw) ||
    Buffer.byteLength(raw, 'utf8') > MAX_USER_ID_UTF8_BYTES
  ) {
    throw new AgentSdkError(
      'invalid_config',
      'userId must be a valid Unicode non-empty string up to 1024 UTF-8 bytes without control characters',
    )
  }
  return raw
}

export function computeAccountKey(userId: string): string {
  return createHash('sha256').update(userId, 'utf8').digest('hex')
}

export function resolveAccountKeyFromUserId(userId?: unknown): string | undefined {
  const valid = validateUserIdInput(userId)
  return valid === undefined ? undefined : computeAccountKey(valid)
}

export function normalizeAccountKeyInput(raw: unknown): string | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (typeof raw !== 'string' || !ACCOUNT_KEY_PATTERN.test(raw)) {
    throw new AgentSdkError('invalid_config', 'accountKey must be a 64-character lowercase hex digest')
  }
  return raw
}

export function resolveConfiguredHomeInput(
  homeDirOverride?: string,
  errorCode: AgentErrorCode = 'invalid_config',
): string {
  if (homeDirOverride !== undefined) {
    if (typeof homeDirOverride !== 'string' || !homeDirOverride.trim()) {
      throw new AgentSdkError(errorCode, 'homeDir must be a non-empty path')
    }
    return homeDirOverride
  }
  const osHome = homedir()
  if (typeof osHome !== 'string' || !osHome.trim()) {
    throw new AgentSdkError(errorCode, 'Unable to determine OS user home directory')
  }
  return osHome
}

export function inspectHomeDirReadOnly(
  homeDirOverride?: string,
  missingAsNull = true,
  errorCode: AgentErrorCode = 'invalid_config',
): string | null {
  const rawHome = resolveConfiguredHomeInput(homeDirOverride, errorCode)
  const abs = resolve(rawHome)
  const pathIssue = getWindowsLocalPathIssue(rawHome, abs)
  if (pathIssue) {
    throw new AgentSdkError(errorCode, `homeDir: ${pathIssue}`)
  }
  try {
    const lst = lstatSync(abs)
    if (lst.isSymbolicLink()) {
      throw new AgentSdkError(errorCode, `homeDir must not be a symbolic link: ${abs}`)
    }
    if (!lst.isDirectory()) {
      throw new AgentSdkError(errorCode, `homeDir is not a directory: ${abs}`)
    }
    return realpathCanonical(abs)
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    if (missingAsNull && (err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new AgentSdkError(errorCode, `homeDir is unavailable: ${abs}`, err)
  }
}

export function deriveSdkStoragePathsFromAccountKey(
  realHomeDir: string,
  accountKey?: string,
): SdkStoragePaths {
  const normalizedAccountKey = normalizeAccountKeyInput(accountKey)
  const loomDir = join(realHomeDir, '.loom')
  const projectsRootDir = join(loomDir, 'projects')
  const baseSdkProjectsDir = join(projectsRootDir, 'agent-sdk')
  const baseSdkStateDir = join(loomDir, 'agent-sdk')
  const runtimeConfigSegments = ['.loom', 'agent-sdk', 'runtime'] as const
  const sdkProjectsSegments = normalizedAccountKey
    ? ['.loom', 'projects', 'agent-sdk', SDK_USERS_DIR_NAME, normalizedAccountKey]
    : ['.loom', 'projects', 'agent-sdk']
  const stateScopeSegments = normalizedAccountKey
    ? ['.loom', 'agent-sdk', SDK_USERS_DIR_NAME, normalizedAccountKey]
    : ['.loom', 'agent-sdk']
  const sdkProjectsDir = normalizedAccountKey
    ? join(baseSdkProjectsDir, SDK_USERS_DIR_NAME, normalizedAccountKey)
    : baseSdkProjectsDir
  const sdkStateDir = normalizedAccountKey
    ? join(baseSdkStateDir, SDK_USERS_DIR_NAME, normalizedAccountKey)
    : baseSdkStateDir

  return {
    realHomeDir,
    loomDir,
    projectsRootDir,
    baseSdkProjectsDir,
    sdkProjectsDir,
    baseSdkStateDir,
    sdkStateDir,
    ...(normalizedAccountKey ? { accountKey: normalizedAccountKey } : {}),
    sdkProjectsSegments,
    runtimeConfigSegments,
    locksDirSegments: [...stateScopeSegments, 'locks'],
    artifactsRootSegments: [...stateScopeSegments, 'artifacts'],
    tmpDirSegments: [...stateScopeSegments, 'tmp'],
    runtimeConfigDir: join(baseSdkStateDir, 'runtime'),
    locksDir: join(sdkStateDir, 'locks'),
    artifactsRootDir: join(sdkStateDir, 'artifacts'),
    tmpDir: join(sdkStateDir, 'tmp'),
  }
}

export function deriveSdkStoragePaths(realHomeDir: string, userId?: unknown): SdkStoragePaths {
  return deriveSdkStoragePathsFromAccountKey(realHomeDir, resolveAccountKeyFromUserId(userId))
}

export function deriveSdkStoragePathsFromLoomRoot(
  realLoomDir: string,
  accountKey?: string,
): SdkStoragePaths {
  const normalizedAccountKey = normalizeAccountKeyInput(accountKey)
  const loomDir = realLoomDir
  const projectsRootDir = join(loomDir, 'projects')
  const baseSdkProjectsDir = join(projectsRootDir, 'agent-sdk')
  const baseSdkStateDir = join(loomDir, 'agent-sdk')
  const runtimeConfigSegments = ['agent-sdk', 'runtime'] as const
  const sdkProjectsSegments = normalizedAccountKey
    ? ['projects', 'agent-sdk', SDK_USERS_DIR_NAME, normalizedAccountKey]
    : ['projects', 'agent-sdk']
  const stateScopeSegments = normalizedAccountKey
    ? ['agent-sdk', SDK_USERS_DIR_NAME, normalizedAccountKey]
    : ['agent-sdk']
  const sdkProjectsDir = normalizedAccountKey
    ? join(baseSdkProjectsDir, SDK_USERS_DIR_NAME, normalizedAccountKey)
    : baseSdkProjectsDir
  const sdkStateDir = normalizedAccountKey
    ? join(baseSdkStateDir, SDK_USERS_DIR_NAME, normalizedAccountKey)
    : baseSdkStateDir

  return {
    realHomeDir: realLoomDir,
    loomDir,
    projectsRootDir,
    baseSdkProjectsDir,
    sdkProjectsDir,
    baseSdkStateDir,
    sdkStateDir,
    ...(normalizedAccountKey ? { accountKey: normalizedAccountKey } : {}),
    sdkProjectsSegments,
    runtimeConfigSegments,
    locksDirSegments: [...stateScopeSegments, 'locks'],
    artifactsRootSegments: [...stateScopeSegments, 'artifacts'],
    tmpDirSegments: [...stateScopeSegments, 'tmp'],
    runtimeConfigDir: join(baseSdkStateDir, 'runtime'),
    locksDir: join(sdkStateDir, 'locks'),
    artifactsRootDir: join(sdkStateDir, 'artifacts'),
    tmpDir: join(sdkStateDir, 'tmp'),
  }
}

export function resolveReadOnlyStoragePaths(
  internalDeps: InternalSdkDeps | undefined,
  accountKey: string | undefined,
  errorCode: AgentErrorCode = 'session_recovery_failed',
): SdkStoragePaths | null {
  if (internalDeps?.loomRootDir !== undefined) {
    const realLoomDir = inspectHomeDirReadOnly(internalDeps.loomRootDir, true, errorCode)
    if (!realLoomDir) return null
    return deriveSdkStoragePathsFromLoomRoot(realLoomDir, accountKey)
  }
  const realHomeDir = inspectHomeDirReadOnly(internalDeps?.homeDir, true, errorCode)
  if (!realHomeDir) return null
  return deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)
}

export function formatEphemeralArtifactsLeaf(sessionId: string, instanceId?: string): string {
  return instanceId ? `thread-${sessionId}-${instanceId}.artifacts` : `thread-${sessionId}.artifacts`
}

export function isValidEphemeralArtifactsLeaf(leafName: string, sessionId: string): boolean {
  if (leafName === `thread-${sessionId}.artifacts`) return true
  if (!leafName.startsWith(`thread-${sessionId}-`) || !leafName.endsWith('.artifacts')) return false
  const instancePart = leafName.slice(`thread-${sessionId}-`.length, -'.artifacts'.length)
  return /^[0-9a-z_-]{1,64}$/.test(instancePart)
}

export function inspectRelativeChainReadOnly(
  baseRealDir: string,
  segments: readonly string[],
  leafKind: 'dir' | 'file',
  errorCode: AgentErrorCode = 'session_recovery_failed',
): { exists: boolean; path: string } {
  let current = baseRealDir
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    current = join(current, segment)
    const pathIssue = getWindowsLocalPathIssue(current, current)
    if (pathIssue) {
      throw new AgentSdkError(errorCode, `Unsafe SDK storage path (${current}): ${pathIssue}`)
    }
    const isLast = i === segments.length - 1
    try {
      const lst = lstatSync(current)
      if (lst.isSymbolicLink()) {
        throw new AgentSdkError(errorCode, `SDK storage path must not be a symbolic link: ${current}`)
      }
      if (!isLast || leafKind === 'dir') {
        if (!lst.isDirectory()) {
          throw new AgentSdkError(errorCode, `SDK storage path is not a directory: ${current}`)
        }
      } else if (!lst.isFile()) {
        throw new AgentSdkError(errorCode, `SDK storage path is not a regular file: ${current}`)
      }
    } catch (err) {
      if (err instanceof AgentSdkError) throw err
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return {
          exists: false,
          path: join(baseRealDir, ...segments),
        }
      }
      throw new AgentSdkError(errorCode, `Cannot inspect SDK storage path: ${current}`, err)
    }
  }
  return { exists: true, path: current }
}

export function ensureSdkDirectoryChain(
  baseRealDir: string,
  segments: readonly string[],
  errorCode: AgentErrorCode = 'session_persistence_failed',
): string {
  let current = baseRealDir
  for (const segment of segments) {
    current = join(current, segment)
    const pathIssue = getWindowsLocalPathIssue(current, current)
    if (pathIssue) {
      throw new AgentSdkError(errorCode, `Unsafe SDK storage path (${current}): ${pathIssue}`)
    }
    try {
      const lst = lstatSync(current)
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new AgentSdkError(errorCode, `SDK storage path is unsafe or not a directory: ${current}`)
      }
    } catch (err) {
      if (err instanceof AgentSdkError) throw err
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AgentSdkError(errorCode, `Cannot access SDK storage directory: ${current}`, err)
      }
      try {
        mkdirSync(current, { mode: 0o700 })
      } catch (mkdirErr) {
        if ((mkdirErr as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new AgentSdkError(errorCode, `Failed to create SDK storage directory: ${current}`, mkdirErr)
        }
      }
      const createdStat = lstatSync(current)
      if (createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
        throw new AgentSdkError(errorCode, `SDK storage path is unsafe or not a directory: ${current}`)
      }
    }
  }
  return current
}

export function getSessionArtifactsPath(paths: SdkStoragePaths, sessionId: string): string {
  return join(paths.artifactsRootDir, sessionId)
}

export function getSessionLockPath(paths: SdkStoragePaths, sessionId: string): string {
  return join(paths.locksDir, `${sessionId}.lock`)
}

export function getSessionJournalPath(
  paths: SdkStoragePaths,
  projectKey: string,
  sessionId: string,
): string {
  return join(paths.sdkProjectsDir, projectKey, `${sessionId}.jsonl`)
}

export function getSessionEphemeralArtifactsPath(
  paths: SdkStoragePaths,
  sessionId: string,
  instanceId?: string,
): string {
  return join(paths.tmpDir, formatEphemeralArtifactsLeaf(sessionId, instanceId))
}
