import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import {
  deriveSdkStoragePathsFromAccountKey,
  inspectHomeDirReadOnly,
  normalizeAccountKeyInput,
  realpathCanonical,
  type SdkStoragePaths,
} from '../../../../src/internalDeps.js'
import {
  ModelConfigSchema,
  type ArtifactVerifyCandidateFile,
  type WireModelConfig,
} from '../../../../src/protocol/v1.js'
import { getDocumentProviderScope } from '../../../../src/providerRequestPolicy.js'
import type { ScannedSkillEntry } from '../../../../src/skillsStore.js'
import { getWindowsLocalPathIssue } from '../../../../src/windowsLocalPath.js'
import type { DomainKnowledgeMode } from './domainKnowledge.js'
import type { ValidationResult } from '../Tool.js'
import { isDirectProviderMode } from '../utils/directProviderMode.js'

export { getWindowsLocalPathIssue, isDirectProviderMode }

export const DirectProviderModelConfigSchema = ModelConfigSchema
export type DirectProviderModelConfig = WireModelConfig

export type DirectProviderPersistenceMode = 'disabled' | 'create_or_resume' | 'resume_only'

export interface DirectProviderToolExecutionOutcome {
  exitCode?: number | null
  signal?: string | null
  timedOut?: boolean
  cancelled?: boolean
}

export interface DirectProviderThreadState {
  threadId: string
  sessionId?: string
  workspaceRoot: string
  realWorkspaceRoot: string
  outputDir?: string
  realOutputDir?: string
  domainKnowledgeDir?: string
  realDomainKnowledgeDir?: string
  domainKnowledgeMode?: DomainKnowledgeMode
  skillsDirs?: string[]
  realSkillsDirs?: string[]
  activeSkillCatalog?: Map<string, ScannedSkillEntry>
  persistenceMode: DirectProviderPersistenceMode
  projectKey?: string
  journalFile?: string
  lockFile?: string
  artifactsDir?: string
  disablePersistence: boolean
  verifySubmittedFilesEnabled?: boolean
  validateSubmittedResultEnabled?: boolean
  toolExecutionsByUseId: Map<string, DirectProviderToolExecutionOutcome>
  sdkPaths?: SdkStoragePaths
  journalPersistenceFailed?: boolean
  allowedTools?: Set<string>
  modelConfig?: DirectProviderModelConfig
  documentProviderScope?: string
  emit?: (event: Record<string, unknown>) => void
  unresolvedSubmitError?: string
  turnFatalError?: { code?: string; message?: string }
  compactionCircuitBreakerNotifiedThisTurn?: boolean
}

interface PendingArtifactVerification {
  threadId: string
  resolve: (result: { ok: true } | { ok: false; error: string }) => void
  timer: ReturnType<typeof setTimeout>
}

const DEFAULT_RUNTIME_ARTIFACT_VERIFY_TIMEOUT_MS = 15_000
const pendingArtifactVerifications = new Map<string, PendingArtifactVerification>()

const threadStates = new Map<string, DirectProviderThreadState>()

export function isWindowsDirectProviderMode(): boolean {
  return process.platform === 'win32' && isDirectProviderMode()
}

export function validateDirectProviderWindowsPath(path: string, absolutePath?: string): ValidationResult | undefined {
  if (!isWindowsDirectProviderMode()) return undefined
  const message = getWindowsLocalPathIssue(path, absolutePath)
  if (message) return { result: false, message, errorCode: 1 }
}

function resolveSdkPathsBestEffort(): SdkStoragePaths | undefined {
  try {
    const realHome = inspectHomeDirReadOnly(process.env.LOOM_AGENT_SDK_HOME, false)
    if (!realHome) return undefined
    const accountKey = normalizeAccountKeyInput(process.env.LOOM_AGENT_SDK_ACCOUNT_KEY)
    return deriveSdkStoragePathsFromAccountKey(realHome, accountKey)
  } catch {
    return undefined
  }
}

function resolveArtifactsDir(
  threadId: string,
  disablePersistence: boolean,
  explicitArtifactsDir?: string,
  sessionId?: string,
  sdkPaths?: SdkStoragePaths,
): string | undefined {
  if (explicitArtifactsDir) {
    const abs = resolve(explicitArtifactsDir)
    if (existsSync(abs)) return safeRealpath(abs)
    const parent = dirname(abs)
    return existsSync(parent) ? join(safeRealpath(parent), basename(abs)) : abs
  }
  if (!disablePersistence && sdkPaths && sessionId) {
    return join(sdkPaths.artifactsRootDir, sessionId)
  }
  if (sdkPaths) {
    const key = sessionId ?? threadId
    return join(sdkPaths.tmpDir, `thread-${key}.artifacts`)
  }
  return undefined
}

export function setDirectProviderThreadState(state: {
  threadId: string
  sessionId?: string
  workspaceRoot: string
  outputDir?: string
  domainKnowledgeDir?: string
  domainKnowledgeMode?: DomainKnowledgeMode
  skillsDirs?: string[]
  persistenceMode?: DirectProviderPersistenceMode
  projectKey?: string
  journalFile?: string
  lockFile?: string
  artifactsDir?: string
  disablePersistence?: boolean
  verifySubmittedFilesEnabled?: boolean
  validateSubmittedResultEnabled?: boolean
  allowedTools?: string[]
  modelConfig?: DirectProviderModelConfig
  documentProviderScope?: string
  emit?: (event: Record<string, unknown>) => void
}): DirectProviderThreadState {
  const realWorkspaceRoot = safeRealpath(state.workspaceRoot)
  const realOutputDir = state.outputDir ? safeRealpath(state.outputDir) : undefined
  const realDomainKnowledgeDir = state.domainKnowledgeDir ? safeRealpath(state.domainKnowledgeDir) : undefined
  const skillsDirs = state.skillsDirs && state.skillsDirs.length > 0
    ? state.skillsDirs.map((dir) => resolve(dir))
    : undefined
  const realSkillsDirs = skillsDirs?.map((dir) => {
    try {
      return realpathCanonical(dir)
    } catch {
      return safeRealpath(dir)
    }
  })
  const disablePersistence = state.disablePersistence ?? true
  const persistenceMode: DirectProviderPersistenceMode = state.persistenceMode ?? (disablePersistence ? 'disabled' : 'create_or_resume')
  const sdkPaths = resolveSdkPathsBestEffort()
  const artifactsDir = resolveArtifactsDir(
    state.threadId,
    disablePersistence,
    state.artifactsDir,
    state.sessionId,
    sdkPaths,
  )

  const entry: DirectProviderThreadState = {
    threadId: state.threadId,
    sessionId: state.sessionId,
    workspaceRoot: resolve(state.workspaceRoot),
    realWorkspaceRoot,
    outputDir: state.outputDir ? resolve(state.outputDir) : undefined,
    realOutputDir,
    domainKnowledgeDir: state.domainKnowledgeDir ? resolve(state.domainKnowledgeDir) : undefined,
    realDomainKnowledgeDir,
    domainKnowledgeMode: state.domainKnowledgeMode,
    skillsDirs,
    realSkillsDirs,
    persistenceMode,
    projectKey: state.projectKey,
    journalFile: state.journalFile ? resolve(state.journalFile) : undefined,
    lockFile: state.lockFile ? resolve(state.lockFile) : undefined,
    artifactsDir,
    disablePersistence,
    verifySubmittedFilesEnabled: state.verifySubmittedFilesEnabled === true,
    validateSubmittedResultEnabled: state.validateSubmittedResultEnabled === true,
    toolExecutionsByUseId: new Map(),
    sdkPaths,
    allowedTools: state.allowedTools ? new Set(state.allowedTools) : undefined,
    modelConfig: state.modelConfig,
    documentProviderScope: state.documentProviderScope ?? (state.modelConfig
      ? getDocumentProviderScope(state.modelConfig, state.sessionId ?? state.threadId)
      : undefined),
    emit: state.emit,
  }
  threadStates.set(state.threadId, entry)
  return entry
}

export function getDirectProviderThreadState(threadId?: string): DirectProviderThreadState | undefined {
  if (threadId) return threadStates.get(threadId)
  return undefined
}

export function deleteDirectProviderThreadState(threadId: string): void {
  threadStates.delete(threadId)
  for (const [reqId, pending] of pendingArtifactVerifications) {
    if (pending.threadId !== threadId) continue
    clearTimeout(pending.timer)
    pendingArtifactVerifications.delete(reqId)
    pending.resolve({ ok: false, error: 'Session closed before host artifact verification completed' })
  }
}

export function recordDirectProviderToolExecution(
  threadId: string | undefined,
  toolUseId: string,
  outcome: DirectProviderToolExecutionOutcome,
): void {
  if (!threadId || !toolUseId) return
  const state = threadStates.get(threadId)
  if (!state) return
  state.toolExecutionsByUseId.set(toolUseId, outcome)
}

export function consumeDirectProviderToolExecution(
  threadId: string | undefined,
  toolUseId: string,
): DirectProviderToolExecutionOutcome | undefined {
  if (!threadId || !toolUseId) return undefined
  const state = threadStates.get(threadId)
  if (!state) return undefined
  const found = state.toolExecutionsByUseId.get(toolUseId)
  if (found !== undefined) state.toolExecutionsByUseId.delete(toolUseId)
  return found
}

export function requestDirectProviderArtifactVerification(
  state: DirectProviderThreadState,
  files: ArtifactVerifyCandidateFile[],
  timeoutMs = DEFAULT_RUNTIME_ARTIFACT_VERIFY_TIMEOUT_MS,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return requestResultVerification(state, { type: 'artifact_verify_request', files }, 'Host artifact verification', timeoutMs)
}

export function requestDirectProviderSubmittedResultValidation(
  state: DirectProviderThreadState,
  data: unknown,
  filesCount: number,
  signal: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return requestResultVerification(state, {
    type: 'submission_validate_request', ...(data !== undefined && { data }), filesCount,
  }, 'Submitted result validation', DEFAULT_RUNTIME_ARTIFACT_VERIFY_TIMEOUT_MS, signal)
}

/** 正式提交校验与 Docker 产物验证共用带请求 ID 和超时的内部回执通道。 */
function requestResultVerification(
  state: DirectProviderThreadState, event: Record<string, unknown>, label: string, timeoutMs: number, signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!state.emit) {
    return Promise.resolve({ ok: false, error: `${label} channel is unavailable` })
  }
  if (signal?.aborted) return Promise.resolve({ ok: false, error: `${label} was cancelled` })
  const requestId = randomUUID()
  return new Promise((resolvePromise) => {
    const settle: PendingArtifactVerification['resolve'] = result => {
      clearTimeout(timer)
      pendingArtifactVerifications.delete(requestId)
      signal?.removeEventListener('abort', onAbort)
      resolvePromise(result)
    }
    const onAbort = () => settle({ ok: false, error: `${label} was cancelled` })
    const timer = setTimeout(() => settle({ ok: false, error: `${label} timed out after ${timeoutMs}ms` }), timeoutMs)
    timer.unref?.()
    pendingArtifactVerifications.set(requestId, {
      threadId: state.threadId,
      resolve: settle,
      timer,
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    state.emit!({ ...event, requestId })
  })
}

export function resolveDirectProviderArtifactVerification(
  threadId: string,
  requestId: string,
  ok: boolean,
  error?: string,
): boolean {
  const pending = pendingArtifactVerifications.get(requestId)
  if (!pending || pending.threadId !== threadId) return false
  clearTimeout(pending.timer)
  pendingArtifactVerifications.delete(requestId)
  if (ok) {
    pending.resolve({ ok: true })
  } else {
    pending.resolve({ ok: false, error: error?.trim() || 'Deliverable file rejected by host mount verification' })
  }
  return true
}

export function getActiveDirectProviderModelConfig(threadId?: string): DirectProviderModelConfig | undefined {
  return threadId ? threadStates.get(threadId)?.modelConfig : undefined
}

export function isPathInsideRealRoot(candidatePath: string, realRoot: string): boolean {
  const normalizedCandidate =
    process.platform === 'win32' || process.platform === 'darwin'
      ? candidatePath.toLowerCase()
      : candidatePath
  const normalizedRootPath =
    process.platform === 'win32' || process.platform === 'darwin'
      ? realRoot.toLowerCase()
      : realRoot
  const normalizedRoot = normalizedRootPath.endsWith(sep) ? normalizedRootPath : `${normalizedRootPath}${sep}`
  return normalizedCandidate === normalizedRootPath || normalizedCandidate.startsWith(normalizedRoot)
}

export type ProtectedSdkPathState = Pick<DirectProviderThreadState, 'sdkPaths' | 'artifactsDir' | 'journalFile' | 'lockFile'>

export function getProtectedSdkRoots(state?: ProtectedSdkPathState): string[] {
  const sdkPaths = state?.sdkPaths ?? resolveSdkPathsBestEffort()
  const raw = [
    sdkPaths?.baseSdkProjectsDir,
    sdkPaths?.baseSdkStateDir,
    sdkPaths?.sdkProjectsDir,
    sdkPaths?.sdkStateDir,
    state?.artifactsDir,
    state?.journalFile,
    state?.lockFile,
  ].filter((p): p is string => Boolean(p))
  const expanded: string[] = []
  for (const item of raw) {
    expanded.push(resolve(item))
    const real = safeRealpath(item)
    if (real !== resolve(item)) expanded.push(real)
  }
  return [...new Set(expanded)]
}

export function isProtectedSdkPath(
  candidatePath: string,
  state?: ProtectedSdkPathState,
): boolean {
  const abs = resolve(candidatePath)
  const real = resolveReadCandidateRealpath(abs)
  for (const root of getProtectedSdkRoots(state)) {
    if (isPathInsideRealRoot(abs, root) || isPathInsideRealRoot(real, root)) {
      return true
    }
  }
  return false
}

export function getProtectedSdkGlobExclusions(
  searchDir: string,
  state?: DirectProviderThreadState,
): string[] {
  if (!isDirectProviderMode()) return []
  const resolvedSearch = resolve(searchDir)
  const realSearch = safeRealpath(resolvedSearch)
  const sdkPaths = state?.sdkPaths ?? resolveSdkPathsBestEffort()
  const baseDirs = [
    sdkPaths?.baseSdkProjectsDir,
    sdkPaths?.baseSdkStateDir,
    sdkPaths?.sdkProjectsDir,
    sdkPaths?.sdkStateDir,
    state?.artifactsDir,
  ].filter((p): p is string => Boolean(p))
  const exclusions = new Set<string>()
  for (const rawTarget of baseDirs) {
    for (const [searchBase, targetBase] of [
      [resolvedSearch, resolve(rawTarget)],
      [realSearch, safeRealpath(rawTarget)],
    ] as const) {
      if (isPathInsideRealRoot(searchBase, targetBase)) {
        exclusions.add('!**')
        continue
      }
      if (isPathInsideRealRoot(targetBase, searchBase)) {
        const rel = relative(searchBase, targetBase).replace(/\\/g, '/')
        if (!rel) {
          exclusions.add('!**')
        } else if (!rel.startsWith('..')) {
          exclusions.add(`!**/${rel}/**`)
          exclusions.add(`!**/${rel}`)
        }
      }
    }
  }
  return [...exclusions]
}

export function safeRealpath(targetPath: string): string {
  try {
    const fn = realpathSync.native ?? realpathSync
    return fn(resolve(targetPath))
  } catch {
    return resolve(targetPath)
  }
}

export function resolveReadCandidateRealpath(targetPath: string): string {
  const abs = resolve(targetPath)
  return resolveCandidateRealpath(abs) ?? abs
}

// Resolve existing ancestors for new files. A broken link or an unknown
// filesystem error does not establish a real destination for write permission.
export function resolveCandidateRealpath(abs: string): string | undefined {
  const fn = realpathSync.native ?? realpathSync
  try {
    return fn(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
  }
  try {
    if (lstatSync(abs, { throwIfNoEntry: false })) return undefined
  } catch {
    return undefined
  }
  const parent = dirname(abs)
  if (parent === abs) return undefined
  const realParent = resolveCandidateRealpath(parent)
  return realParent === undefined ? undefined : join(realParent, basename(abs))
}
