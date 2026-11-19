import { randomUUID } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { AppServerClient } from './appServerClient.js'
import { buildIsolatedRuntimeEnv, buildMaintenanceRuntimeEnv, normalizeBaseUrl } from './env.js'
import { AgentSdkError, errorMessage, mapRuntimeErrorCode, scrubApiKey } from './errors.js'
import {
  deriveSdkStoragePathsFromAccountKey,
  ensureSdkDirectoryChain,
  formatEphemeralArtifactsLeaf,
  getSessionEphemeralArtifactsPath,
  inspectHomeDirReadOnly,
  inspectRelativeChainReadOnly,
  normalizePathKey,
  realpathCanonical,
  resolveAccountKeyFromUserId,
  validateSessionIdInput,
  type InternalSdkDeps,
  type SdkStoragePaths,
} from './internalDeps.js'
import { enumerateSdkProjectDirs } from './journalFiles.js'
import {
  DEFAULT_CANCEL_SETTLE_TIMEOUT_MS,
  ModelConfigSchema,
  SDK_ALL_ALLOWED_TOOLS,
  SDK_ALLOWED_TOOLS,
  type ServerEvent,
} from './protocol/v1.js'
import { resolveRuntimePath, validateExecutableFile } from './runtimeResolver.js'
import {
  inspectJournalRunForRecovery,
  readAccountSessionMessages,
  resolvePersistedOpenPlan,
  validateHistoryLimitTurns,
} from './sessionStore.js'
import {
  validateSkillInvocationInput,
  validateSkillsDirsInput,
} from './skillsStore.js'
import { getWindowsLocalPathIssue } from './windowsLocalPath.js'
import type {
  AgentErrorCode,
  AgentEvent,
  AgentSession,
  ArtifactFileRef,
  DomainKnowledgeStatus,
  InteractionResponse,
  InvokedSkillRef,
  PendingInteraction,
  QuestionItem,
  ResponseReceipt,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  RunInput,
  RunResult,
  SessionOptions,
  SessionPermissionMode,
  SessionPersistenceMode,
  SessionPersistenceState,
  SessionState,
  SkillsStatus,
} from './types.js'

interface InternalPendingInteraction {
  interaction: PendingInteraction
  rawInput: Record<string, unknown>
}

interface TurnFinishedSnapshot {
  runId: string
  status: 'completed' | 'failed' | 'cancelled' | 'interrupted'
  errorCode?: string
  errorMessage?: string
  persistenceFailed?: boolean
  persistenceError?: string
}

type EventPayload<Event = AgentEvent> = Event extends AgentEvent ? Omit<Event, 'sessionInstanceId' | 'sequence'> : never
type ActiveRunSnapshot = NonNullable<SessionState['activeRun']>

interface ActiveRunState {
  runId: string
  userMessage: NonNullable<ActiveRunSnapshot['userMessage']>
  admitted: boolean
  cancelRequested?: boolean
  status: 'running' | 'waiting_input' | 'waiting_approval' | 'cancelling'
  activeTools: Map<string, ActiveRunSnapshot['activeTools'][number]>
  compacting: boolean
  accumulatedTextByMessage: Map<string, string>
  lastCompletedMessageText: string
  candidateData?: unknown
  candidateFiles: ArtifactFileRef[]
  referenceFiles: string[]
  referenceFilesSet: Set<string>
  invokedSkills: InvokedSkillRef[]
  invokedSkillsSet: Set<string>
  unresolvedSubmitError?: string
  lastErrorMessage?: string
  inputTokens: number
  outputTokens: number
  estimatedContextTokens: number
  resolveAdmission?: (result: { runId: string }) => void
  rejectAdmission?: (err: Error) => void
  admittedDoneResolve?: () => void
  admittedDonePromise?: Promise<void>
  settleResolve: () => void
  settledPromise: Promise<void>
  resolveResult?: (result: RunResult) => void
  outcome?: { status: RunResult['status']; error?: { code: AgentErrorCode; message: string } }
  turnFinished?: TurnFinishedSnapshot
  cancelPromise?: Promise<{ confirmed: boolean }>
}

const TOOL_PREVIEW_LENGTH = 1000
const activePersistedSessions = new Set<string>()
const activeDeleteSessions = new Set<string>()
const activeEphemeralDirs = new Map<string, number>()
const pendingPersistedCleanups = new Map<string, SessionOwner>()

function validateSessionPersistenceMode(raw: unknown): SessionPersistenceMode {
  if (raw === undefined) return 'create_or_resume'
  if (raw === 'disabled' || raw === 'create_or_resume' || raw === 'resume_only') return raw
  throw new AgentSdkError('invalid_config', 'persistence must be "disabled", "create_or_resume", or "resume_only"')
}

function validateSessionPermissionMode(raw: unknown): SessionPermissionMode {
  if (raw === undefined) return 'default'
  if (raw === 'default' || raw === 'bypassPermissions') return raw
  throw new AgentSdkError('invalid_config', 'permissionMode must be "default" or "bypassPermissions"')
}

function makeLeaseKey(realHomeDir: string, accountKey: string | undefined, sessionId: string): string {
  return `${normalizePathKey(realHomeDir)}\0${accountKey ?? ''}\0${sessionId}`
}

async function finishPendingCleanup(owner: SessionOwner): Promise<void> {
  try {
    await owner.dispose()
  } catch (err) {
    throw new AgentSdkError('session_busy', `Runtime cleanup is still pending for session "${owner.sessionId}"`, err)
  }
}

export async function deletePersistedSessionState(
  options: { sessionId: string; userId?: string },
  internalDeps?: InternalSdkDeps,
): Promise<boolean> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'options with sessionId are required')
  }
  const sessionId = validateSessionIdInput(options.sessionId)
  const accountKey = resolveAccountKeyFromUserId(options.userId)
  const realHomeDir = inspectHomeDirReadOnly(internalDeps?.homeDir, true, 'session_recovery_failed')
  if (!realHomeDir) return false
  const sdkPaths = deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)

  const leaseKey = makeLeaseKey(sdkPaths.realHomeDir, sdkPaths.accountKey, sessionId)
  const pendingCleanup = pendingPersistedCleanups.get(leaseKey)
  if (pendingCleanup) await finishPendingCleanup(pendingCleanup)
  if (activePersistedSessions.has(leaseKey) || activeDeleteSessions.has(leaseKey)) {
    throw new AgentSdkError('session_busy', `Persisted session "${sessionId}" is currently active and cannot be deleted`)
  }
  activeDeleteSessions.add(leaseKey)

  try {
    const artifactsCheck = inspectRelativeChainReadOnly(
      sdkPaths.realHomeDir,
      [...sdkPaths.artifactsRootSegments, sessionId],
      'dir',
      'session_recovery_failed',
    )

    const targetName = `${sessionId}.jsonl`
    const tmpA = `.${sessionId}.jsonl.tmp.`
    const tmpB = `${sessionId}.jsonl.tmp.`
    const listed = enumerateSdkProjectDirs({
      sdkPaths,
      errorCode: 'session_recovery_failed',
      makeError: (msg, cause) => new AgentSdkError('session_recovery_failed', msg, cause),
      onTopLevelJournal(entryName) {
        if (entryName === targetName) {
          throw new AgentSdkError('session_recovery_failed', `Unexpected journal directly in ${sdkPaths.sdkProjectsDir}`)
        }
      },
    })

    // Check whether any journal or leftover tmp/artifact actually exists before spawning Runtime.
    let hasAnyTarget = artifactsCheck.exists
    if (listed) {
      for (const { projectDir: pDir } of listed.projectDirs) {
        let files: string[]
        try {
          files = readdirSync(pDir)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw new AgentSdkError('session_recovery_failed', `Cannot read project directory (${pDir})`, err)
        }
        for (const f of files) {
          if (f === targetName || f.startsWith(tmpA) || f.startsWith(tmpB)) {
            hasAnyTarget = true
          }
        }
      }
    }

    if (!hasAnyTarget) return false

    const runtimePath = resolveRuntimePath(internalDeps?.runtimePath)
    const runtimeConfigDir = ensureSdkDirectoryChain(
      sdkPaths.realHomeDir,
      sdkPaths.runtimeConfigSegments,
      'session_recovery_failed',
    )
    const env = buildMaintenanceRuntimeEnv({
      runtimeConfigDir,
      sdkHomeDir: sdkPaths.realHomeDir,
      accountKey: sdkPaths.accountKey,
    })
    const client = new AppServerClient({
      runtimePath,
      cwd: sdkPaths.realHomeDir,
      env,
      onEvent: () => {},
      onExit: () => {},
    })
    try {
      await client.start()
      return await client.deletePersistedSession(sessionId, sdkPaths.accountKey)
    } finally {
      await client.dispose().catch(() => {})
    }
  } finally {
    activeDeleteSessions.delete(leaseKey)
  }
}

function validateDirectoryReadable(dirPath: string, errorCode: AgentErrorCode, label: string): string {
  const abs = resolve(dirPath)
  try {
    const pathIssue = getWindowsLocalPathIssue(dirPath)
    if (pathIssue) throw new AgentSdkError(errorCode, `${label}: ${pathIssue}`)
    const st = statSync(abs)
    if (!st.isDirectory()) {
      throw new AgentSdkError(errorCode, `${label} is not a directory: ${abs}`)
    }
    accessSync(abs, constants.R_OK)
    return realpathCanonical(abs)
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    throw new AgentSdkError(errorCode, `${label} is unavailable or unreadable: ${abs}`, err)
  }
}

function checkOutputDirectoryParent(path: string): void {
  let parent = dirname(path)
  for (;;) {
    const entry = lstatSync(parent, { throwIfNoEntry: false })
    if (entry) {
      const stat = entry.isSymbolicLink() ? statSync(parent) : entry
      if (!stat.isDirectory()) {
        throw new AgentSdkError('invalid_config', `outputDir parent is not a directory: ${parent}`)
      }
      accessSync(parent, constants.W_OK | constants.X_OK)
      return
    }
    const next = dirname(parent)
    if (next === parent) throw new AgentSdkError('invalid_config', `outputDir has no existing parent: ${path}`)
    parent = next
  }
}

function prepareOutputDirectory(dirPath: string, create = false): string | undefined {
  const abs = resolve(dirPath)
  try {
    const pathIssue = getWindowsLocalPathIssue(dirPath)
    if (pathIssue) throw new AgentSdkError('invalid_config', `outputDir: ${pathIssue}`)
    if (create) mkdirSync(abs, { recursive: true })
    const st = lstatSync(abs, { throwIfNoEntry: false })
    if (!st && !create) {
      checkOutputDirectoryParent(abs)
      return undefined
    }
    if (!st || st.isSymbolicLink() || !st.isDirectory()) {
      throw new AgentSdkError('invalid_config', `outputDir is not a real directory: ${abs}`)
    }
    accessSync(abs, constants.R_OK | constants.W_OK | constants.X_OK)
    return realpathCanonical(abs)
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    throw new AgentSdkError('invalid_config', `outputDir is not writable: ${abs}`, err)
  }
}

export function validateSessionOptions(options: SessionOptions, homeDir?: string) {
  if (!options || typeof options.onEvent !== 'function') {
    throw new AgentSdkError('invalid_config', 'SessionOptions.onEvent callback is required')
  }
  const persistenceMode = validateSessionPersistenceMode(options.persistence)
  const permissionMode = validateSessionPermissionMode(options.permissionMode)
  if (options.sessionId === undefined && persistenceMode === 'resume_only') {
    throw new AgentSdkError('invalid_config', 'sessionId is required when persistence is "resume_only"')
  }
  const sessionId = options.sessionId === undefined ? undefined : validateSessionIdInput(options.sessionId)
  const accountKey = resolveAccountKeyFromUserId(options.userId)

  const parsedModel = ModelConfigSchema.safeParse(options.model)
  if (!parsedModel.success) {
    throw new AgentSdkError('invalid_config', `Invalid model configuration: ${parsedModel.error.message}`)
  }
  for (const field of ['workspaceRoot', 'outputDir', 'domainKnowledgeDir'] as const) {
    const value = options[field]
    if (value === undefined && field !== 'workspaceRoot') continue
    if (typeof value !== 'string' || !value.trim()) {
      throw new AgentSdkError('invalid_config', `${field} must be a non-empty path`)
    }
  }
  if (options.instructions !== undefined && typeof options.instructions !== 'string') {
    throw new AgentSdkError('invalid_config', 'instructions must be a string')
  }

  let baseUrl: string
  try {
    baseUrl = normalizeBaseUrl(parsedModel.data.baseUrl)
  } catch (err) {
    throw new AgentSdkError('invalid_config', errorMessage(err), err)
  }
  const workspaceRoot = validateDirectoryReadable(options.workspaceRoot, 'invalid_config', 'workspaceRoot')
  if (options.outputDir) prepareOutputDirectory(options.outputDir)
  const domainKnowledgeDir = options.domainKnowledgeDir
    ? validateDirectoryReadable(options.domainKnowledgeDir, 'domain_knowledge_unavailable', 'domainKnowledgeDir')
    : undefined
  const skillsDirs = validateSkillsDirsInput(options.skillsDirs, homeDir)
  return {
    persistenceMode, permissionMode, sessionId, accountKey,
    model: { ...parsedModel.data, baseUrl }, workspaceRoot, domainKnowledgeDir, skillsDirs,
  }
}

export function normalizeResumeOptions(options: ResumeAgentSessionOptions) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'resumeAgentSession options with sessionId are required')
  }
  const { historyLimitTurns, ...rest } = options
  const limitTurns = validateHistoryLimitTurns(historyLimitTurns, 'resumeAgentSession.historyLimitTurns')
  const sessionOptions: SessionOptions = { ...rest, persistence: 'resume_only' }
  return { sessionOptions, limitTurns }
}

export class SessionStartupCleanupError extends AgentSdkError {
  readonly #session: SessionOwner

  constructor(session: SessionOwner, startupError: unknown, cleanupError: unknown, apiKey: string) {
    super('runtime_unavailable', scrubApiKey(
      `Session startup failed: ${errorMessage(startupError)}; Runtime cleanup failed: ${errorMessage(cleanupError)}`, apiKey,
    ))
    this.#session = session
  }

  get session(): SessionOwner {
    return this.#session
  }
}

function parseQuestionItems(input: Record<string, unknown>): QuestionItem[] {
  const rawQuestions = Array.isArray(input.questions) ? input.questions : []
  const usedIds = new Set<string>()
  return rawQuestions.map((q, idx) => {
    const item = (typeof q === 'object' && q !== null ? q : {}) as Record<string, unknown>
    const options = Array.isArray(item.options)
      ? item.options
          .filter((o): o is Record<string, unknown> => typeof o === 'object' && o !== null)
          .map((o) => ({
            label: String(o.label ?? ''),
            ...(typeof o.description === 'string' ? { description: o.description } : {}),
          }))
      : undefined
    const baseId = typeof item.id === 'string' && item.id.trim()
      ? item.id : typeof item.header === 'string' && item.header.trim() ? item.header : `q_${idx}`
    let id = baseId
    for (let suffix = 1; usedIds.has(id); suffix++) id = `${baseId}_${suffix}`
    usedIds.add(id)
    return {
      id,
      ...(typeof item.header === 'string' ? { header: item.header } : {}),
      question: String(item.question ?? ''),
      ...(options && options.length > 0 ? { options } : {}),
      ...(typeof item.multiSelect === 'boolean' ? { multiSelect: item.multiSelect } : {}),
    }
  })
}

function normalizeQuestionAnswers(
  questions: QuestionItem[],
  answers: Record<string, string | string[]>,
): Record<string, string> {
  const answeredIds = new Set<string>()
  return Object.fromEntries(Object.entries(answers).map(([key, value]) => {
    const question = questions.find(item => item.id === key) ?? questions.find(item => item.question === key)
    if (!question || answeredIds.has(question.id)) {
      throw new AgentSdkError('invalid_config', `Answer key does not identify a unique pending question: ${key}`)
    }
    answeredIds.add(question.id)
    return [question.question, Array.isArray(value) ? value.join(', ') : value]
  }))
}

export class SessionOwner implements AgentSession {
  readonly sessionId: string
  private readonly sessionInstanceId = randomUUID()
  private sequence = 0
  private readonly threadId: string
  private lifecycle: 'ready' | 'closed' | 'unavailable' = 'ready'
  private activeRun: ActiveRunState | null = null
  private pendingInteractions = new Map<string, InternalPendingInteraction>()
  private resolvedInteractions = new Set<string>()
  private cancelledInteractions = new Set<string>()
  private respondingInteractions = new Map<string, Promise<ResponseReceipt>>()
  private domainKnowledge?: DomainKnowledgeStatus
  private skills?: SkillsStatus
  private lastResult?: RunResult
  private persistenceState: SessionPersistenceState
  private sdkPaths: SdkStoragePaths
  private logId?: string
  private persistenceLocked = false
  private persistenceFailureMessage?: string
  private leaseKey?: string
  private leaseReleased = false
  private ephemeralArtifactsDir?: string
  private ephemeralDirKey?: string
  private ephemeralDirReleased = false
  private disposePromise: Promise<void> | null = null
  private client!: AppServerClient
  private runtimeExitSettlingPromise: Promise<void> | null = null
  private startupSettled = false
  private permissionMode: SessionPermissionMode

  private constructor(
    private readonly options: SessionOptions,
    sessionId: string,
    persistenceMode: SessionPersistenceMode,
    permissionMode: SessionPermissionMode,
    sdkPaths: SdkStoragePaths,
    leaseKey?: string,
    ephemeralArtifactsDir?: string,
    private readonly cancelSettleTimeoutMs = DEFAULT_CANCEL_SETTLE_TIMEOUT_MS,
  ) {
    this.sessionId = sessionId
    this.threadId = this.sessionId
    this.permissionMode = permissionMode
    this.sdkPaths = sdkPaths
    this.persistenceState = {
      mode: persistenceMode,
      restored: false,
      restoredMessageCount: 0,
    }
    this.leaseKey = leaseKey
    this.ephemeralArtifactsDir = ephemeralArtifactsDir
    if (ephemeralArtifactsDir) {
      this.ephemeralDirKey = normalizePathKey(ephemeralArtifactsDir)
      activeEphemeralDirs.set(this.ephemeralDirKey, (activeEphemeralDirs.get(this.ephemeralDirKey) ?? 0) + 1)
    }
  }

  static async create(
    options: SessionOptions,
    internalDeps?: InternalSdkDeps,
  ): Promise<SessionOwner> {
    return this.start(options, internalDeps, (owner) => owner)
  }

  static async resume(
    options: ResumeAgentSessionOptions,
    internalDeps?: InternalSdkDeps,
  ): Promise<ResumedAgentSession> {
    const { sessionOptions, limitTurns } = normalizeResumeOptions(options)
    return this.start(sessionOptions, internalDeps, (owner) => {
      if (!owner.logId) {
        throw new AgentSdkError('protocol_mismatch', 'Runtime did not identify the restored journal')
      }
      const page = readAccountSessionMessages(owner.sdkPaths, owner.sessionId, limitTurns, {
        expectedLogId: owner.logId,
      })
      return { session: owner, ...page }
    })
  }

  private static async start<Result>(
    options: SessionOptions,
    internalDeps: InternalSdkDeps | undefined,
    finishStartup: (owner: SessionOwner) => Result,
  ): Promise<Result> {
    const {
      persistenceMode, permissionMode, sessionId: requestedId, accountKey,
      model: normalizedModel, workspaceRoot, domainKnowledgeDir, skillsDirs,
    } = validateSessionOptions(options, internalDeps?.homeDir)
    const sessionId = requestedId ?? randomUUID()
    const runtimePath = resolveRuntimePath(internalDeps?.runtimePath)
    const ripgrepPath = internalDeps?.ripgrepPath
      ? validateExecutableFile(internalDeps.ripgrepPath, 'ripgrepPath')
      : undefined

    const homeErrorCode = persistenceMode === 'disabled' ? 'invalid_config' : 'session_recovery_failed'
    const realHomeDir = inspectHomeDirReadOnly(internalDeps?.homeDir, false, homeErrorCode)
    if (!realHomeDir) {
      throw new AgentSdkError(homeErrorCode, 'SDK home directory does not exist')
    }
    const sdkPaths = deriveSdkStoragePathsFromAccountKey(realHomeDir, accountKey)

    const leaseKey = persistenceMode !== 'disabled'
      ? makeLeaseKey(sdkPaths.realHomeDir, sdkPaths.accountKey, sessionId)
      : undefined
    const pendingCleanup = leaseKey ? pendingPersistedCleanups.get(leaseKey) : undefined
    if (pendingCleanup) await finishPendingCleanup(pendingCleanup)
    if (leaseKey && (activePersistedSessions.has(leaseKey) || activeDeleteSessions.has(leaseKey))) {
      throw new AgentSdkError('session_busy', `Another active session or delete already holds persisted session "${sessionId}"`)
    }

    let persistedPlan:
      | {
          projectKey: string
          journalFile: string
          lockFile: string
          artifactsDir: string
        }
      | undefined

    if (persistenceMode !== 'disabled') {
      const plan = resolvePersistedOpenPlan(sdkPaths, sessionId, workspaceRoot, persistenceMode)
      persistedPlan = {
        projectKey: plan.projectKey,
        journalFile: plan.journalFile,
        lockFile: plan.lockFile,
        artifactsDir: plan.artifactsDir,
      }
    }

    const outputDir = options.outputDir ? prepareOutputDirectory(options.outputDir, true) : undefined

    if (persistenceMode !== 'disabled') {
      ensureSdkDirectoryChain(sdkPaths.realHomeDir, sdkPaths.runtimeConfigSegments, 'session_recovery_failed')
      ensureSdkDirectoryChain(sdkPaths.realHomeDir, sdkPaths.locksDirSegments, 'session_recovery_failed')
    } else {
      ensureSdkDirectoryChain(sdkPaths.realHomeDir, sdkPaths.runtimeConfigSegments, 'invalid_config')
      ensureSdkDirectoryChain(sdkPaths.realHomeDir, sdkPaths.tmpDirSegments, 'invalid_config')
    }

    if (leaseKey) {
      if (activePersistedSessions.has(leaseKey) || activeDeleteSessions.has(leaseKey)) {
        throw new AgentSdkError('session_busy', `Another active session or delete already holds persisted session "${sessionId}"`)
      }
      activePersistedSessions.add(leaseKey)
    }

    let ephemeralArtifactsDir: string | undefined
    if (persistenceMode === 'disabled') {
      try {
        const defaultLeaf = formatEphemeralArtifactsLeaf(sessionId)
        const defaultEphemeralPath = getSessionEphemeralArtifactsPath(sdkPaths, sessionId)
        const needsInstanceSuffix = activeEphemeralDirs.has(normalizePathKey(defaultEphemeralPath))
        const ephemeralInstanceId = needsInstanceSuffix ? randomUUID().replace(/-/g, '').slice(0, 12) : undefined
        const ephemeralLeaf = ephemeralInstanceId ? formatEphemeralArtifactsLeaf(sessionId, ephemeralInstanceId) : defaultLeaf
        inspectRelativeChainReadOnly(
          sdkPaths.realHomeDir,
          [...sdkPaths.tmpDirSegments, ephemeralLeaf],
          'dir',
          'invalid_config',
        )
        ephemeralArtifactsDir = getSessionEphemeralArtifactsPath(sdkPaths, sessionId, ephemeralInstanceId)
      } catch (err) {
        if (leaseKey) activePersistedSessions.delete(leaseKey)
        if (err instanceof AgentSdkError) throw err
        throw new AgentSdkError('invalid_config', `Invalid temporary artifacts directory: ${errorMessage(err)}`, err)
      }
    }

    let owner: SessionOwner
    try {
      owner = new SessionOwner(
        {
          ...options,
          workspaceRoot,
          outputDir,
          domainKnowledgeDir,
          ...(skillsDirs ? { skillsDirs } : {}),
          sessionId,
          persistence: persistenceMode,
          permissionMode,
          model: normalizedModel,
        },
        sessionId,
        persistenceMode,
        permissionMode,
        sdkPaths,
        leaseKey,
        ephemeralArtifactsDir,
        internalDeps?.cancelSettleTimeoutMs,
      )
    } catch (err) {
      if (leaseKey) activePersistedSessions.delete(leaseKey)
      if (err instanceof AgentSdkError) throw err
      throw new AgentSdkError('invalid_config', `Failed to initialize session state: ${errorMessage(err)}`, err)
    }

    let client: AppServerClient | undefined
    let result: Result
    try {
      const env = buildIsolatedRuntimeEnv({
        runtimeConfigDir: sdkPaths.runtimeConfigDir,
        sdkHomeDir: sdkPaths.realHomeDir,
        accountKey: sdkPaths.accountKey,
        ripgrepPath,
        model: normalizedModel,
      })

      client = new AppServerClient({
        runtimePath,
        cwd: workspaceRoot,
        env,
        apiKeyForRedaction: normalizedModel.apiKey,
        requireSkillsCapability: Boolean(skillsDirs && skillsDirs.length > 0),
        onEvent: (threadId, event) => owner.handleServerEvent(threadId, event),
        onExit: (info) => owner.handleRuntimeExit(info),
        onDiagnostic: (level, message) => owner.emitDiagnostic(level, message),
        onProtocolError: (message) => owner.handleProtocolError(message),
      })
      owner.client = client

      await client.start()
      const started = await client.startThread({
        cwd: workspaceRoot,
        threadId: owner.threadId,
        sessionId: owner.sessionId,
        model: normalizedModel.model,
        modelConfig: normalizedModel,
        permissionMode,
        instructions: owner.options.instructions,
        domainKnowledgeDir,
        ...(skillsDirs ? { skillsDirs } : {}),
        outputDir,
        persistenceMode,
        ...(sdkPaths.accountKey ? { accountKey: sdkPaths.accountKey } : {}),
        ...(persistedPlan
          ? {
              projectKey: persistedPlan.projectKey,
              journalFile: persistedPlan.journalFile,
              lockFile: persistedPlan.lockFile,
              artifactsDir: persistedPlan.artifactsDir,
            }
          : {
              artifactsDir: ephemeralArtifactsDir,
            }),
        disablePersistence: persistenceMode === 'disabled',
        allowedTools: skillsDirs ? [...SDK_ALL_ALLOWED_TOOLS] : [...SDK_ALLOWED_TOOLS],
      })
      if (started.threadId !== owner.threadId || owner.lifecycle !== 'ready') {
        throw new AgentSdkError('protocol_mismatch', 'Runtime returned an unexpected thread identity or exited during startup')
      }
      if (persistenceMode !== 'disabled' && !started.logId) {
        throw new AgentSdkError('protocol_mismatch', 'Runtime did not confirm session logId for persisted session')
      }
      if (persistenceMode === 'resume_only' && started.restored !== true) {
        throw new AgentSdkError('session_recovery_failed', `Runtime did not confirm restoration for session "${owner.sessionId}"`)
      }
      owner.logId = started.logId
      owner.persistenceState = {
        mode: persistenceMode,
        restored: started.restored ?? false,
        restoredMessageCount: started.restoredMessageCount ?? 0,
      }
      const effectivePermissionMode = started.permissionMode ?? permissionMode
      owner.permissionMode = effectivePermissionMode
      result = finishStartup(owner)
      owner.startupSettled = true
    } catch (err) {
      owner.lifecycle = 'closed'
      if (client) {
        try {
          await owner.reclaimRuntime()
        } catch (cleanupError) {
          throw new SessionStartupCleanupError(owner, err, cleanupError, normalizedModel.apiKey)
        }
      }
      owner.releaseResources()
      if (err instanceof AgentSdkError) throw err
      throw new AgentSdkError('runtime_unavailable', `Failed to start runtime thread: ${errorMessage(err)}`, err)
    }

    const downgradeWarning = owner.permissionMode !== permissionMode
      ? `Runtime downgraded permissionMode from "${permissionMode}" to "${owner.permissionMode}"`
      : undefined
    const readyTimer = setTimeout(() => {
      if (owner.lifecycle === 'ready') {
        owner.emit({
          type: 'session.state',
          sessionId: owner.sessionId,
          timestamp: Date.now(),
          state: 'ready',
        })
        if (downgradeWarning) {
          owner.emitDiagnostic('warn', downgradeWarning)
        }
      }
    }, 0)
    readyTimer.unref?.()

    return result
  }

  async send(input: RunInput): Promise<{ runId: string }> {
    return this.startRun(input)
  }

  async run(input: RunInput): Promise<RunResult> {
    let resolveResult!: (result: RunResult) => void
    const result = new Promise<RunResult>(resolve => { resolveResult = resolve })
    await this.startRun(input, resolveResult)
    return result
  }

  private startRun(input: RunInput, resolveResult?: (result: RunResult) => void): Promise<{ runId: string }> {
    if (this.lifecycle === 'closed') {
      throw new AgentSdkError('session_closed', 'Session is closed')
    }
    if (this.lifecycle === 'unavailable') {
      throw new AgentSdkError('runtime_crashed', 'Runtime is unavailable')
    }
    if (this.persistenceLocked) {
      throw new AgentSdkError(
        'session_persistence_failed',
        this.persistenceFailureMessage ?? 'Session persistence has failed; close and resume this session',
      )
    }
    if (this.activeRun !== null) {
      throw new AgentSdkError('session_busy', 'Another run is currently active')
    }
    const text = input?.text
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new AgentSdkError('invalid_config', 'send({ text }) requires a non-empty string')
    }
    const skillInvocation = validateSkillInvocationInput(input?.skill)
    if (skillInvocation && (!this.options.skillsDirs || this.options.skillsDirs.length === 0)) {
      throw new AgentSdkError(
        'invalid_config',
        `Explicit skill invocation ("${skillInvocation.name}") requires SessionOptions.skillsDirs`,
      )
    }

    const runId = randomUUID()
    const requiresAdmission = this.persistenceState.mode !== 'disabled'
    let settleResolve!: () => void
    const settledPromise = new Promise<void>((resolve) => {
      settleResolve = resolve
    })

    let resolveAdmission!: (result: { runId: string }) => void
    let rejectAdmission!: (err: Error) => void
    const admissionPromise = requiresAdmission
      ? new Promise<{ runId: string }>((resolve, reject) => {
          resolveAdmission = resolve
          rejectAdmission = reject
        })
      : Promise.resolve({ runId })

    let admittedDoneResolve: (() => void) | undefined
    const admittedDonePromise = requiresAdmission
      ? new Promise<void>((resolve) => {
          admittedDoneResolve = resolve
        })
      : Promise.resolve()

    const run: ActiveRunState = {
      runId,
      userMessage: { messageId: runId, text: scrubApiKey(text, this.options.model.apiKey) },
      admitted: false,
      status: 'running',
      activeTools: new Map(),
      compacting: false,
      accumulatedTextByMessage: new Map(),
      lastCompletedMessageText: '',
      candidateFiles: [],
      referenceFiles: [],
      referenceFilesSet: new Set(),
      invokedSkills: [],
      invokedSkillsSet: new Set(),
      inputTokens: 0,
      outputTokens: 0,
      estimatedContextTokens: 0,
      resolveAdmission,
      rejectAdmission,
      admittedDoneResolve,
      admittedDonePromise,
      settleResolve,
      settledPromise,
      resolveResult,
    }
    this.activeRun = run

    if (!requiresAdmission) {
      this.markRunAdmitted(run)
      if (this.lifecycle !== 'ready') return admissionPromise
    }

    // A terminal frame may precede the RPC drain. Do not release the run until
    // the runtime confirms it has finished processing the turn.
    void this.client
      .sendTurn({
        threadId: this.threadId,
        text,
        messageId: runId,
        ...(skillInvocation
          ? {
              skill: skillInvocation.name,
              ...(skillInvocation.args !== undefined ? { skillArgs: skillInvocation.args } : {}),
            }
          : {}),
      })
      .then(() => {
        if (this.activeRun !== run) return
        if (!run.admitted) {
          this.activeRun = null
          run.settleResolve()
          const err = new AgentSdkError('protocol_mismatch', 'turn/send acknowledged without turn_accepted notification')
          run.rejectAdmission?.(err)
          this.handleProtocolError(err.message)
          return
        }
        const finished = run.turnFinished
        if (finished) {
          this.finalizeActiveRun(this.outcomeFromTurnFinished(finished, run.lastErrorMessage))
          return
        }
        const outcome = run.outcome
        if (!outcome) {
          this.handleProtocolError('turn/send completed without a terminal result')
          return
        }
        this.finalizeActiveRun(run.status === 'cancelling' && outcome.status === 'completed'
          ? { status: 'cancelled' } : outcome)
      })
      .catch(async (err) => {
        if (this.activeRun !== run) return
        const rawCode = err instanceof AgentSdkError ? err.code : mapRuntimeErrorCode(undefined, errorMessage(err))
        if (rawCode === 'protocol_mismatch') {
          if (!run.admitted) {
            this.activeRun = null
            run.settleResolve()
            run.rejectAdmission?.(err instanceof Error ? err : new AgentSdkError('protocol_mismatch', errorMessage(err)))
          }
          this.handleProtocolError(errorMessage(err))
          return
        }
        if (
          (rawCode === 'runtime_crashed' || rawCode === 'session_closed') &&
          (this.runtimeExitSettlingPromise !== null || this.client.hasTransportTerminated)
        ) {
          await this.client.waitForSettledExit()
          if (this.runtimeExitSettlingPromise) {
            await this.runtimeExitSettlingPromise
          }
          if (this.activeRun !== run) return
          if (requiresAdmission) {
            await this.reconcilePersistedRunAfterTransportLoss(run, scrubApiKey(errorMessage(err), this.options.model.apiKey))
            return
          }
        }
        if (!run.admitted) {
          this.activeRun = null
          run.admittedDoneResolve?.()
          run.settleResolve()
          if (rawCode === 'session_persistence_failed') {
            this.persistenceLocked = true
            this.persistenceFailureMessage = scrubApiKey(errorMessage(err), this.options.model.apiKey)
          }
          run.rejectAdmission?.(
            err instanceof AgentSdkError
              ? err
              : new AgentSdkError(rawCode, scrubApiKey(errorMessage(err), this.options.model.apiKey)),
          )
          return
        }
        if (run.turnFinished) {
          this.finalizeActiveRun(this.outcomeFromTurnFinished(run.turnFinished, scrubApiKey(errorMessage(err), this.options.model.apiKey)))
          return
        }
        this.finalizeActiveRun({
          status: rawCode === 'runtime_crashed' ? 'interrupted' : 'failed',
          error: {
            code: rawCode,
            message: scrubApiKey(errorMessage(err), this.options.model.apiKey),
          },
        })
      })

    return admissionPromise
  }

  getState(): SessionState {
    const run = this.activeRun
    const pendingInteractions: PendingInteraction[] = []
    if (run) {
      for (const entry of this.pendingInteractions.values()) {
        if (entry.interaction.runId === run.runId) pendingInteractions.push(entry.interaction)
      }
    }
    const pendingInteraction = pendingInteractions[0]

    return structuredClone({
      sessionId: this.sessionId,
      sessionInstanceId: this.sessionInstanceId,
      sequence: this.sequence,
      lifecycle: this.lifecycle,
      permissionMode: this.permissionMode,
      activeRun: run
        ? {
            runId: run.runId,
            status: run.status,
            ...(run.admitted ? { userMessage: run.userMessage } : {}),
            assistantMessages: Array.from(run.accumulatedTextByMessage, ([messageId, text]) => ({ messageId, text })),
            activeTools: Array.from(run.activeTools.values()),
            ...(pendingInteraction ? { pendingInteraction } : {}),
            pendingInteractions,
            invokedSkills: [...run.invokedSkills],
            compacting: run.compacting,
          }
        : null,
      persistence: { ...this.persistenceState },
      ...(this.domainKnowledge ? { domainKnowledge: { ...this.domainKnowledge } } : {}),
      ...(this.skills ? { skills: this.skills } : {}),
      ...(this.lastResult ? { lastResult: { ...this.lastResult } } : {}),
    })
  }

  async respond(input: InteractionResponse): Promise<ResponseReceipt> {
    if (!input || typeof input.interactionId !== 'string' || !input.interactionId) {
      throw new AgentSdkError('invalid_config', 'respond requires a non-empty interactionId')
    }
    const id = input.interactionId
    if (this.cancelledInteractions.has(id)) {
      return { interactionId: id, status: 'expired' }
    }
    if (this.resolvedInteractions.has(id)) {
      return { interactionId: id, status: 'duplicate' }
    }
    const pending = this.pendingInteractions.get(id)
    if (!pending) {
      return { interactionId: id, status: 'not_found' }
    }
    if (pending.interaction.kind !== input.kind) {
      throw new AgentSdkError(
        'invalid_config',
        `Interaction ${id} expects kind "${pending.interaction.kind}", got "${input.kind}"`,
      )
    }
    if (input.kind === 'approval' && input.decision !== 'allow' && input.decision !== 'deny') {
      throw new AgentSdkError('invalid_config', 'approval decision must be allow or deny')
    }
    if (input.kind === 'question' && (!input.answers || typeof input.answers !== 'object' || Array.isArray(input.answers) ||
        Object.values(input.answers).some(value => typeof value !== 'string' && (!Array.isArray(value) || value.some(item => typeof item !== 'string'))))) {
      throw new AgentSdkError('invalid_config', 'question answers must map IDs to strings or string arrays')
    }
    const existing = this.respondingInteractions.get(id)
    if (existing) {
      const receipt = await existing
      return receipt.status === 'applied' ? { interactionId: id, status: 'duplicate' } : receipt
    }
    const questionAnswers = input.kind === 'question' && pending.interaction.kind === 'question'
      ? normalizeQuestionAnswers(pending.interaction.questions, input.answers) : undefined
    const delivery = this.deliverResponse(structuredClone(input), pending, questionAnswers)
    this.respondingInteractions.set(id, delivery)
    try {
      return await delivery
    } finally {
      this.respondingInteractions.delete(id)
    }
  }

  private async deliverResponse(input: InteractionResponse, pending: InternalPendingInteraction, questionAnswers?: Record<string, string>): Promise<ResponseReceipt> {
    const id = input.interactionId

    const decision = input.kind === 'question' ? 'allow' : input.decision
    const updatedInput =
      input.kind === 'question'
        ? { ...pending.rawInput, answers: questionAnswers }
        : undefined

    try {
      const accepted = await this.client.respondPermission({
        threadId: this.threadId,
        requestId: id,
        decision,
        ...(updatedInput ? { updatedInput } : {}),
      })
      if (!accepted) throw new AgentSdkError('protocol_mismatch', `Runtime did not accept permission response ${id}`)
    } catch (err) {
      if (this.cancelledInteractions.has(id)) return { interactionId: id, status: 'expired' }
      throw err
    }

    if (this.pendingInteractions.get(id) !== pending || this.activeRun?.runId !== pending.interaction.runId || this.lifecycle !== 'ready') {
      return { interactionId: id, status: 'expired' }
    }
    this.pendingInteractions.delete(id)
    this.resolvedInteractions.add(id)

    if (this.activeRun && this.activeRun.runId === pending.interaction.runId && this.pendingInteractions.size === 0) {
      if (this.activeRun.status !== 'cancelling') {
        this.activeRun.status = 'running'
      }
    }

    this.emit({
      type: 'interaction.resolved',
      sessionId: this.sessionId,
      runId: pending.interaction.runId,
      timestamp: Date.now(),
      interactionId: id,
      resolution: 'responded',
      ...(input.kind === 'approval' && input.reason ? { reason: input.reason } : {}),
    })

    return { interactionId: id, status: 'applied' }
  }

  async cancel(): Promise<{ confirmed: boolean }> {
    const run = this.activeRun
    if (!run || this.lifecycle !== 'ready') {
      return { confirmed: true }
    }
    if (run.cancelPromise) return run.cancelPromise
    const admittedWhenCancelled = run.admitted
    run.status = 'cancelling'
    run.cancelRequested = true
    run.cancelPromise = Promise.resolve().then(() => this.cancelRun(run, admittedWhenCancelled))
    if (admittedWhenCancelled) {
      this.expireInteractions(run.runId, 'run_cancelled')
    }
    return run.cancelPromise
  }

  private async cancelRun(run: ActiveRunState, admittedWhenCancelled: boolean): Promise<{ confirmed: boolean }> {
    const deadline = Date.now() + this.cancelSettleTimeoutMs
    if (this.activeRun !== run) return { confirmed: true }
    if (!run.admitted) {
      await Promise.race([run.admittedDonePromise ?? Promise.resolve(), run.settledPromise])
      if (this.activeRun !== run || !run.admitted) {
        return { confirmed: true }
      }
    }
    if (admittedWhenCancelled) {
      this.emit({
        type: 'run.state',
        sessionId: this.sessionId,
        runId: run.runId,
        timestamp: Date.now(),
        status: 'cancelling',
      })
    }
    await Promise.race([
      this.client.interruptTurn(this.threadId, run.runId, Math.min(5000, this.cancelSettleTimeoutMs)).catch(() => false),
      run.settledPromise,
    ])
    if (this.activeRun !== run) return { confirmed: true }
    return { confirmed: await waitWithTimeout(run.settledPromise, Math.max(0, deadline - Date.now())) }
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.lifecycle = 'closed'
    const pending = Promise.resolve().then(() => this.doDispose()).catch((err) => {
      if (this.disposePromise === pending) {
        this.disposePromise = null
      }
      throw err
    })
    this.disposePromise = pending
    return pending
  }

  private async doDispose(): Promise<void> {
    if (this.runtimeExitSettlingPromise) {
      await this.runtimeExitSettlingPromise.catch(() => {})
    }

    if (this.activeRun) {
      const run = this.activeRun
      this.expireInteractions(run.runId, 'session_disposed')
      if (!run.admitted) {
        this.activeRun = null
        run.admittedDoneResolve?.()
        run.settleResolve()
        run.rejectAdmission?.(new AgentSdkError('session_closed', 'Session disposed before turn admission'))
      } else {
        this.finalizeActiveRun({
          status: 'interrupted',
          error: {
            code: 'session_closed',
            message: 'Session disposed while run was active',
          },
        })
      }
    }

    try {
      await this.client.stopThread(this.threadId, 1_500)
    } catch {
      /* best-effort before process shutdown */
    }
    await this.reclaimRuntime()
    this.releaseResources()

    this.emit({
      type: 'session.state',
      sessionId: this.sessionId,
      timestamp: Date.now(),
      state: 'closed',
    })
  }

  private markRunAdmitted(run: ActiveRunState): void {
    if (run.admitted) return
    const cancelledBeforeAdmission = run.cancelRequested
    run.admitted = true
    this.emit({
      type: 'run.state',
      sessionId: this.sessionId,
      runId: run.runId,
      timestamp: Date.now(),
      status: 'started',
      userMessage: run.userMessage,
    })
    run.resolveAdmission?.({ runId: run.runId })
    if (cancelledBeforeAdmission) {
      this.expireInteractions(run.runId, 'run_cancelled')
      this.emit({
        type: 'run.state',
        sessionId: this.sessionId,
        runId: run.runId,
        timestamp: Date.now(),
        status: 'cancelling',
      })
    }
    run.admittedDoneResolve?.()
  }

  private outcomeFromTurnFinished(
    finished: TurnFinishedSnapshot,
    fallbackErrorMessage?: string,
  ): { status: RunResult['status']; error?: { code: AgentErrorCode; message: string } } {
    if (finished.status === 'completed' || finished.status === 'cancelled') {
      return { status: finished.status }
    }
    const detail = finished.errorMessage ?? fallbackErrorMessage ?? `Run ${finished.status}`
    return {
      status: finished.status,
      error: {
        code: finished.status === 'interrupted' && !finished.errorCode
          ? 'runtime_crashed'
          : mapRuntimeErrorCode(finished.errorCode, detail),
        message: scrubApiKey(detail, this.options.model.apiKey),
      },
    }
  }

  private handleServerEvent(threadId: string, event: ServerEvent): void {
    if (threadId !== this.threadId || this.lifecycle !== 'ready') return
    const run = this.activeRun

    switch (event.type) {
      case 'system_init':
        break

      case 'turn_accepted': {
        if (!run || event.runId !== run.runId) break
        if (this.logId && event.logId !== this.logId) {
          this.handleProtocolError(`turn_accepted logId mismatch: expected ${this.logId}, got ${event.logId}`)
          break
        }
        this.markRunAdmitted(run)
        break
      }

      case 'turn_finished': {
        if (!run || event.runId !== run.runId) break
        run.turnFinished = {
          runId: event.runId,
          status: event.status,
          errorCode: event.errorCode,
          errorMessage: event.errorMessage,
          persistenceFailed: event.persistenceFailed,
          persistenceError: event.persistenceError,
        }
        if (event.persistenceFailed) {
          this.persistenceLocked = true
          const msg = scrubApiKey(
            event.persistenceError ?? 'Session journal write or fsync failed; subsequent turns blocked',
            this.options.model.apiKey,
          )
          this.persistenceFailureMessage = msg
          this.emitDiagnostic('error', msg, 'session_persistence_failed')
        }
        break
      }

      case 'partial_assistant_text': {
        if (!run) break
        const prev = run.accumulatedTextByMessage.get(event.messageId) ?? ''
        run.accumulatedTextByMessage.set(event.messageId, prev + event.delta)
        this.emit({
          type: 'message.delta',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          messageId: event.messageId,
          delta: event.delta,
        })
        break
      }

      case 'assistant_text': {
        if (!run) break
        run.lastCompletedMessageText = event.text
        run.accumulatedTextByMessage.set(event.messageId, event.text)
        this.emit({
          type: 'message.completed',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          messageId: event.messageId,
          text: event.text,
        })
        break
      }

      case 'tool_use': {
        if (!run) break
        run.activeTools.set(event.toolUseId, {
          toolUseId: event.toolUseId,
          toolName: event.name,
          input: event.input,
          progressPreview: '',
        })
        this.emit({
          type: 'tool.started',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          toolUseId: event.toolUseId,
          toolName: event.name,
          input: event.input,
        })
        break
      }

      case 'tool_progress': {
        if (!run) break
        const tool = run.activeTools.get(event.toolUseId)
        if (tool) tool.progressPreview = (tool.progressPreview + event.chunk).slice(-TOOL_PREVIEW_LENGTH)
        this.emit({
          type: 'tool.progress',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          toolUseId: event.toolUseId,
          toolName: event.toolName ?? tool?.toolName ?? 'unknown',
          outputDelta: event.chunk,
        })
        break
      }

      case 'tool_result': {
        if (!run) break
        const info = run.activeTools.get(event.toolUseId)
        run.activeTools.delete(event.toolUseId)
        this.emit({
          type: 'tool.completed',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          toolUseId: event.toolUseId,
          toolName: info?.toolName ?? 'unknown',
          isError: event.isError,
          outputPreview: event.result.slice(0, TOOL_PREVIEW_LENGTH),
        })
        break
      }

      case 'permission_request': {
        if (!run) break
        const isQuestion = event.toolName === 'AskUserQuestion'
        const interaction: PendingInteraction = isQuestion
          ? {
              interactionId: event.requestId,
              runId: run.runId,
              kind: 'question',
              questions: parseQuestionItems(event.input),
            }
          : {
              interactionId: event.requestId,
              runId: run.runId,
              kind: 'approval',
              toolName: event.toolName,
              toolUseId: event.toolUseId,
              input: event.input,
              ...(event.reason ? { reason: event.reason } : {}),
            }

        this.pendingInteractions.set(event.requestId, {
          interaction,
          rawInput: event.input,
        })
        if (run.status === 'cancelling') {
          this.expireInteractions(run.runId, 'run_cancelled')
          break
        }
        run.status = isQuestion ? 'waiting_input' : 'waiting_approval'

        this.emit({
          type: 'run.state',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          status: run.status,
        })
        if (this.lifecycle !== 'ready' || this.activeRun !== run || this.pendingInteractions.get(event.requestId)?.interaction !== interaction) break
        this.emit({
          type: 'interaction.requested',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          interaction,
        })
        break
      }

      case 'permission_cancel': {
        const entry = this.pendingInteractions.get(event.requestId)
        if (!entry) break
        this.pendingInteractions.delete(event.requestId)
        this.cancelledInteractions.add(event.requestId)
        if (run && run.runId === entry.interaction.runId && this.pendingInteractions.size === 0 && run.status !== 'cancelling') {
          run.status = 'running'
        }
        this.emit({
          type: 'interaction.resolved',
          sessionId: this.sessionId,
          runId: entry.interaction.runId,
          timestamp: Date.now(),
          interactionId: event.requestId,
          resolution: 'cancelled',
          reason: event.reason,
        })
        break
      }

      case 'domain_knowledge_status': {
        if (!run) break
        const status: DomainKnowledgeStatus = {
          directory: event.directory,
          status: event.status,
          entryFiles: event.entryFiles,
          totalMarkdownFiles: event.totalMarkdownFiles,
          truncated: event.truncated,
          ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
        }
        this.domainKnowledge = status
        this.emit({
          type: 'context.domain_knowledge',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          knowledge: status,
        })
        break
      }

      case 'domain_knowledge_read': {
        if (!run) break
        if (!run.referenceFilesSet.has(event.filePath)) {
          run.referenceFilesSet.add(event.filePath)
          run.referenceFiles.push(event.filePath)
        }
        break
      }

      case 'skills_status': {
        if (!run) break
        const status: SkillsStatus = {
          directories: event.directories,
          status: event.status,
          skills: event.skills,
          totalSkills: event.totalSkills,
          truncated: event.truncated,
          warnings: event.warnings,
          ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
        }
        this.skills = status
        this.emit({
          type: 'context.skills',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          skills: status,
        })
        break
      }

      case 'skill_invoked': {
        if (!run) break
        const dedupeKey = `${event.name}:${event.trigger}`
        if (!run.invokedSkillsSet.has(dedupeKey)) {
          run.invokedSkillsSet.add(dedupeKey)
          run.invokedSkills.push({
            name: event.name,
            skillDir: event.skillDir,
            skillFile: event.skillFile,
            trigger: event.trigger,
          })
        }
        break
      }

      case 'submit_result_candidate': {
        if (!run) break
        run.candidateData = event.data
        run.candidateFiles = event.files
        run.unresolvedSubmitError = undefined
        break
      }

      case 'submit_result_failed': {
        if (!run) break
        run.unresolvedSubmitError = event.reason
        break
      }

      case 'session_status': {
        if (!run) break
        const nextCompacting = event.status === 'compacting' ? true : event.status === null && event.permissionMode === undefined ? false : run.compacting
        if (nextCompacting !== run.compacting) {
          run.compacting = nextCompacting
          this.emit({
            type: 'context.compaction',
            sessionId: this.sessionId,
            runId: run.runId,
            timestamp: Date.now(),
            compacting: nextCompacting,
          })
        }
        break
      }

      case 'api_usage': {
        if (!run) break
        run.inputTokens += event.usage.inputTokens
        run.outputTokens += event.usage.outputTokens
        this.emit({
          type: 'usage.updated',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          estimatedContextTokens: run.estimatedContextTokens,
          maxContextTokens: this.options.model.maxContextTokens,
        })
        break
      }

      case 'token_usage': {
        if (!run) break
        const current = typeof event.data.current === 'number' ? event.data.current : run.estimatedContextTokens
        run.estimatedContextTokens = current
        this.emit({
          type: 'usage.updated',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          inputTokens: run.inputTokens,
          outputTokens: run.outputTokens,
          estimatedContextTokens: run.estimatedContextTokens,
          maxContextTokens: this.options.model.maxContextTokens,
        })
        break
      }

      case 'api_retry': {
        this.emitDiagnostic(
          'warn',
          `Model request retrying (attempt=${event.attempt ?? '?'}, status=${event.errorStatus ?? 'network'})`,
          event.errorStatus === 429 ? 'model_rate_limited' : undefined,
        )
        break
      }

      case 'error': {
        const mapped = mapRuntimeErrorCode(event.code, event.message)
        if (run) {
          run.lastErrorMessage = event.message
        }
        if (event.fatal && run) {
          run.outcome = {
            status: 'failed',
            error: {
              code: mapped,
              message: scrubApiKey(event.message, this.options.model.apiKey),
            },
          }
        } else {
          this.emitDiagnostic('error', scrubApiKey(event.message, this.options.model.apiKey), mapped)
        }
        break
      }

      case 'result': {
        if (!run) break
        if (run.outcome) break
        if (run.unresolvedSubmitError) {
          run.outcome = {
            status: 'failed',
            error: {
              code: 'invalid_result_submission',
              message: run.unresolvedSubmitError,
            },
          }
          break
        }
        if (event.isError) {
          const isCancelled = event.subtype === 'interrupted' || event.subtype === 'cancelled' || run.status === 'cancelling'
          const fallbackText = run.lastCompletedMessageText || Array.from(run.accumulatedTextByMessage.values()).join('')
          const errDetail =
            event.errorMessage ??
            run.lastErrorMessage ??
            (event.subtype === 'success' && fallbackText ? fallbackText : event.subtype)
          run.outcome = {
            status: isCancelled ? 'cancelled' : 'failed',
            ...(isCancelled
              ? {}
              : {
                  error: {
                    code: mapRuntimeErrorCode(event.errorCode, errDetail),
                    message: scrubApiKey(errDetail, this.options.model.apiKey),
                  },
                }),
          }
        } else if (run.status === 'cancelling') {
          run.outcome = { status: 'cancelled' }
        } else {
          run.outcome = { status: 'completed' }
        }
        break
      }
    }
  }

  private handleRuntimeExit(info: { code: number | null; signal: NodeJS.Signals | null; stderrTail: string }): void {
    if (this.lifecycle === 'closed' || this.runtimeExitSettlingPromise) return
    this.lifecycle = 'unavailable'
    const errMsg = `Runtime process exited unexpectedly (code=${String(info.code)}, signal=${String(info.signal)})`
    this.runtimeExitSettlingPromise = this.settleRuntimeExit(errMsg)
  }

  private async settleRuntimeExit(errMsg: string): Promise<void> {
    let reclaimed = false
    try {
      await this.reclaimRuntime()
      reclaimed = true
    } catch (err) {
      this.emitDiagnostic('error', `Runtime exit cleanup failed: ${errorMessage(err)}`)
    }

    const run = this.activeRun
    if (run) {
      this.expireInteractions(run.runId, 'runtime_crashed')
      if (this.persistenceState.mode !== 'disabled') {
        await this.reconcilePersistedRunAfterTransportLoss(run, errMsg)
      } else {
        this.finalizeActiveRun({
          status: 'interrupted',
          error: {
            code: 'runtime_crashed',
            message: errMsg,
          },
        })
      }
    }

    if (reclaimed) this.releaseResources()

    if (this.lifecycle === 'unavailable' && this.startupSettled) {
      this.emit({
        type: 'session.state',
        sessionId: this.sessionId,
        timestamp: Date.now(),
        state: 'unavailable',
        error: {
          code: 'runtime_crashed',
          message: errMsg,
        },
      })
    }
  }

  private async reconcilePersistedRunAfterTransportLoss(run: ActiveRunState, errMsg: string): Promise<void> {
    if (this.activeRun !== run) return

    if (run.turnFinished) {
      this.markRunAdmitted(run)
      this.finalizeActiveRun(this.outcomeFromTurnFinished(run.turnFinished, errMsg))
      return
    }

    const inspected = this.logId
      ? inspectJournalRunForRecovery(this.sdkPaths, this.sessionId, this.logId, run.runId)
      : { foundJournal: false, matchingLog: false, hasTurnStarted: false }

    if (!run.admitted && !inspected.hasTurnStarted) {
      this.activeRun = null
      run.admittedDoneResolve?.()
      run.settleResolve()
      run.rejectAdmission?.(new AgentSdkError('runtime_crashed', errMsg))
      return
    }

    this.markRunAdmitted(run)
    const status = inspected.turnFinishedStatus ?? 'interrupted'
    if (status === 'completed' || status === 'cancelled') {
      this.finalizeActiveRun({ status })
      return
    }
    const detail = inspected.errorMessage ?? errMsg
    this.finalizeActiveRun({
      status,
      error: {
        code: status === 'interrupted' && !inspected.errorCode
          ? 'runtime_crashed'
          : mapRuntimeErrorCode(inspected.errorCode, detail),
        message: scrubApiKey(detail, this.options.model.apiKey),
      },
    })
  }

  private finalizeActiveRun(outcome: {
    status: RunResult['status']
    error?: { code: AgentErrorCode; message: string }
  }): void {
    const run = this.activeRun
    if (!run) return

    const fallbackDeltaText = Array.from(run.accumulatedTextByMessage.values()).join('')
    const text = run.lastCompletedMessageText || fallbackDeltaText

    const result: RunResult = {
      runId: run.runId,
      status: outcome.status,
      text,
      ...(run.candidateData !== undefined ? { data: run.candidateData } : {}),
      files: outcome.status === 'completed' ? run.candidateFiles : [],
      referenceFiles: [...run.referenceFiles],
      invokedSkills: [...run.invokedSkills],
      ...(outcome.error ? { error: outcome.error } : {}),
    }

    // Interaction callbacks still belong to this run. Accept new work at its terminal event.
    this.expireInteractions(run.runId, 'run_ended')
    this.activeRun = null
    this.lastResult = result
    run.settleResolve()
    run.resolveResult?.(structuredClone(result))

    this.emit({
      type: 'run.completed',
      sessionId: this.sessionId,
      runId: run.runId,
      timestamp: Date.now(),
      result,
    })
  }

  private expireInteractions(runId: string, reason: string): void {
    for (const [id, entry] of this.pendingInteractions) {
      if (entry.interaction.runId !== runId) continue
      this.pendingInteractions.delete(id)
      this.cancelledInteractions.add(id)
      this.emit({ type: 'interaction.resolved', sessionId: this.sessionId, runId, timestamp: Date.now(), interactionId: id, resolution: 'cancelled', reason })
    }
  }

  private handleProtocolError(message: string): void {
    if (this.lifecycle !== 'ready') return
    this.lifecycle = 'unavailable'
    const error = { code: 'protocol_mismatch' as const, message: scrubApiKey(message, this.options.model.apiKey) }
    if (this.activeRun && !this.activeRun.admitted) {
      const run = this.activeRun
      this.activeRun = null
      run.admittedDoneResolve?.()
      run.settleResolve()
      run.rejectAdmission?.(new AgentSdkError('protocol_mismatch', error.message))
    } else {
      this.finalizeActiveRun({ status: 'failed', error })
    }
    void this.finalizeUnavailableResources('Protocol cleanup failed', this.startupSettled, error)
  }

  private async finalizeUnavailableResources(
    contextLabel: string,
    emitUnavailable: boolean,
    error: { code: 'protocol_mismatch'; message: string },
  ): Promise<void> {
    try {
      await this.reclaimRuntime()
      this.releaseResources()
    } catch (err) {
      this.emitDiagnostic('error', `${contextLabel}: ${errorMessage(err)}`)
    }
    if (emitUnavailable && this.lifecycle === 'unavailable') {
      this.emit({
        type: 'session.state',
        sessionId: this.sessionId,
        timestamp: Date.now(),
        state: 'unavailable',
        error,
      })
    }
  }

  private async reclaimRuntime(): Promise<void> {
    try {
      await this.client.dispose()
    } catch (err) {
      if (this.leaseKey && !this.leaseReleased) pendingPersistedCleanups.set(this.leaseKey, this)
      throw err
    }
  }

  private releaseResources(): void {
    this.cleanupEphemeralArtifacts()
    this.releasePersistenceLease()
  }

  private releasePersistenceLease(): void {
    if (this.leaseReleased || !this.leaseKey) return
    this.leaseReleased = true
    if (pendingPersistedCleanups.get(this.leaseKey) === this) pendingPersistedCleanups.delete(this.leaseKey)
    activePersistedSessions.delete(this.leaseKey)
  }

  private cleanupEphemeralArtifacts(): void {
    if (!this.ephemeralArtifactsDir || !this.ephemeralDirKey || this.ephemeralDirReleased) return
    this.ephemeralDirReleased = true
    const nextCount = (activeEphemeralDirs.get(this.ephemeralDirKey) ?? 1) - 1
    if (nextCount > 0) {
      activeEphemeralDirs.set(this.ephemeralDirKey, nextCount)
      return
    }
    activeEphemeralDirs.delete(this.ephemeralDirKey)
    try {
      const lst = lstatSync(this.ephemeralArtifactsDir)
      if (!lst.isSymbolicLink()) {
        rmSync(this.ephemeralArtifactsDir, { recursive: true, force: true })
      }
    } catch {
      /* ignore missing or already-removed ephemeral artifacts */
    }
  }

  private emitDiagnostic(level: 'info' | 'warn' | 'error', message: string, code?: AgentErrorCode): void {
    this.emit({
      type: 'diagnostic',
      sessionId: this.sessionId,
      ...(this.activeRun ? { runId: this.activeRun.runId } : {}),
      timestamp: Date.now(),
      level,
      ...(code ? { code } : {}),
      message: scrubApiKey(message, this.options.model.apiKey),
    })
  }

  private emit(event: EventPayload): void {
    const sequence = ++this.sequence
    try {
      this.options.onEvent(structuredClone({ ...event, sessionInstanceId: this.sessionInstanceId, sequence }))
    } catch (err) {
      // Isolate host callback failures; never interrupt agent execution.
      try {
        console.error('[loom-agent-sdk] onEvent callback threw:', scrubApiKey(errorMessage(err), this.options.model.apiKey))
      } catch {
        /* ignore */
      }
    }
  }
}

async function waitWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  if (timeoutMs <= 0) {
    return false
  }
  return new Promise<boolean>((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      resolve(false)
    }, timeoutMs)
    timer.unref?.()
    promise.then(
      () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(true)
      },
      () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(true)
      },
    )
  })
}
