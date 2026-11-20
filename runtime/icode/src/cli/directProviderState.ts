import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import {
  deriveSdkStoragePathsFromAccountKey,
  inspectHomeDirReadOnly,
  normalizeAccountKeyInput,
  realpathCanonical,
  type SdkStoragePaths,
} from '../../../../src/internalDeps.js'
import { ModelConfigSchema, type WireModelConfig } from '../../../../src/protocol/v1.js'
import type { ScannedSkillEntry } from '../../../../src/skillsStore.js'
import { getWindowsLocalPathIssue } from '../../../../src/windowsLocalPath.js'
import type { ValidationResult } from '../Tool.js'

export { getWindowsLocalPathIssue }

export const DirectProviderModelConfigSchema = ModelConfigSchema
export type DirectProviderModelConfig = WireModelConfig

export type DirectProviderPersistenceMode = 'disabled' | 'create_or_resume' | 'resume_only'

export interface DirectProviderThreadState {
  threadId: string
  sessionId?: string
  workspaceRoot: string
  realWorkspaceRoot: string
  outputDir?: string
  realOutputDir?: string
  domainKnowledgeDir?: string
  realDomainKnowledgeDir?: string
  skillsDirs?: string[]
  realSkillsDirs?: string[]
  activeSkillCatalog?: Map<string, ScannedSkillEntry>
  persistenceMode: DirectProviderPersistenceMode
  projectKey?: string
  journalFile?: string
  lockFile?: string
  artifactsDir?: string
  disablePersistence: boolean
  sdkPaths?: SdkStoragePaths
  journalPersistenceFailed?: boolean
  allowedTools?: Set<string>
  modelConfig?: DirectProviderModelConfig
  emit?: (event: Record<string, unknown>) => void
  unresolvedSubmitError?: string
  turnFatalError?: { code?: string; message?: string }
  compactionCircuitBreakerNotifiedThisTurn?: boolean
}

const threadStates = new Map<string, DirectProviderThreadState>()

export function isDirectProviderMode(): boolean {
  return process.env.LOOM_DIRECT_PROVIDER === '1'
}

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
  skillsDirs?: string[]
  persistenceMode?: DirectProviderPersistenceMode
  projectKey?: string
  journalFile?: string
  lockFile?: string
  artifactsDir?: string
  disablePersistence?: boolean
  allowedTools?: string[]
  modelConfig?: DirectProviderModelConfig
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
    skillsDirs,
    realSkillsDirs,
    persistenceMode,
    projectKey: state.projectKey,
    journalFile: state.journalFile ? resolve(state.journalFile) : undefined,
    lockFile: state.lockFile ? resolve(state.lockFile) : undefined,
    artifactsDir,
    disablePersistence,
    sdkPaths,
    allowedTools: state.allowedTools ? new Set(state.allowedTools) : undefined,
    modelConfig: state.modelConfig,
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

export function getProtectedSdkRoots(state?: DirectProviderThreadState): string[] {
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
  state?: DirectProviderThreadState,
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
  const fn = realpathSync.native ?? realpathSync
  try {
    return fn(abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        if (lstatSync(abs).isSymbolicLink()) return abs
      } catch {
        const parent = dirname(abs)
        if (parent !== abs) {
          return join(resolveReadCandidateRealpath(parent), basename(abs))
        }
      }
    }
    return abs
  }
}
