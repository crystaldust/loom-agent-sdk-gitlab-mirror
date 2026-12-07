import { accessSync, constants, lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import {
  computeProjectKey,
  deriveSdkStoragePathsFromAccountKey,
  getSessionArtifactsPath,
  getSessionJournalPath,
  getSessionLockPath,
  inspectHomeDirReadOnly,
  inspectRelativeChainReadOnly,
  isValidEphemeralArtifactsLeaf,
  normalizeAccountKeyInput,
  realpathCanonical,
  type SdkStoragePaths,
  validateSessionIdInput,
} from '../../../../src/internalDeps.js'
import { isPathInsideRealRoot, isProtectedSdkPath } from './directProviderState.js'
import {
  APP_SERVER_METHODS,
  APP_SERVER_PROTOCOL_VERSION,
  ArtifactVerifyRespondParamsSchema,
  AttachmentReadRespondParamsSchema,
  InitializeParamsSchema,
  JsonRpcRequestSchema,
  PermissionRespondParamsSchema,
  SessionDeleteParamsSchema,
  ThreadStartParamsSchema,
  ThreadStopParamsSchema,
  TurnInterruptParamsSchema,
  TurnSendParamsSchema,
  WebToolRespondParamsSchema,
} from '../../../../src/protocol/v1.js'
import { getWindowsLocalPathIssue } from '../../../../src/windowsLocalPath.js'

const PARAM_SCHEMAS = {
  [APP_SERVER_METHODS.initialize]: InitializeParamsSchema,
  [APP_SERVER_METHODS.threadStart]: ThreadStartParamsSchema,
  [APP_SERVER_METHODS.threadStop]: ThreadStopParamsSchema,
  [APP_SERVER_METHODS.turnSend]: TurnSendParamsSchema,
  [APP_SERVER_METHODS.turnInterrupt]: TurnInterruptParamsSchema,
  [APP_SERVER_METHODS.permissionRespond]: PermissionRespondParamsSchema,
  [APP_SERVER_METHODS.artifactVerifyRespond]: ArtifactVerifyRespondParamsSchema,
  [APP_SERVER_METHODS.attachmentReadRespond]: AttachmentReadRespondParamsSchema,
  [APP_SERVER_METHODS.webToolRespond]: WebToolRespondParamsSchema,
  [APP_SERVER_METHODS.sessionDelete]: SessionDeleteParamsSchema,
} as const

type DirectMethod = keyof typeof PARAM_SCHEMAS
type Request = { id: number; method: DirectMethod; params: Record<string, unknown> }
type Validation = { ok: true; request: Request } | { ok: false; code: string; message: string }

function normalizeCompare(p: string): string {
  const abs = resolve(p)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function resolveMatchingEnvAccountKey(paramAccountKey: unknown): { ok: true; accountKey?: string } | { ok: false; message: string } {
  let envAccountKey: string | undefined
  try {
    envAccountKey = normalizeAccountKeyInput(process.env.LOOM_AGENT_SDK_ACCOUNT_KEY)
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid LOOM_AGENT_SDK_ACCOUNT_KEY environment variable' }
  }
  const normalizedParam = typeof paramAccountKey === 'string' ? paramAccountKey : undefined
  if (normalizedParam !== envAccountKey) {
    return { ok: false, message: 'Configured session accountKey does not match runtime account scope' }
  }
  return { ok: true, accountKey: envAccountKey }
}

// This adapter narrows the existing executor to the SDK's private contract.
// It owns no session state: the dispatcher's thread map remains authoritative.
export function validateDirectProviderRpc(
  raw: unknown,
  initialized: boolean,
  threadIds: readonly string[],
): Validation {
  const envelope = JsonRpcRequestSchema.safeParse(raw)
  if (!envelope.success) return { ok: false, code: 'invalid_params', message: 'Invalid direct-provider request envelope' }
  if (!Object.hasOwn(PARAM_SCHEMAS, envelope.data.method)) {
    return { ok: false, code: 'unknown_method', message: 'Method is not part of the direct-provider SDK protocol' }
  }
  const method = envelope.data.method as DirectMethod
  if (method !== APP_SERVER_METHODS.initialize && !initialized) {
    return { ok: false, code: 'not_initialized', message: 'Initialize the SDK protocol before creating or using a thread' }
  }
  const input = envelope.data.params
  if (method === APP_SERVER_METHODS.initialize && typeof input === 'object' && input !== null &&
      'protocolVersion' in input && input.protocolVersion !== APP_SERVER_PROTOCOL_VERSION) {
    return { ok: false, code: 'protocol_mismatch', message: 'Direct-provider protocol version must be v1' }
  }
  const parsed = PARAM_SCHEMAS[method].safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    // Never echo request values: the thread/start payload contains credentials.
    const field = issue?.path.join('.') || 'params'
    return { ok: false, code: 'invalid_params', message: `Invalid direct-provider field ${field} (${issue?.code ?? 'invalid'})` }
  }
  const params = parsed.data as Record<string, unknown>

  if (method === APP_SERVER_METHODS.sessionDelete) {
    if (threadIds.length > 0) {
      return { ok: false, code: 'session_busy', message: 'Cannot run maintenance delete while a thread is active in this Runtime' }
    }
    try {
      params.sessionId = validateSessionIdInput(params.sessionId)
    } catch (err) {
      return {
        ok: false,
        code: 'invalid_config',
        message: err instanceof Error ? err.message : 'Invalid sessionId',
      }
    }
    const accountMatch = resolveMatchingEnvAccountKey(params.accountKey)
    if (!accountMatch.ok) {
      return { ok: false, code: 'session_recovery_failed', message: accountMatch.message }
    }
    if (process.env.LOOM_AGENT_SDK_HOME === undefined) {
      return { ok: false, code: 'session_recovery_failed', message: 'LOOM_AGENT_SDK_HOME must be configured' }
    }
    try {
      const realHomeDir = inspectHomeDirReadOnly(process.env.LOOM_AGENT_SDK_HOME, false, 'session_recovery_failed')
      if (!realHomeDir) {
        return { ok: false, code: 'session_recovery_failed', message: 'SDK home directory does not exist' }
      }
    } catch (err) {
      return {
        ok: false,
        code: 'session_recovery_failed',
        message: err instanceof Error ? err.message : 'SDK home directory is unavailable',
      }
    }
    return { ok: true, request: { id: envelope.data.id, method, params } }
  }

  if (method === APP_SERVER_METHODS.threadStart && threadIds.length > 0) {
    return { ok: false, code: 'thread_exists', message: 'The SDK Runtime owns one thread; stop it before creating another' }
  }
  if (method === APP_SERVER_METHODS.threadStart) {
    const storageErrorCode = params.disablePersistence === false ? 'session_recovery_failed' : 'invalid_params'
    const accountMatch = resolveMatchingEnvAccountKey(params.accountKey)
    if (!accountMatch.ok) {
      return {
        ok: false,
        code: storageErrorCode,
        message: accountMatch.message,
      }
    }

    if (params.sessionId !== undefined) {
      try {
        params.sessionId = validateSessionIdInput(params.sessionId)
      } catch (err) {
        return { ok: false, code: 'invalid_params', message: err instanceof Error ? err.message : 'Invalid sessionId' }
      }
    }
    if (params.threadId !== undefined) {
      try {
        params.threadId = validateSessionIdInput(params.threadId)
      } catch (err) {
        return { ok: false, code: 'invalid_params', message: err instanceof Error ? err.message : 'Invalid threadId' }
      }
      if (params.sessionId !== undefined && params.threadId !== params.sessionId) {
        return { ok: false, code: 'invalid_params', message: 'Direct-provider threadId must match sessionId' }
      }
    }

    for (const field of ['cwd', 'workspaceRoot', 'outputDir', 'domainKnowledgeDir'] as const) {
      if (params[field] === undefined) continue
      try {
        const path = params[field] as string
        if (getWindowsLocalPathIssue(path)) throw new Error('Expected a local directory without links')
        if (!statSync(path).isDirectory()) throw new Error('Expected a directory')
        accessSync(path, constants.R_OK | constants.X_OK | (field === 'outputDir' ? constants.W_OK : 0))
        params[field] = realpathSync(path)
      } catch {
        return { ok: false, code: field === 'domainKnowledgeDir' ? 'domain_knowledge_unavailable' : 'invalid_params',
          message: `Configured ${field} directory is unavailable or inaccessible` }
      }
    }
    if (params.workspaceRoot !== undefined && !isPathInsideRealRoot(params.cwd as string, params.workspaceRoot as string)) {
      return {
        ok: false,
        code: 'invalid_params',
        message: 'Configured working directory (cwd) must stay inside workspaceRoot',
      }
    }

    if (Array.isArray(params.skillsDirs)) {
      const normalizedSkillsDirs: string[] = []
      const seenSkillRoots = new Set<string>()
      for (const rawDir of params.skillsDirs as string[]) {
        try {
          const absDir = resolve(rawDir)
          if (getWindowsLocalPathIssue(rawDir, absDir)) throw new Error('Expected a local directory without links')
          if (!statSync(absDir).isDirectory()) throw new Error('Expected a directory')
          accessSync(absDir, process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
          const realDir = realpathCanonical(absDir)
          if (isProtectedSdkPath(absDir) || isProtectedSdkPath(realDir)) {
            throw new Error('Configured skillsDir overlaps protected SDK storage')
          }
          const key = process.platform === 'win32' || process.platform === 'darwin' ? realDir.toLowerCase() : realDir
          if (seenSkillRoots.has(key)) continue
          seenSkillRoots.add(key)
          // Preserve absDir so turn-time rescan can detect symlink target swaps against cached realSkillsDirs.
          normalizedSkillsDirs.push(absDir)
        } catch {
          return {
            ok: false,
            code: 'skills_unavailable',
            message: 'Configured skillsDirs directory is unavailable or inaccessible',
          }
        }
      }
      params.skillsDirs = normalizedSkillsDirs
    }

    let sdkPaths: SdkStoragePaths | undefined
    const requiresSdkHome =
      process.env.LOOM_AGENT_SDK_HOME !== undefined ||
      params.disablePersistence === false ||
      params.artifactsDir !== undefined ||
      accountMatch.accountKey !== undefined
    if (requiresSdkHome) {
      if (process.env.LOOM_AGENT_SDK_HOME === undefined) {
        return { ok: false, code: storageErrorCode, message: 'LOOM_AGENT_SDK_HOME must be configured' }
      }
      try {
        const realHomeDir = inspectHomeDirReadOnly(process.env.LOOM_AGENT_SDK_HOME, false, storageErrorCode)
        if (!realHomeDir) {
          return { ok: false, code: storageErrorCode, message: 'SDK home directory does not exist' }
        }
        sdkPaths = deriveSdkStoragePathsFromAccountKey(realHomeDir, accountMatch.accountKey)
      } catch (err) {
        return {
          ok: false,
          code: storageErrorCode,
          message: err instanceof Error ? err.message : 'SDK home directory is unavailable',
        }
      }
    }

    if (params.artifactsDir !== undefined) {
      const artifactsDir = params.artifactsDir as string
      if (getWindowsLocalPathIssue(artifactsDir)) {
        return { ok: false, code: storageErrorCode, message: 'Configured artifactsDir path is unsafe or invalid' }
      }
      try {
        const lst = lstatSync(artifactsDir)
        if (lst.isSymbolicLink() || !lst.isDirectory()) {
          return { ok: false, code: storageErrorCode, message: 'Configured artifactsDir must not be a symlink or non-directory' }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          return { ok: false, code: storageErrorCode, message: 'Configured artifactsDir cannot be inspected' }
        }
      }

      if (params.disablePersistence !== false) {
        const effectiveSessionKey = (params.sessionId ?? params.threadId) as string | undefined
        if (!effectiveSessionKey || !sdkPaths) {
          return {
            ok: false,
            code: 'invalid_params',
            message: 'Configured ephemeral artifactsDir requires sessionId/threadId and LOOM_AGENT_SDK_HOME',
          }
        }
        const leafName = basename(artifactsDir)
        if (
          normalizeCompare(dirname(artifactsDir)) !== normalizeCompare(sdkPaths.tmpDir) ||
          !isValidEphemeralArtifactsLeaf(leafName, effectiveSessionKey)
        ) {
          return {
            ok: false,
            code: 'invalid_params',
            message: 'Configured ephemeral artifactsDir must stay inside account tmp directory',
          }
        }
        try {
          inspectRelativeChainReadOnly(sdkPaths.realHomeDir, [...sdkPaths.tmpDirSegments, leafName], 'dir', 'invalid_params')
        } catch (err) {
          return {
            ok: false,
            code: 'invalid_params',
            message: err instanceof Error ? err.message : 'Configured ephemeral artifactsDir is unsafe',
          }
        }
      }
    }

    if (params.disablePersistence === false) {
      let sessionId: string
      try {
        sessionId = validateSessionIdInput(params.sessionId)
      } catch (err) {
        return { ok: false, code: 'invalid_params', message: err instanceof Error ? err.message : 'Invalid sessionId' }
      }
      if (params.threadId === undefined) {
        params.threadId = sessionId
      }
      const journalFile = params.journalFile as string
      const lockFile = params.lockFile as string
      const artifactsDir = params.artifactsDir as string
      const projectKey = params.projectKey as string

      if (
        getWindowsLocalPathIssue(journalFile) ||
        getWindowsLocalPathIssue(lockFile) ||
        getWindowsLocalPathIssue(artifactsDir)
      ) {
        return { ok: false, code: 'session_recovery_failed', message: 'Configured session journal storage path is unsafe' }
      }

      try {
        if (!sdkPaths) {
          return { ok: false, code: 'session_recovery_failed', message: 'SDK home directory does not exist' }
        }
        const expectedJournal = getSessionJournalPath(sdkPaths, projectKey, sessionId)
        const expectedLock = getSessionLockPath(sdkPaths, sessionId)
        const expectedArtifacts = getSessionArtifactsPath(sdkPaths, sessionId)
        if (
          normalizeCompare(journalFile) !== normalizeCompare(expectedJournal) ||
          normalizeCompare(lockFile) !== normalizeCompare(expectedLock) ||
          normalizeCompare(artifactsDir) !== normalizeCompare(expectedArtifacts)
        ) {
          return { ok: false, code: 'session_recovery_failed', message: 'Configured session storage paths must stay inside SDK directories' }
        }
        inspectRelativeChainReadOnly(sdkPaths.realHomeDir, [...sdkPaths.sdkProjectsSegments, projectKey, `${sessionId}.jsonl`], 'file', 'session_recovery_failed')
        inspectRelativeChainReadOnly(sdkPaths.realHomeDir, [...sdkPaths.locksDirSegments, `${sessionId}.lock`], 'file', 'session_recovery_failed')
        inspectRelativeChainReadOnly(sdkPaths.realHomeDir, [...sdkPaths.artifactsRootSegments, sessionId], 'dir', 'session_recovery_failed')
      } catch (err) {
        return {
          ok: false,
          code: 'session_recovery_failed',
          message: err instanceof Error ? err.message : 'Invalid session journal storage configuration',
        }
      }
    }
  }
  if (
    method !== APP_SERVER_METHODS.initialize &&
    method !== APP_SERVER_METHODS.threadStart &&
    method !== APP_SERVER_METHODS.sessionDelete &&
    !threadIds.includes(params.threadId as string)
  ) {
    return { ok: false, code: 'unknown_thread', message: 'The requested thread is not active in this SDK Runtime' }
  }
  return { ok: true, request: { id: envelope.data.id, method, params } }
}
