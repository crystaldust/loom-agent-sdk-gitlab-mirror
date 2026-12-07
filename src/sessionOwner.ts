import { randomUUID } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { AppServerClient, emitStartupProgress, throwIfStartupAborted } from './appServerClient.js'
import { buildIsolatedRuntimeEnv, buildMaintenanceRuntimeEnv, normalizeBaseUrl } from './env.js'
import { AgentSdkError, errorMessage, mapRuntimeErrorCode, scrubApiKey, scrubDetailsRecord, scrubToolOutput, ToolOutputRedactor } from './errors.js'
import {
  deriveSdkStoragePathsFromAccountKey,
  ensureSdkDirectoryChain,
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
import { isWorkspaceBindingInScope } from './container/workspaceBinding.js'
import {
  DEFAULT_CANCEL_SETTLE_TIMEOUT_MS,
  DEFAULT_SESSION_RESUME_TIMEOUT_MS,
  DEFAULT_TERMINAL_ACK_TIMEOUT_MS,
  DEFAULT_THREAD_START_TIMEOUT_MS,
  DEFAULT_TURN_ADMISSION_TIMEOUT_MS,
  DEFAULT_TURN_INTERRUPT_TIMEOUT_MS,
  ModelConfigSchema,
  getSdkAllowedTools,
  SDK_SERVER_CAPABILITY_WEB_TOOLS,
  SDK_SERVER_CAPABILITY_OBSERVABILITY,
  SDK_SERVER_CAPABILITY_SUBMISSION_VALIDATION,
  SessionRuntimeTimeoutsSchema,
  type ServerEvent,
} from './protocol/v1.js'
import { resolveRuntimePath, validateExecutableFile } from './runtimeResolver.js'
import {
  inspectJournalRunForRecovery,
  readAccountSessionMessages,
  readPersistedSessionLogId,
  resolvePersistedOpenPlan,
  validateHistoryLimitTurns,
} from './sessionStore.js'
import {
  validateSkillInvocationInput,
  validateSkillsDirsInput,
} from './skillsStore.js'
import { configuredWebTools, WebToolRun } from './webTools.js'
import { getWindowsLocalPathIssue } from './windowsLocalPath.js'
import { AttachmentStore } from './attachmentStore.js'
import { readAttachmentSnapshot } from './attachmentReader.js'
import { MAX_CONCURRENT_ATTACHMENT_READS, SDK_ATTACHMENT_CAPABILITY, type AttachmentReadReply, type AttachmentReadRequest } from './attachmentProtocol.js'
import type {
  AgentErrorCode,
  AgentEvent,
  AgentSession,
  ArtifactFileRef,
  AttachmentDescriptor,
  CompactionSummary,
  ContextWarningLevel,
  DomainKnowledgeMode,
  DomainKnowledgeStatus,
  InteractionResponse,
  InvokedSkillRef,
  PendingInteraction,
  QuestionItem,
  ResponseReceipt,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  RunInput,
  RunOptions,
  RunPhase,
  RunPhaseDetail,
  RunResult,
  RunRetryState,
  SessionLifecycle,
  SessionOptions,
  SessionPermissionMode,
  SessionPersistenceMode,
  SessionPersistenceState,
  SessionState,
  SessionUsageSnapshot,
  SkillsStatus,
  SubmittedResultValidationOutcome,
  ThinkingBlock,
  TokenUsageCounters,
  UsageUpdatePhase,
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
  webTools: WebToolRun
  runId: string
  userMessage: NonNullable<ActiveRunSnapshot['userMessage']>
  admitted: boolean
  attachmentController?: AbortController
  attachmentReadCount: number
  ownsAttachments?: boolean
  attachmentFinalizing?: boolean
  cancelRequested?: boolean
  status: 'admitting' | 'running' | 'waiting_input' | 'waiting_approval' | 'cancelling'
  phase: RunPhase
  phaseDetail?: RunPhaseDetail
  activeTools: Map<string, ActiveRunSnapshot['activeTools'][number]>
  toolOutputRedactor?: ToolOutputRedactor
  compacting: boolean
  retry?: RunRetryState
  accumulatedTextByMessage: Map<string, string>
  thinkingBlocks: Map<string, ThinkingBlock>
  thinkingRedactor?: ToolOutputRedactor
  completedTextByMessage: Map<string, string>
  lastCompletedMessageText: string
  candidateData?: unknown
  candidateFiles: ArtifactFileRef[]
  referenceFiles: string[]
  referenceFilesSet: Set<string>
  invokedSkills: InvokedSkillRef[]
  invokedSkillsSet: Set<string>
  unresolvedSubmitError?: string
  lastErrorMessage?: string
  persistenceError?: { code: 'session_persistence_failed'; message: string }
  runUsage: TokenUsageCounters
  estimatedContextTokens: number
  autoCompactThresholdTokens?: number
  contextWarning: ContextWarningLevel
  usage?: SessionUsageSnapshot
  resolveAdmission?: (result: { runId: string }) => void
  rejectAdmission?: (err: Error) => void
  admittedDoneResolve?: () => void
  admittedDonePromise?: Promise<void>
  settleResolve: () => void
  settledPromise: Promise<void>
  resolveResult?: (result: RunResult) => void
  outcome?: { status: RunResult['status']; error?: { code: AgentErrorCode; message: string } }
  turnFinished?: TurnFinishedSnapshot
  deadline?: ReturnType<typeof setTimeout>
  cancelPromise?: Promise<{ confirmed: boolean }>
  submissionValidation?: AbortController
}

const TOOL_PREVIEW_LENGTH = 1000
const activePersistedSessions = new Set<string>()
const activeDeleteSessions = new Set<string>()
const pendingPersistedCleanups = new Map<string, SessionOwner>()
const pendingDeleteCleanups = new Map<string, AppServerClient>()

function allocateEphemeralArtifactsDir(paths: SdkStoragePaths, sessionId: string): string {
  for (let attempt = 0; attempt < 3; attempt++) {
    const instanceId = randomUUID().replace(/-/g, '').slice(0, 12)
    const dir = getSessionEphemeralArtifactsPath(paths, sessionId, instanceId)
    try {
      // A fresh, non-recursive mkdir claims the leaf across processes.
      mkdirSync(dir, { mode: 0o700 })
      return dir
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('Could not allocate a unique temporary artifacts directory')
}

function removeEphemeralArtifactsDir(paths: SdkStoragePaths, dir: string): void {
  try {
    const inspected = inspectRelativeChainReadOnly(
      paths.realHomeDir, [...paths.tmpDirSegments, basename(dir)], 'dir', 'invalid_config',
    )
    if (inspected.exists) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Temporary cleanup must leave a missing or changed directory chain alone.
  }
}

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

function validateDomainKnowledgeMode(raw: unknown, hasDomainKnowledgeDir: boolean): DomainKnowledgeMode | undefined {
  if (raw === undefined) return undefined
  if (raw !== 'hybrid' && raw !== 'strict') {
    throw new AgentSdkError('invalid_config', 'domainKnowledgeMode must be "hybrid" or "strict"')
  }
  if (!hasDomainKnowledgeDir) {
    throw new AgentSdkError('invalid_config', 'domainKnowledgeMode requires domainKnowledgeDir')
  }
  return raw
}

function makeLeaseKey(realHomeDir: string, accountKey: string | undefined, sessionId: string): string {
  return `${normalizePathKey(realHomeDir)}\0${accountKey ?? ''}\0${sessionId}`
}

function deleteCleanupError(err: unknown): AgentSdkError {
  return new AgentSdkError('runtime_unavailable', `Runtime cleanup after session/delete failed: ${scrubApiKey(errorMessage(err))}`)
}

async function finishPendingDeleteCleanup(leaseKey: string, client: AppServerClient): Promise<void> {
  try {
    await client.dispose()
  } catch (err) {
    throw deleteCleanupError(err)
  }
  if (pendingDeleteCleanups.get(leaseKey) === client) pendingDeleteCleanups.delete(leaseKey)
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
  const pendingDelete = pendingDeleteCleanups.get(leaseKey)
  if (pendingDelete) await finishPendingDeleteCleanup(leaseKey, pendingDelete)
  if (activePersistedSessions.has(leaseKey) || activeDeleteSessions.has(leaseKey)) {
    throw new AgentSdkError('session_busy', `Persisted session "${sessionId}" is currently active and cannot be deleted`)
  }
  activeDeleteSessions.add(leaseKey)

  try {
    const workspaceBinding = internalDeps?.historyWorkspaceBinding
    const attachmentScope = { homeDir: sdkPaths.realHomeDir, accountKey, sessionId }
    const pendingAttachmentDeletions = await AttachmentStore.pendingDeletions(attachmentScope)
    if (workspaceBinding && !isWorkspaceBindingInScope(sdkPaths, sessionId, workspaceBinding)) return false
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

    if (!hasAnyTarget) {
      for (const logId of pendingAttachmentDeletions) {
        await new AttachmentStore({ ...attachmentScope, logId }).discardAll()
      }
      return pendingAttachmentDeletions.length > 0
    }

    const logId = readPersistedSessionLogId(sdkPaths, sessionId)
    const expectedLogId = internalDeps?.expectedLogId
    if (expectedLogId !== undefined && logId !== undefined && expectedLogId !== logId) {
      throw new AgentSdkError('session_recovery_failed', `Persisted session journal changed before deletion: ${sessionId}`)
    }
    const snapshotStore = logId ? new AttachmentStore({ ...attachmentScope, logId }) : undefined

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
    let deleted: boolean | undefined
    let marked = false
    try {
      await client.start()
      const supportsConditionalDelete = client.capabilities.includes(SDK_ATTACHMENT_CAPABILITY)
      marked = await snapshotStore?.markDeletion() ?? false
      if ((marked || expectedLogId !== undefined) && !supportsConditionalDelete) {
        throw new AgentSdkError('protocol_mismatch', 'Runtime does not support conditional attachment deletion')
      }
      deleted = await client.deletePersistedSession(
        sessionId,
        sdkPaths.accountKey,
        internalDeps?.sessionDeleteTimeoutMs,
        workspaceBinding,
        supportsConditionalDelete ? (expectedLogId !== undefined ? expectedLogId : (logId ?? null)) : undefined,
      )
    } finally {
      try {
        await client.dispose()
      } catch (err) {
        pendingDeleteCleanups.set(leaseKey, client)
        if (deleted !== undefined) throw deleteCleanupError(err)
      }
    }
    const remainingLogId = readPersistedSessionLogId(sdkPaths, sessionId)
    const oldPending = pendingAttachmentDeletions.filter(id => id !== remainingLogId)
    if (marked && logId && logId !== remainingLogId && !oldPending.includes(logId)) oldPending.push(logId)
    for (const pendingLogId of oldPending) {
      await new AttachmentStore({ ...attachmentScope, logId: pendingLogId }).discardAll()
    }
    return deleted || oldPending.length > 0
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
    accessSync(abs, process.platform === 'win32' ? constants.R_OK : constants.R_OK | constants.X_OK)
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
  if (options.onStartupProgress !== undefined && typeof options.onStartupProgress !== 'function') {
    throw new AgentSdkError('invalid_config', 'SessionOptions.onStartupProgress must be a function')
  }
  if (options.validateSubmittedResult !== undefined && typeof options.validateSubmittedResult !== 'function') {
    throw new AgentSdkError('invalid_config', 'SessionOptions.validateSubmittedResult must be a function')
  }
  validateSignal(options.signal, 'SessionOptions.signal')
  throwIfStartupAborted(options.signal)
  const parsedRuntimeTimeouts = SessionRuntimeTimeoutsSchema.optional().safeParse(options.runtimeTimeouts)
  if (!parsedRuntimeTimeouts.success) {
    throw new AgentSdkError('invalid_config', `Invalid SessionOptions.runtimeTimeouts: ${parsedRuntimeTimeouts.error.message}`)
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
  const domainKnowledgeMode = validateDomainKnowledgeMode(options.domainKnowledgeMode, Boolean(domainKnowledgeDir))
  configuredWebTools(options.webTools)
  const skillsDirs = validateSkillsDirsInput(options.skillsDirs, homeDir)
  return {
    persistenceMode, permissionMode, sessionId, accountKey, runtimeTimeouts: parsedRuntimeTimeouts.data,
    model: { ...parsedModel.data, baseUrl, thinking: parsedModel.data.thinking || undefined },
    workspaceRoot, domainKnowledgeDir, domainKnowledgeMode, skillsDirs,
  }
}

function validateSignal(signal: AbortSignal | undefined, label: string): void {
  if (
    signal !== undefined &&
    (typeof signal !== 'object' ||
      signal === null ||
      typeof signal.aborted !== 'boolean' ||
      typeof signal.addEventListener !== 'function' ||
      typeof signal.removeEventListener !== 'function')
  ) {
    throw new AgentSdkError('invalid_config', `${label} must be an AbortSignal`)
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
  readonly #session: AgentSession

  constructor(session: AgentSession, startupError: unknown, cleanupError: unknown, apiKey: string) {
    super('runtime_unavailable', scrubApiKey(
      `Session startup failed: ${errorMessage(startupError)}; Runtime cleanup failed: ${errorMessage(cleanupError)}`, apiKey,
    ), undefined, startupError instanceof AgentSdkError ? startupError.timeout : undefined)
    this.#session = session
  }

  get session(): AgentSession {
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
  private lifecycle: SessionLifecycle = 'ready'
  private lifecycleError?: { code: AgentErrorCode; message: string }
  private activeRun: ActiveRunState | null = null
  private pendingInteractions = new Map<string, InternalPendingInteraction>()
  private resolvedInteractions = new Set<string>()
  private cancelledInteractions = new Set<string>()
  private respondingInteractions = new Map<string, Promise<ResponseReceipt>>()
  private listeners = new Map<symbol, (event: AgentEvent) => void>()
  private pendingEmitQueue: EventPayload[] = []
  private eventsStaged = false
  private isDrainingEmitQueue = false
  private readyEmitted = false
  private readyTimer?: ReturnType<typeof setTimeout>
  private downgradeWarning?: string
  private sessionUsage: TokenUsageCounters = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  }
  private latestUsage?: SessionUsageSnapshot
  private lastCompaction?: CompactionSummary
  private domainKnowledge?: DomainKnowledgeStatus
  private skills?: SkillsStatus
  private lastResult?: RunResult
  private persistenceState: SessionPersistenceState
  private sdkPaths: SdkStoragePaths
  private logId?: string
  private snapshotStore?: AttachmentStore
  private attachmentPreparation?: { controller: AbortController; done: Promise<unknown> }
  private persistenceLocked = false
  private persistenceFailureMessage?: string
  private leaseKey?: string
  private leaseReleased = false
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
    private readonly ephemeralArtifactsDir?: string,
    private readonly internalDeps?: InternalSdkDeps,
  ) {
    this.sessionId = sessionId
    this.threadId = this.sessionId
    this.permissionMode = permissionMode
    this.sdkPaths = sdkPaths
    this.persistenceState = {
      mode: persistenceMode,
      restored: false,
      restoredMessageCount: 0,
      locked: false,
    }
    this.leaseKey = leaseKey
  }

  static async create(
    options: SessionOptions,
    internalDeps?: InternalSdkDeps,
  ): Promise<SessionOwner> {
    return this.start(options, internalDeps, (owner) => owner)
  }

  static async resume(
    options: ResumeAgentSessionOptions,
    internalDeps?: InternalSdkDeps & { stageEvents?: boolean },
  ): Promise<ResumedAgentSession & { session: SessionOwner }> {
    const { sessionOptions, limitTurns } = normalizeResumeOptions(options)
    return this.start(sessionOptions, internalDeps, (owner) => ({
      session: owner,
      ...owner.readResumeHistoryPage(limitTurns),
    }), internalDeps?.stageEvents)
  }

  ownsPersistedSession(sessionId: string, accountKey: string | undefined): boolean {
    if (!this.leaseKey || this.leaseReleased || this.sessionId !== sessionId || this.sdkPaths.accountKey !== accountKey) return false
    const realHomeDir = inspectHomeDirReadOnly(undefined, true, 'session_recovery_failed')
    return realHomeDir !== null && this.leaseKey === makeLeaseKey(realHomeDir, accountKey, sessionId)
  }

  readResumeHistoryPage(limitTurns: number) {
    if (!this.logId) {
      throw new AgentSdkError('protocol_mismatch', 'Runtime did not identify the restored journal')
    }
    const apiKey = this.options.model.apiKey
    try {
      return readAccountSessionMessages(this.sdkPaths, this.sessionId, limitTurns, {
        expectedLogId: this.logId,
        apiKeyForRedaction: apiKey,
      })
    } catch (err) {
      const code = err instanceof AgentSdkError ? err.code : 'session_recovery_failed'
      throw new AgentSdkError(code, scrubApiKey(errorMessage(err), apiKey))
    }
  }

  publishStagedEvents(): void {
    this.eventsStaged = false
    this.scheduleReadyEvent()
  }

  private static async start<Result>(
    options: SessionOptions,
    internalDeps: InternalSdkDeps | undefined,
    finishStartup: (owner: SessionOwner) => Result,
    stageEvents = false,
  ): Promise<Result> {
    const {
      persistenceMode, permissionMode, sessionId: requestedId, accountKey, runtimeTimeouts,
      model: normalizedModel, workspaceRoot, domainKnowledgeDir, domainKnowledgeMode, skillsDirs,
    } = validateSessionOptions(options, internalDeps?.homeDir)
    const { signal, onStartupProgress } = options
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
    const pendingDelete = leaseKey ? pendingDeleteCleanups.get(leaseKey) : undefined
    if (leaseKey && pendingDelete) await finishPendingDeleteCleanup(leaseKey, pendingDelete)
    throwIfStartupAborted(signal)
    if (leaseKey && (activePersistedSessions.has(leaseKey) || activeDeleteSessions.has(leaseKey))) {
      throw new AgentSdkError('session_busy', `Another active session or delete already holds persisted session "${sessionId}"`)
    }

    let persistedPlan:
      | {
          projectKey: string
          journalFile: string
          lockFile: string
          artifactsDir: string
          existing: boolean
        }
      | undefined

    if (persistenceMode !== 'disabled') {
      const plan = resolvePersistedOpenPlan(sdkPaths, sessionId, workspaceRoot, persistenceMode)
      persistedPlan = {
        projectKey: plan.projectKey,
        journalFile: plan.journalFile,
        lockFile: plan.lockFile,
        artifactsDir: plan.artifactsDir,
        existing: plan.existing,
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
        ephemeralArtifactsDir = allocateEphemeralArtifactsDir(sdkPaths, sessionId)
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
          ...(domainKnowledgeMode ? { domainKnowledgeMode } : {}),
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
        internalDeps,
      )
      owner.eventsStaged = stageEvents
    } catch (err) {
      if (leaseKey) activePersistedSessions.delete(leaseKey)
      if (ephemeralArtifactsDir) removeEphemeralArtifactsDir(sdkPaths, ephemeralArtifactsDir)
      if (err instanceof AgentSdkError) throw err
      throw new AgentSdkError('invalid_config', `Failed to initialize session state: ${errorMessage(err)}`, err)
    }

    let client: AppServerClient | undefined
    let result: Result
    try {
      const effectiveWorkingDirectory = internalDeps?.workingDirectory
        ? validateDirectoryReadable(internalDeps.workingDirectory, 'invalid_config', 'workingDirectory')
        : workspaceRoot
      const env = buildIsolatedRuntimeEnv({
        runtimeConfigDir: sdkPaths.runtimeConfigDir,
        sdkHomeDir: sdkPaths.realHomeDir,
        accountKey: sdkPaths.accountKey,
        ripgrepPath,
        model: normalizedModel,
        baseEnv: internalDeps?.baseEnv,
        streamBashOutput: internalDeps?.streamBashOutput,
      })

      client = new AppServerClient({
        runtimePath,
        cwd: effectiveWorkingDirectory,
        env,
        apiKeyForRedaction: normalizedModel.apiKey,
        initializeTimeoutMs: runtimeTimeouts?.initializeMs,
        permissionRespondTimeoutMs: internalDeps?.permissionRespondTimeoutMs,
        startupSlowThresholdMs: internalDeps?.startupSlowThresholdMs,
        onStartupProgress,
        requireSkillsCapability: Boolean(skillsDirs && skillsDirs.length > 0),
        requireThinkingCapability: normalizedModel.thinking === true,
        onEvent: (threadId, event) => owner.handleServerEvent(threadId, event),
        onExit: (info) => owner.handleRuntimeExit(info),
        onDiagnostic: (level, message) => owner.emitDiagnostic(level, message),
        onProtocolError: (message) => owner.handleProtocolError(message),
      })
      owner.client = client

      await client.start(signal)
      const webTools = configuredWebTools(options.webTools)
      if (webTools.length && !client.capabilities.includes(SDK_SERVER_CAPABILITY_WEB_TOOLS)) {
        throw new AgentSdkError('protocol_mismatch', 'Runtime does not support host web tools')
      }
      if (options.validateSubmittedResult && !client.capabilities.includes(SDK_SERVER_CAPABILITY_SUBMISSION_VALIDATION)) {
        throw new AgentSdkError('protocol_mismatch', 'Runtime does not support submitted result validation')
      }
      const threadDeadline = persistedPlan?.existing
        ? { phase: 'restore' as const, budgetMs: runtimeTimeouts?.resumeMs ?? DEFAULT_SESSION_RESUME_TIMEOUT_MS }
        : { phase: 'thread_start' as const, budgetMs: runtimeTimeouts?.threadStartMs ?? DEFAULT_THREAD_START_TIMEOUT_MS }
      const started = await client.startThread({
        cwd: effectiveWorkingDirectory,
        ...(effectiveWorkingDirectory !== workspaceRoot ? { workspaceRoot } : {}),
        threadId: owner.threadId,
        sessionId: owner.sessionId,
        model: normalizedModel.model,
        modelConfig: normalizedModel,
        permissionMode,
        instructions: owner.options.instructions,
        domainKnowledgeDir,
        ...(domainKnowledgeMode ? { domainKnowledgeMode } : {}),
        ...(skillsDirs ? { skillsDirs } : {}),
        outputDir,
        ...(internalDeps?.verifySubmittedFiles ? { verifySubmittedFiles: true } : {}),
        ...(options.validateSubmittedResult ? { validateSubmittedResult: true } : {}),
        persistenceMode,
        ...(sdkPaths.accountKey ? { accountKey: sdkPaths.accountKey } : {}),
        ...(persistedPlan
          ? {
              projectKey: persistedPlan.projectKey,
              journalFile: persistedPlan.journalFile,
              lockFile: persistedPlan.lockFile,
              artifactsDir: persistedPlan.artifactsDir,
              ...(internalDeps?.workspaceBinding ? { workspaceBinding: internalDeps.workspaceBinding } : {}),
            }
          : {
              artifactsDir: ephemeralArtifactsDir,
            }),
        disablePersistence: persistenceMode === 'disabled',
        ...(webTools.length ? { webTools } : {}),
        allowedTools: getSdkAllowedTools(Boolean(skillsDirs), webTools),
      }, threadDeadline, signal)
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
        locked: false,
      }
      const effectivePermissionMode = started.permissionMode ?? permissionMode
      owner.permissionMode = effectivePermissionMode
      if (owner.logId && !internalDeps?.readAttachment && client.capabilities.includes(SDK_ATTACHMENT_CAPABILITY)) {
        await owner.reconcileAttachmentSnapshots()
      }
      result = finishStartup(owner)
      throwIfStartupAborted(signal)
      emitStartupProgress(onStartupProgress, { phase: 'ready', status: 'completed', elapsedMs: 0 })
      throwIfStartupAborted(signal)
      owner.startupSettled = true
    } catch (err) {
      owner.clearReadyTimer()
      owner.lifecycle = 'closing'
      if (client) {
        try {
          await owner.reclaimRuntime()
        } catch (cleanupError) {
          owner.lifecycleError = {
            code: 'runtime_unavailable',
            message: scrubApiKey(`Runtime cleanup failed: ${errorMessage(cleanupError)}`, normalizedModel.apiKey),
          }
          throw new SessionStartupCleanupError(owner, err, cleanupError, normalizedModel.apiKey)
        }
      }
      owner.releaseResources()
      owner.lifecycle = 'closed'
      if (err instanceof AgentSdkError) throw err
      throw new AgentSdkError('runtime_unavailable', `Failed to start runtime thread: ${errorMessage(err)}`, err)
    }

    owner.downgradeWarning = owner.permissionMode !== permissionMode
      ? `Runtime downgraded permissionMode from "${permissionMode}" to "${owner.permissionMode}"`
      : undefined
    if (!owner.eventsStaged) owner.scheduleReadyEvent()

    return result
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    if (typeof listener !== 'function') {
      throw new AgentSdkError('invalid_config', 'subscribe listener must be a function')
    }
    const token = Symbol('subscriber')
    this.listeners.set(token, listener)
    let active = true
    return () => {
      if (!active) return
      active = false
      this.listeners.delete(token)
    }
  }

  async send(input: RunInput, options?: RunOptions): Promise<{ runId: string }> {
    const signal = options?.signal
    validateSignal(signal, 'send options.signal')
    if (signal?.aborted) throw new AgentSdkError('session_closed', 'Send was aborted before starting')
    const prepared = this.hasAttachmentInput(input) ? await this.prepareAttachments(input, signal) : undefined
    const { runId, admission } = this.startPreparedRun(input, prepared)
    const onAbort = () => {
      if (this.activeRun?.runId === runId) void this.cancel().catch(() => {})
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    try {
      return await admission
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  getAttachmentLogId(): string | undefined {
    return this.logId
  }

  getAttachmentRunStatus(runId: string): { present: boolean; status?: 'completed' | 'failed' | 'cancelled' | 'interrupted' } {
    if (!this.logId) return { present: false }
    const inspected = inspectJournalRunForRecovery(this.sdkPaths, this.sessionId, this.logId, runId)
    if (!inspected.matchingLog) throw new AgentSdkError('session_recovery_failed', 'Attachment journal identity could not be verified')
    return { present: inspected.hasTurnStarted, status: inspected.turnFinishedStatus }
  }

  hasAttachmentCapability(): boolean {
    return this.client.capabilities.includes(SDK_ATTACHMENT_CAPABILITY)
  }

  sendWithAttachmentDescriptors(input: RunInput, runId: string, attachments: AttachmentDescriptor[]): Promise<{ runId: string }> {
    if (!this.internalDeps?.readAttachment || !this.hasAttachmentCapability()) {
      throw new AgentSdkError('protocol_mismatch', 'Attachment bridge capability unavailable')
    }
    return this.startRun(input, undefined, { runId, attachments }).admission
  }

  private hasAttachmentInput(input: RunInput): boolean {
    if (input?.attachments === undefined) return false
    if (!Array.isArray(input.attachments)) throw new AgentSdkError('invalid_config', 'RunInput.attachments must be an array')
    return input.attachments.length > 0
  }

  private getSnapshotStore(): AttachmentStore {
    this.snapshotStore ??= new AttachmentStore({
      homeDir: this.sdkPaths.realHomeDir,
      accountKey: this.sdkPaths.accountKey,
      sessionId: this.sessionId,
      ...(this.logId ? { logId: this.logId } : { sessionInstanceId: this.sessionInstanceId }),
    })
    return this.snapshotStore
  }

  private async reconcileAttachmentSnapshots(): Promise<void> {
    const store = this.getSnapshotStore()
    for (const runId of await store.listPendingRunIds()) {
      const inspected = inspectJournalRunForRecovery(this.sdkPaths, this.sessionId, this.logId!, runId)
      if (!inspected.matchingLog) continue
      if (inspected.turnFinishedStatus === 'completed') await store.complete(runId)
      else if (!inspected.hasTurnStarted || inspected.turnFinishedStatus) await store.discard(runId)
    }
  }

  private async prepareAttachments(input: RunInput, signal?: AbortSignal): Promise<{
    runId: string; attachments: AttachmentDescriptor[]; ownsAttachments: true
  }> {
    this.validateRunPreconditions(input)
    if (!this.hasAttachmentCapability()) throw new AgentSdkError('protocol_mismatch', 'Runtime does not support SDK attachments')
    const controller = new AbortController()
    const bounded = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000), ...(signal ? [signal] : [])])
    const runId = randomUUID()
    const store = this.getSnapshotStore()
    const done = store.prepare(runId, input.attachments!, bounded)
    this.attachmentPreparation = { controller, done }
    try {
      const attachments = await done
      bounded.throwIfAborted()
      if (attachments.some(item => item.mediaType.startsWith('image/')) && this.options.model.inputCapabilities?.images !== true) {
        throw new AgentSdkError('invalid_config', 'Model image input is not enabled for this session')
      }
      return { runId, attachments, ownsAttachments: true }
    } catch (error) {
      await store.discard(runId)
      if (error instanceof AgentSdkError) throw error
      throw new AgentSdkError('invalid_config', errorMessage(error), error)
    } finally {
      this.attachmentPreparation = undefined
    }
  }

  private startPreparedRun(input: RunInput,
    prepared: { runId: string; attachments: AttachmentDescriptor[]; ownsAttachments?: boolean } | undefined,
    resolveResult?: (result: RunResult) => void,
  ) {
    try {
      return this.startRun(input, resolveResult, prepared)
    } catch (error) {
      if (prepared?.ownsAttachments) void this.snapshotStore?.discard(prepared.runId).catch(() => {})
      throw error
    }
  }

  async run(input: RunInput, options?: RunOptions): Promise<RunResult> {
    if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
      throw new AgentSdkError('invalid_config', 'run options must be an object')
    }
    const signal = options?.signal
    validateSignal(signal, 'run options.signal')

    this.validateRunPreconditions(input)
    this.flushPendingReadyEvent()
    // Re-check after ready listeners in case a re-entrant callback disposed, started a run, or aborted the signal.
    this.validateRunPreconditions(input)
    if (signal?.aborted) {
      return {
        runId: randomUUID(),
        status: 'cancelled',
        text: '',
        files: [],
        referenceFiles: [],
        invokedSkills: [],
      }
    }

    let resolveResult!: (result: RunResult) => void
    const result = new Promise<RunResult>(resolve => { resolveResult = resolve })
    const prepared = this.hasAttachmentInput(input) ? await this.prepareAttachments(input, signal) : undefined
    const { runId: targetRunId, admission } = this.startPreparedRun(input, prepared, resolveResult)
    const onAbort = () => {
      if (this.activeRun?.runId === targetRunId) {
        void this.cancel()
      }
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    }
    try {
      await admission
      return await result
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private validateRunPreconditions(input: RunInput): {
    text: string
    skillInvocation: ReturnType<typeof validateSkillInvocationInput>
  } {
    if (this.lifecycle === 'closed' || this.lifecycle === 'closing') {
      throw new AgentSdkError('session_closed', this.lifecycle === 'closing' ? 'Session is closing' : 'Session is closed')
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
    if (this.activeRun !== null || this.attachmentPreparation) {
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
    return { text, skillInvocation }
  }

  private startRun(
    input: RunInput,
    resolveResult?: (result: RunResult) => void,
    prepared?: { runId: string; attachments: AttachmentDescriptor[]; ownsAttachments?: boolean },
  ): { runId: string; admission: Promise<{ runId: string }> } {
    let { text, skillInvocation } = this.validateRunPreconditions(input)
    this.flushPendingReadyEvent()
    // Re-check after ready listeners in case a re-entrant callback disposed or started another run.
    ;({ text, skillInvocation } = this.validateRunPreconditions(input))

    const runId = prepared?.runId ?? randomUUID()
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
      webTools: new WebToolRun(),
      runId,
      userMessage: { messageId: runId, text: scrubApiKey(text, this.options.model.apiKey),
        ...(prepared ? { attachments: prepared.attachments } : {}) },
      ownsAttachments: prepared?.ownsAttachments,
      attachmentController: new AbortController(),
      attachmentReadCount: 0,
      admitted: false,
      status: requiresAdmission ? 'admitting' : 'running',
      phase: requiresAdmission ? 'admitting' : 'waiting_model',
      activeTools: new Map(),
      ...(this.internalDeps?.streamBashOutput && { toolOutputRedactor: new ToolOutputRedactor(this.options.model.apiKey) }),
      compacting: false,
      accumulatedTextByMessage: new Map(),
      thinkingBlocks: new Map(),
      ...(this.options.model.thinking && { thinkingRedactor: new ToolOutputRedactor(this.options.model.apiKey) }),
      completedTextByMessage: new Map(),
      lastCompletedMessageText: '',
      candidateFiles: [],
      referenceFiles: [],
      referenceFilesSet: new Set(),
      invokedSkills: [],
      invokedSkillsSet: new Set(),
      runUsage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      estimatedContextTokens: this.latestUsage?.estimatedContextTokens ?? 0,
      autoCompactThresholdTokens: this.latestUsage?.autoCompactThresholdTokens,
      contextWarning: this.latestUsage?.contextWarning ?? 'none',
      resolveAdmission,
      rejectAdmission,
      admittedDoneResolve,
      admittedDonePromise,
      settleResolve,
      settledPromise,
      resolveResult,
    }
    this.activeRun = run
    if (requiresAdmission) {
      this.armRunDeadline(run, 'turn_admission', this.internalDeps?.turnAdmissionTimeoutMs ?? DEFAULT_TURN_ADMISSION_TIMEOUT_MS)
    }
    void run.settledPromise.then(() => clearTimeout(run.deadline))

    if (!requiresAdmission) {
      this.markRunAdmitted(run)
      if (this.lifecycle !== 'ready') return { runId, admission: admissionPromise }
    }

    // A terminal frame may precede the RPC drain. Do not release the run until
    // the runtime confirms it has finished processing the turn.
    void this.client
      .sendTurn({
        threadId: this.threadId,
        text,
        messageId: runId,
        ...(prepared ? { attachments: prepared.attachments } : {}),
        ...(skillInvocation
          ? {
              skill: skillInvocation.name,
              ...(skillInvocation.args !== undefined ? { skillArgs: skillInvocation.args } : {}),
            }
          : {}),
      })
      .then(() => {
        // Runtime teardown owns the result once it starts reconciling this turn.
        if (this.activeRun !== run || this.runtimeExitSettlingPromise) return
        if (!run.admitted) {
          this.activeRun?.webTools.abort()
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
        if (this.activeRun !== run || this.runtimeExitSettlingPromise) return
        const rawCode = err instanceof AgentSdkError ? err.code : mapRuntimeErrorCode(undefined, errorMessage(err))
        if (rawCode === 'protocol_mismatch') {
          if (!run.admitted) {
            this.activeRun?.webTools.abort()
            this.activeRun = null
            run.settleResolve()
            run.rejectAdmission?.(err instanceof Error ? err : new AgentSdkError('protocol_mismatch', errorMessage(err)))
          }
          this.handleProtocolError(errorMessage(err))
          return
        }
        if (
          (rawCode === 'runtime_crashed' || rawCode === 'session_closed') &&
          this.client.hasTransportTerminated
        ) {
          await this.client.waitForSettledExit()
          if (this.activeRun !== run || this.runtimeExitSettlingPromise) return
          if (requiresAdmission) {
            await this.reconcilePersistedRunAfterTransportLoss(run,
              new AgentSdkError('runtime_crashed', scrubApiKey(errorMessage(err), this.options.model.apiKey)))
            return
          }
        }
        if (!run.admitted) {
          run.webTools.abort()
          if (run.ownsAttachments && this.snapshotStore) {
            try {
              const status = this.logId ? this.getAttachmentRunStatus(run.runId) : { present: false }
              if (!status.present) await this.snapshotStore.discard(run.runId)
            } catch (error) {
              this.emitDiagnostic('warn', `Could not reconcile unacknowledged attachments: ${errorMessage(error)}`, 'session_persistence_failed')
            }
          }
          if (this.activeRun !== run || this.runtimeExitSettlingPromise) return
          this.activeRun = null
          run.admittedDoneResolve?.()
          run.settleResolve()
          if (rawCode === 'session_persistence_failed') {
            this.lockPersistence(errorMessage(err))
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
        if (rawCode === 'session_persistence_failed') {
          this.lockPersistence(errorMessage(err), run)
        }
        this.finalizeActiveRun({
          status: rawCode === 'runtime_crashed' ? 'interrupted' : 'failed',
          error: {
            code: rawCode,
            message: scrubApiKey(errorMessage(err), this.options.model.apiKey),
          },
        })
      })

    return { runId, admission: admissionPromise }
  }

  private armRunDeadline(run: ActiveRunState, phase: 'turn_admission' | 'turn_ack', budgetMs: number): void {
    if (run.deadline !== undefined) return
    const startedAt = performance.now()
    run.deadline = setTimeout(() => {
      if (this.activeRun !== run || this.lifecycle !== 'ready') return
      const waitingFor = phase === 'turn_admission' ? 'admission confirmation' : 'terminal acknowledgement'
      this.handleControlTimeout(new AgentSdkError(
        'model_timeout', `Runtime turn/send ${waitingFor} timed out after ${budgetMs}ms`, undefined,
        { phase, budgetMs, elapsedMs: Math.round(performance.now() - startedAt) },
      ))
    }, budgetMs)
    run.deadline.unref?.()
  }

  getState(): SessionState {
    const run = this.activeRun
    const pendingInteractions = run ? this.getPendingInteractionsForRun(run.runId) : []
    const pendingInteraction = pendingInteractions[0]

    return structuredClone({
      sessionId: this.sessionId,
      sessionInstanceId: this.sessionInstanceId,
      sequence: this.sequence,
      lifecycle: this.lifecycle,
      ...(this.lifecycleError ? { error: { ...this.lifecycleError } } : {}),
      permissionMode: this.permissionMode,
      activeRun: run
        ? {
            runId: run.runId,
            status: run.status,
            phase: run.phase,
            ...(run.phaseDetail ? { phaseDetail: { ...run.phaseDetail } } : {}),
            ...(run.admitted ? { userMessage: run.userMessage } : {}),
            assistantMessages: Array.from(run.accumulatedTextByMessage, ([messageId, text]) => ({ messageId, text })),
            ...(this.options.model.thinking && {
              thinkingBlocks: Array.from(run.thinkingBlocks.values()),
            }),
            activeTools: Array.from(run.activeTools.values()),
            ...(pendingInteraction ? { pendingInteraction } : {}),
            pendingInteractions,
            referenceFiles: [...run.referenceFiles],
            invokedSkills: [...run.invokedSkills],
            compacting: run.compacting,
            ...(run.retry ? { retry: { ...run.retry } } : {}),
            ...(run.usage ? { usage: run.usage } : {}),
          }
        : null,
      persistence: { ...this.persistenceState },
      ...(this.latestUsage ? { usage: this.latestUsage } : {}),
      ...(this.lastCompaction ? { lastCompaction: this.lastCompaction } : {}),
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
    if (this.lifecycle !== 'ready') {
      return { interactionId: id, status: 'expired' }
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
    const isCurrentInteraction = () => this.lifecycle === 'ready' &&
      this.pendingInteractions.get(id) === pending && this.activeRun?.runId === pending.interaction.runId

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
      if (!isCurrentInteraction()) return { interactionId: id, status: 'expired' }
      if (err instanceof AgentSdkError && err.timeout?.phase === 'permission_respond') this.handleControlTimeout(err)
      throw err
    }

    if (!isCurrentInteraction()) {
      return { interactionId: id, status: 'expired' }
    }
    this.pendingInteractions.delete(id)
    this.resolvedInteractions.add(id)

    const run = this.activeRun && this.activeRun.runId === pending.interaction.runId ? this.activeRun : null
    const transition = run ? this.computeNextInteractionState(run) : undefined

    this.emit({
      type: 'interaction.resolved',
      sessionId: this.sessionId,
      runId: pending.interaction.runId,
      timestamp: Date.now(),
      interactionId: id,
      resolution: 'responded',
      ...(input.kind === 'approval' && input.reason ? { reason: input.reason } : {}),
    })

    if (run && transition) {
      this.emitPostInteractionTransition(run, transition)
    }

    return { interactionId: id, status: 'applied' }
  }

  async cancel(): Promise<{ confirmed: boolean }> {
    if (this.attachmentPreparation) {
      const { controller, done } = this.attachmentPreparation
      controller.abort()
      await done.catch(() => {})
      return { confirmed: true }
    }
    const run = this.activeRun
    if (this.lifecycle === 'ready') this.flushPendingReadyEvent()
    if (!run || this.activeRun !== run) return { confirmed: true }
    if (run.cancelPromise) return run.cancelPromise
    const budgetMs = this.internalDeps?.cancelSettleTimeoutMs ?? DEFAULT_CANCEL_SETTLE_TIMEOUT_MS
    if (this.lifecycle !== 'ready') {
      run.cancelPromise = waitWithTimeout(run.settledPromise, budgetMs).then(confirmed => ({ confirmed }))
      return run.cancelPromise
    }
    const admittedWhenCancelled = run.admitted
    const deadline = performance.now() + budgetMs
    run.status = 'cancelling'
    run.cancelRequested = true
    run.cancelPromise = Promise.resolve().then(() => this.cancelRun(run, admittedWhenCancelled, deadline))
    run.submissionValidation?.abort()
    run.attachmentController?.abort()
    run.webTools.abort()
    if (admittedWhenCancelled) {
      this.expireInteractions(run.runId, 'run_cancelled')
    }
    return run.cancelPromise
  }

  private async cancelRun(run: ActiveRunState, admittedWhenCancelled: boolean, deadline: number): Promise<{ confirmed: boolean }> {
    const remaining = () => Math.max(0, deadline - performance.now())
    if (this.activeRun !== run) return { confirmed: true }
    if (!run.admitted) {
      if (!await waitWithTimeout(Promise.race([run.admittedDonePromise ?? Promise.resolve(), run.settledPromise]), remaining())) {
        return { confirmed: false }
      }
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
    const interruptBudget = Math.min(this.internalDeps?.turnInterruptTimeoutMs ?? DEFAULT_TURN_INTERRUPT_TIMEOUT_MS, remaining())
    if (interruptBudget > 0 && this.lifecycle === 'ready' && this.activeRun === run) {
      void this.client.interruptTurn(this.threadId, run.runId, interruptBudget).catch(() => false)
    }
    if (this.activeRun !== run) return { confirmed: true }
    return { confirmed: await waitWithTimeout(run.settledPromise, remaining()) }
  }

  dispose(): Promise<void> {
    if (this.lifecycle === 'closed') return Promise.resolve()
    if (this.disposePromise) return this.disposePromise
    if (this.lifecycle === 'ready' && this.startupSettled) {
      this.flushPendingReadyEvent()
      // A re-entrant listener invoked during ready delivery may have started or finished dispose().
      if ((this.lifecycle as SessionLifecycle) === 'closed') return Promise.resolve()
      if (this.disposePromise) return this.disposePromise
    } else {
      this.clearReadyTimer()
    }
    const wasClosing = this.lifecycle === 'closing'
    this.lifecycle = 'closing'
    const pending = Promise.resolve().then(() => this.doDispose()).catch((err) => {
      if (this.disposePromise === pending) {
        this.disposePromise = null
      }
      throw err
    })
    this.disposePromise = pending
    this.attachmentPreparation?.controller.abort()
    this.activeRun?.attachmentController?.abort()
    this.activeRun?.submissionValidation?.abort()
    if (this.startupSettled && !wasClosing) {
      this.emit({
        type: 'session.state',
        sessionId: this.sessionId,
        timestamp: Date.now(),
        state: 'closing',
      })
    }
    return pending
  }

  private async doDispose(): Promise<void> {
    await this.attachmentPreparation?.done.catch(() => {})
    if (this.runtimeExitSettlingPromise) {
      await this.runtimeExitSettlingPromise.catch(() => {})
    }

    if (this.activeRun) {
      const run = this.activeRun
      this.expireInteractions(run.runId, 'session_disposed')
      if (!run.admitted) {
        this.activeRun?.webTools.abort()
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
        await run.settledPromise
      }
    }

    try {
      await this.client.stopThread(this.threadId, 1_500)
    } catch {
      /* best-effort before process shutdown */
    }
    try {
      await this.reclaimRuntime()
    } catch (err) {
      const reclaimMsg = scrubApiKey(`Runtime cleanup failed: ${errorMessage(err)}`, this.options.model.apiKey)
      this.lifecycleError = {
        code: 'runtime_unavailable',
        message: reclaimMsg,
      }
      if (this.startupSettled) {
        this.emitDiagnostic('error', reclaimMsg, 'runtime_unavailable', undefined, false)
      }
      throw err
    }
    if (!this.logId) await this.snapshotStore?.discardAll()
    this.releaseResources()
    this.lifecycle = 'closed'
    this.lifecycleError = undefined

    if (this.startupSettled) {
      this.emit({
        type: 'session.state',
        sessionId: this.sessionId,
        timestamp: Date.now(),
        state: 'closed',
      })
    }
    if (this.eventsStaged) this.pendingEmitQueue.length = 0
    this.listeners.clear()
  }

  private scheduleReadyEvent(): void {
    this.readyTimer = setTimeout(() => {
      this.readyTimer = undefined
      this.flushPendingReadyEvent()
    }, 0)
    this.readyTimer.unref?.()
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer)
      this.readyTimer = undefined
    }
  }

  private flushPendingReadyEvent(): void {
    this.clearReadyTimer()
    if (this.eventsStaged || this.readyEmitted || this.lifecycle !== 'ready' || !this.startupSettled) return
    this.readyEmitted = true
    this.emit({
      type: 'session.state',
      sessionId: this.sessionId,
      timestamp: Date.now(),
      state: 'ready',
    })
    if (this.downgradeWarning) {
      const warning = this.downgradeWarning
      this.downgradeWarning = undefined
      if (this.lifecycle === 'ready') {
        this.emitDiagnostic('warn', warning, undefined, undefined, false)
      }
    }
  }

  private getPendingInteractionsForRun(runId: string): PendingInteraction[] {
    const list: PendingInteraction[] = []
    for (const entry of this.pendingInteractions.values()) {
      if (entry.interaction.runId === runId) list.push(entry.interaction)
    }
    return list
  }

  private computeNextInteractionState(
    run: ActiveRunState,
  ): {
    statusChanged: boolean
    nextStatus: ActiveRunState['status']
    phaseChanged: boolean
    nextPhase: RunPhase
    nextPhaseDetail?: RunPhaseDetail
  } {
    if (run.status === 'cancelling') {
      return {
        statusChanged: false,
        nextStatus: run.status,
        phaseChanged: false,
        nextPhase: run.phase,
        nextPhaseDetail: run.phaseDetail,
      }
    }
    const remaining = this.getPendingInteractionsForRun(run.runId)
    const nextStatus: ActiveRunState['status'] =
      remaining.length === 0
        ? 'running'
        : remaining[0]!.kind === 'question'
          ? 'waiting_input'
          : 'waiting_approval'
    const statusChanged = nextStatus !== run.status
    run.status = nextStatus

    const nextPhase: RunPhase =
      remaining.length > 0
        ? 'waiting_interaction'
        : run.compacting
          ? 'compacting'
          : run.activeTools.size > 0
            ? 'executing_tools'
            : 'waiting_model'
    const firstActiveTool = nextPhase === 'executing_tools' ? run.activeTools.values().next().value : undefined
    const nextPhaseDetail: RunPhaseDetail | undefined = firstActiveTool
      ? { toolUseId: firstActiveTool.toolUseId, toolName: firstActiveTool.toolName }
      : undefined
    if (run.retry) {
      run.retry = undefined
    }
    const detailChanged = JSON.stringify(run.phaseDetail ?? null) !== JSON.stringify(nextPhaseDetail ?? null)
    const phaseChanged = nextPhase !== run.phase || detailChanged
    if (phaseChanged) {
      run.phase = nextPhase
      run.phaseDetail = nextPhaseDetail ? { ...nextPhaseDetail } : undefined
    }
    return { statusChanged, nextStatus, phaseChanged, nextPhase, nextPhaseDetail }
  }

  private emitPostInteractionTransition(
    run: ActiveRunState,
    transition: {
      statusChanged: boolean
      nextStatus: ActiveRunState['status']
      phaseChanged: boolean
      nextPhase: RunPhase
      nextPhaseDetail?: RunPhaseDetail
    },
  ): void {
    if (this.lifecycle !== 'ready' || this.activeRun !== run || run.status === 'cancelling') return
    if (
      transition.statusChanged &&
      (transition.nextStatus === 'running' ||
        transition.nextStatus === 'waiting_input' ||
        transition.nextStatus === 'waiting_approval')
    ) {
      this.emit({
        type: 'run.state',
        sessionId: this.sessionId,
        runId: run.runId,
        timestamp: Date.now(),
        status: transition.nextStatus,
      })
    }
    if (
      transition.phaseChanged &&
      this.lifecycle === 'ready' &&
      this.activeRun === run &&
      (run.status as ActiveRunState['status']) !== 'cancelling' &&
      run.phase === transition.nextPhase
    ) {
      this.emit({
        type: 'run.phase',
        sessionId: this.sessionId,
        runId: run.runId,
        timestamp: Date.now(),
        phase: transition.nextPhase,
        ...(transition.nextPhaseDetail ? { detail: { ...transition.nextPhaseDetail } } : {}),
      })
    }
  }

  private setRunPhase(run: ActiveRunState, phase: RunPhase, detail?: RunPhaseDetail, forceEmit = false): void {
    if (this.lifecycle !== 'ready' || this.activeRun !== run) return
    if (run.status === 'cancelling' && phase !== 'committing') return
    if (
      phase !== 'waiting_interaction' &&
      phase !== 'committing' &&
      this.getPendingInteractionsForRun(run.runId).length > 0
    ) {
      return
    }
    if (phase !== 'retrying_model' && run.retry) {
      run.retry = undefined
    }
    const detailChanged = JSON.stringify(run.phaseDetail ?? null) !== JSON.stringify(detail ?? null)
    if (!forceEmit && run.phase === phase && !detailChanged) return
    run.phase = phase
    run.phaseDetail = detail ? { ...detail } : undefined
    this.emit({
      type: 'run.phase',
      sessionId: this.sessionId,
      runId: run.runId,
      timestamp: Date.now(),
      phase,
      ...(detail ? { detail: { ...detail } } : {}),
    })
  }

  private lockPersistence(rawMessage: string, run?: ActiveRunState): void {
    const message = scrubApiKey(rawMessage, this.options.model.apiKey)
    const error = { code: 'session_persistence_failed' as const, message }
    if (this.persistenceLocked) {
      if (run && !run.persistenceError) {
        run.persistenceError = this.persistenceState.error ?? error
      }
      return
    }
    this.persistenceLocked = true
    this.persistenceFailureMessage = message
    this.persistenceState = {
      ...this.persistenceState,
      locked: true,
      error,
    }
    if (run) {
      run.persistenceError = error
    }
    this.emit({
      type: 'session.persistence',
      sessionId: this.sessionId,
      ...(run ? { runId: run.runId } : {}),
      timestamp: Date.now(),
      locked: true,
      error,
    })
    this.emitDiagnostic('error', message, 'session_persistence_failed')
  }

  private buildUsageSnapshot(run: ActiveRunState, timestamp: number): SessionUsageSnapshot {
    return {
      run: { ...run.runUsage },
      session: { ...this.sessionUsage },
      estimatedContextTokens: run.estimatedContextTokens,
      maxContextTokens: this.options.model.maxContextTokens,
      ...(run.autoCompactThresholdTokens !== undefined
        ? { autoCompactThresholdTokens: run.autoCompactThresholdTokens }
        : {}),
      contextWarning: run.contextWarning,
      updatedAt: timestamp,
    }
  }

  private emitUsageUpdated(run: ActiveRunState, phase?: UsageUpdatePhase): void {
    const now = Date.now()
    const snapshot = this.buildUsageSnapshot(run, now)
    run.usage = snapshot
    this.latestUsage = snapshot
    this.emit({
      type: 'usage.updated',
      sessionId: this.sessionId,
      runId: run.runId,
      timestamp: now,
      inputTokens: run.runUsage.inputTokens,
      outputTokens: run.runUsage.outputTokens,
      cacheReadInputTokens: run.runUsage.cacheReadInputTokens,
      cacheCreationInputTokens: run.runUsage.cacheCreationInputTokens,
      estimatedContextTokens: run.estimatedContextTokens,
      maxContextTokens: this.options.model.maxContextTokens,
      ...(run.autoCompactThresholdTokens !== undefined
        ? { autoCompactThresholdTokens: run.autoCompactThresholdTokens }
        : {}),
      contextWarning: run.contextWarning,
      ...(phase ? { phase } : {}),
      sessionTotals: { ...this.sessionUsage },
    })
  }

  private markRunAdmitted(run: ActiveRunState): void {
    if (run.admitted) return
    clearTimeout(run.deadline)
    run.deadline = undefined
    const cancelledBeforeAdmission = run.cancelRequested
    run.admitted = true
    run.phase = 'waiting_model'
    run.phaseDetail = undefined
    if (!cancelledBeforeAdmission) {
      run.status = 'running'
    }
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
    } else if (this.lifecycle === 'ready' && this.activeRun === run && run.phase === 'waiting_model') {
      this.emit({
        type: 'run.phase',
        sessionId: this.sessionId,
        runId: run.runId,
        timestamp: Date.now(),
        phase: 'waiting_model',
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

  /** 在工具仍运行时回送业务判定，迟到结果不能影响下一轮。 */
  private async validateSubmission(
    run: ActiveRunState, event: Extract<ServerEvent, { type: 'submission_validate_request' }>,
  ): Promise<void> {
    const controller = new AbortController()
    run.submissionValidation = controller
    const stop = () => controller.abort()
    const timer = setTimeout(stop, 12_000)
    timer.unref?.()
    void run.settledPromise.then(() => {
      if (run.submissionValidation === controller) stop()
    })
    let onAbort: (() => void) | undefined
    let outcome: SubmittedResultValidationOutcome = { ok: false, error: 'Submitted result validator is unavailable' }
    try {
      const validate = this.options.validateSubmittedResult
      if (validate && !run.cancelRequested) {
        const expired = new Promise<SubmittedResultValidationOutcome>(resolve => {
          onAbort = () => resolve({
            ok: false, error: 'Submitted result validation timed out or was cancelled',
          })
          controller.signal.addEventListener('abort', onAbort, { once: true })
        })
        const checked = await Promise.race([
          validate({ runId: run.runId, data: event.data, filesCount: event.filesCount, signal: controller.signal }),
          expired,
        ])
        if (checked?.ok === true) outcome = { ok: true }
        else if (checked?.ok === false && typeof checked.error === 'string' && checked.error.trim()) {
          outcome = { ok: false, error: scrubApiKey(checked.error.trim(), this.options.model.apiKey).slice(0, 2000) }
        } else outcome = { ok: false, error: 'Submitted result validator returned an invalid decision' }
      }
    } catch {
      outcome = { ok: false, error: 'Submitted result validator failed' }
    } finally {
      clearTimeout(timer)
      if (run.submissionValidation === controller) run.submissionValidation = undefined
      if (onAbort) controller.signal.removeEventListener('abort', onAbort)
    }
    if (this.activeRun !== run || this.lifecycle !== 'ready') return
    if (run.cancelRequested) outcome = { ok: false, error: 'Submitted result validation was cancelled' }
    await this.client.respondArtifactVerify({
      threadId: this.threadId, requestId: event.requestId, ok: outcome.ok,
      ...(!outcome.ok && { error: outcome.error }),
    }).catch(() => {})
  }

  private handleServerEvent(threadId: string, event: ServerEvent): void {
    if (threadId !== this.threadId || this.lifecycle !== 'ready') return
    if (this.startupSettled && !this.readyEmitted) {
      this.flushPendingReadyEvent()
      if ((this.lifecycle as SessionLifecycle) !== 'ready') return
    }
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
        if (!run || event.runId !== run.runId || run.turnFinished) break
        run.turnFinished = {
          runId: event.runId,
          status: event.status,
          errorCode: event.errorCode,
          errorMessage: event.errorMessage,
          persistenceFailed: event.persistenceFailed,
          persistenceError: event.persistenceError,
        }
        if (run.admitted) {
          this.armRunDeadline(run, 'turn_ack', this.internalDeps?.terminalAckTimeoutMs ?? DEFAULT_TERMINAL_ACK_TIMEOUT_MS)
          this.setRunPhase(run, 'committing')
        }
        if (event.persistenceFailed) {
          this.lockPersistence(
            event.persistenceError ?? 'Session journal write or fsync failed; subsequent turns blocked',
            run,
          )
        }
        break
      }

      case 'partial_assistant_text': {
        if (!run) break
        const prev = run.accumulatedTextByMessage.get(event.messageId) ?? ''
        run.accumulatedTextByMessage.set(event.messageId, prev + event.delta)
        this.setRunPhase(run, 'streaming_text')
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
        run.completedTextByMessage.set(event.messageId, event.text)
        this.setRunPhase(run, 'streaming_text')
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

      case 'sdk_thinking_delta':
      case 'sdk_thinking_completed': {
        if (!run?.thinkingRedactor) break
        const { blockId } = event
        const completed = event.type === 'sdk_thinking_completed'
        const delta = completed ? '' : run.thinkingRedactor.push(blockId, event.delta)
        if (!completed && !delta) break
        if (completed) run.thinkingRedactor.finish(blockId)
        const text = completed
          ? scrubToolOutput(event.text, this.options.model.apiKey)
          : (run.thinkingBlocks.get(blockId)?.text ?? '') + delta
        run.thinkingBlocks.set(blockId, { blockId, text, completed })
        const base = { sessionId: this.sessionId, runId: run.runId, timestamp: Date.now(), blockId }
        this.emit(completed
          ? { ...base, type: 'thinking.completed', text }
          : { ...base, type: 'thinking.delta', delta })
        break
      }

      case 'sdk_thinking_discarded': {
        if (!run?.thinkingRedactor) break
        const ids = new Set(event.blockIds)
        for (const id of ids) run.thinkingRedactor.finish(id)
        this.discardThinking(run, block => ids.has(block.blockId))
        break
      }

      case 'message_discarded': {
        if (!run) break
        for (const id of event.messageIds) {
          run.accumulatedTextByMessage.delete(id)
          run.completedTextByMessage.delete(id)
        }
        let lastText = ''
        for (const value of run.completedTextByMessage.values()) {
          lastText = value
        }
        run.lastCompletedMessageText = lastText
        this.emit({
          type: 'message.discarded',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          messageIds: [...event.messageIds],
          reason: event.reason,
        })
        break
      }

      case 'tool_input_started': {
        if (!run) break
        this.setRunPhase(
          run,
          'preparing_tool',
          { toolUseId: event.toolUseId, toolName: event.toolName, inputBytes: 0 },
          true,
        )
        break
      }

      case 'tool_input_progress': {
        if (!run) break
        this.setRunPhase(
          run,
          'preparing_tool',
          { toolUseId: event.toolUseId, toolName: event.toolName, inputBytes: event.inputBytes },
          true,
        )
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
        this.setRunPhase(run, 'executing_tools', { toolUseId: event.toolUseId, toolName: event.name })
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
        const outputDelta = run.toolOutputRedactor && tool?.toolName === 'Bash'
          ? run.toolOutputRedactor.push(event.toolUseId, event.chunk)
          : event.chunk
        if (tool) tool.progressPreview = (tool.progressPreview + outputDelta).slice(-TOOL_PREVIEW_LENGTH)
        this.emit({
          type: 'tool.progress',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          toolUseId: event.toolUseId,
          toolName: event.toolName ?? tool?.toolName ?? 'unknown',
          outputDelta,
        })
        break
      }

      case 'tool_result': {
        if (!run) break
        const info = run.activeTools.get(event.toolUseId)
        run.activeTools.delete(event.toolUseId)
        run.toolOutputRedactor?.finish(event.toolUseId)
        const output = info?.toolName === 'Bash'
          ? scrubToolOutput(event.result, this.options.model.apiKey)
          : event.result
        this.emit({
          type: 'tool.completed',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          toolUseId: event.toolUseId,
          toolName: info?.toolName ?? 'unknown',
          isError: event.isError,
          outputPreview: output.slice(0, TOOL_PREVIEW_LENGTH),
          ...(event.execution ? { execution: event.execution } : {}),
        })
        if (
          this.lifecycle === 'ready' &&
          this.activeRun === run &&
          !run.compacting &&
          this.getPendingInteractionsForRun(run.runId).length === 0
        ) {
          if (run.activeTools.size === 0) {
            this.setRunPhase(run, 'waiting_model')
          } else if (run.phase === 'executing_tools' && run.phaseDetail?.toolUseId === event.toolUseId) {
            const nextTool = run.activeTools.values().next().value
            if (nextTool) {
              this.setRunPhase(run, 'executing_tools', {
                toolUseId: nextTool.toolUseId,
                toolName: nextTool.toolName,
              })
            }
          }
        }
        break
      }

      case 'run_recovery': {
        if (!run) break
        this.setRunPhase(
          run,
          'recovering_output',
          { attempt: event.attempt, maxAttempts: event.maxAttempts },
          true,
        )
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
        const transition = this.computeNextInteractionState(run)
        this.emitPostInteractionTransition(run, transition)
        if (
          this.lifecycle !== 'ready' ||
          this.activeRun !== run ||
          (run.status as ActiveRunState['status']) === 'cancelling' ||
          this.pendingInteractions.get(event.requestId)?.interaction !== interaction
        ) {
          break
        }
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
        const targetRun = run && run.runId === entry.interaction.runId ? run : null
        const transition = targetRun ? this.computeNextInteractionState(targetRun) : undefined
        this.emit({
          type: 'interaction.resolved',
          sessionId: this.sessionId,
          runId: entry.interaction.runId,
          timestamp: Date.now(),
          interactionId: event.requestId,
          resolution: 'cancelled',
          reason: event.reason,
        })
        if (targetRun && transition) {
          this.emitPostInteractionTransition(targetRun, transition)
        }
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
        if (run.admitted && run.phase === 'waiting_model') {
          this.setRunPhase(run, 'preparing_context')
        }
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
        if (run.admitted && run.phase === 'waiting_model') {
          this.setRunPhase(run, 'preparing_context')
        }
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
        const ref: InvokedSkillRef = {
          name: event.name,
          skillDir: event.skillDir,
          skillFile: event.skillFile,
          trigger: event.trigger,
        }
        const dedupeKey = `${event.name}:${event.trigger}`
        if (!run.invokedSkillsSet.has(dedupeKey)) {
          run.invokedSkillsSet.add(dedupeKey)
          run.invokedSkills.push(ref)
        }
        this.emit({
          type: 'context.skill_invoked',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: Date.now(),
          skill: ref,
        })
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

      case 'submission_validate_request': {
        if (run) {
          // 以最后一次提交为准，校验未通过时不能交付本轮的旧结果。
          run.candidateData = undefined
          run.candidateFiles = []
          void this.validateSubmission(run, event)
        }
        break
      }

      case 'web_tool_request': {
        if (!run) break
        void run.webTools.execute(event.request, this.options.webTools).then(result => {
          if (this.activeRun !== run || this.lifecycle !== 'ready') return
          return this.client.respondWebTool({ threadId: this.threadId, requestId: event.requestId, result })
        }).catch(() => {})
        break
      }

      case 'artifact_verify_request': {
        if (!run || !this.client) break
        const verifier = this.internalDeps?.verifySubmittedFiles
        void (async () => {
          let outcome: { ok: true } | { ok: false; error: string }
          if (!verifier) {
            outcome = { ok: true }
          } else {
            try {
              outcome = await verifier(event.files)
            } catch (err) {
              outcome = { ok: false, error: errorMessage(err) }
            }
          }
          if (!this.client || this.lifecycle !== 'ready') return
          await this.client.respondArtifactVerify({
            threadId: this.threadId,
            requestId: event.requestId,
            ok: outcome.ok,
            ...(!outcome.ok ? { error: outcome.error } : {}),
          }).catch(() => {})
        })()
        break
      }

      case 'attachment_read_request': {
        if (run?.runId === event.runId && run.admitted && run.attachmentController) {
          void this.respondAttachmentRequest(event, run)
        }
        break
      }

      case 'compaction_status': {
        if (!run) break
        const now = Date.now()
        const isCancelled = event.reason === 'cancelled'
        const effectivePhase = event.phase === 'failed' && isCancelled ? 'skipped' : event.phase
        const compacting = effectivePhase === 'started'
        const mappedError =
          effectivePhase === 'failed'
            ? {
                code:
                  event.errorCode !== undefined || event.errorMessage !== undefined
                    ? mapRuntimeErrorCode(event.errorCode, event.errorMessage)
                    : ('model_request_error' as const),
                message: scrubApiKey(event.errorMessage ?? 'Context compaction failed', this.options.model.apiKey),
              }
            : undefined
        run.compacting = compacting
        if (compacting) {
          this.setRunPhase(run, 'compacting')
        }
        if (effectivePhase !== 'started') {
          this.lastCompaction = {
            phase: effectivePhase,
            trigger: event.trigger,
            timestamp: now,
            ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
            ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
            ...(event.ptlTruncatedAttempts !== undefined ? { ptlTruncatedAttempts: event.ptlTruncatedAttempts } : {}),
            ...(event.usage ? { usage: { ...event.usage } } : {}),
            ...(event.reason !== undefined ? { reason: event.reason } : {}),
            ...(mappedError ? { error: mappedError } : {}),
            ...(event.consecutiveFailures !== undefined ? { consecutiveFailures: event.consecutiveFailures } : {}),
            ...(event.circuitBroken !== undefined ? { circuitBroken: event.circuitBroken } : {}),
          }
        }
        this.emit({
          type: 'context.compaction',
          sessionId: this.sessionId,
          runId: run.runId,
          timestamp: now,
          compacting,
          phase: effectivePhase,
          trigger: event.trigger,
          ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
          ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
          ...(event.ptlTruncatedAttempts !== undefined ? { ptlTruncatedAttempts: event.ptlTruncatedAttempts } : {}),
          ...(event.usage ? { usage: { ...event.usage } } : {}),
          ...(event.reason !== undefined ? { reason: event.reason } : {}),
          ...(mappedError ? { error: mappedError } : {}),
          ...(event.consecutiveFailures !== undefined ? { consecutiveFailures: event.consecutiveFailures } : {}),
          ...(event.circuitBroken !== undefined ? { circuitBroken: event.circuitBroken } : {}),
        })
        if (
          !compacting &&
          this.lifecycle === 'ready' &&
          this.activeRun === run &&
          (run.phase === 'compacting' || run.phase === 'retrying_model')
        ) {
          const nextPhase: RunPhase =
            this.getPendingInteractionsForRun(run.runId).length > 0
              ? 'waiting_interaction'
              : run.activeTools.size > 0
                ? 'executing_tools'
                : 'waiting_model'
          const firstActiveTool = nextPhase === 'executing_tools' ? run.activeTools.values().next().value : undefined
          this.setRunPhase(
            run,
            nextPhase,
            firstActiveTool ? { toolUseId: firstActiveTool.toolUseId, toolName: firstActiveTool.toolName } : undefined,
          )
        }
        break
      }

      case 'session_status': {
        if (!run || this.client.capabilities.includes(SDK_SERVER_CAPABILITY_OBSERVABILITY)) break
        const nextCompacting = event.status === 'compacting' ? true : event.status === null && event.permissionMode === undefined ? false : run.compacting
        if (nextCompacting !== run.compacting) {
          const now = Date.now()
          run.compacting = nextCompacting
          if (nextCompacting) {
            this.setRunPhase(run, 'compacting')
          } else {
            this.lastCompaction = {
              phase: 'completed',
              trigger: 'auto',
              timestamp: now,
            }
          }
          this.emit({
            type: 'context.compaction',
            sessionId: this.sessionId,
            runId: run.runId,
            timestamp: now,
            compacting: nextCompacting,
            phase: nextCompacting ? 'started' : 'completed',
            trigger: 'auto',
          })
          if (
            !nextCompacting &&
            this.lifecycle === 'ready' &&
            this.activeRun === run &&
            (run.phase === 'compacting' || run.phase === 'retrying_model')
          ) {
            const nextPhase: RunPhase =
              this.getPendingInteractionsForRun(run.runId).length > 0
                ? 'waiting_interaction'
                : run.activeTools.size > 0
                  ? 'executing_tools'
                  : 'waiting_model'
            const firstActiveTool = nextPhase === 'executing_tools' ? run.activeTools.values().next().value : undefined
            this.setRunPhase(
              run,
              nextPhase,
              firstActiveTool ? { toolUseId: firstActiveTool.toolUseId, toolName: firstActiveTool.toolName } : undefined,
            )
          }
        }
        break
      }

      case 'api_usage': {
        if (!run) break
        const cacheRead = event.usage.cacheReadInputTokens ?? 0
        const cacheCreation = event.usage.cacheCreationInputTokens ?? 0
        run.runUsage.inputTokens += event.usage.inputTokens
        run.runUsage.outputTokens += event.usage.outputTokens
        run.runUsage.cacheReadInputTokens += cacheRead
        run.runUsage.cacheCreationInputTokens += cacheCreation
        this.sessionUsage.inputTokens += event.usage.inputTokens
        this.sessionUsage.outputTokens += event.usage.outputTokens
        this.sessionUsage.cacheReadInputTokens += cacheRead
        this.sessionUsage.cacheCreationInputTokens += cacheCreation
        this.emitUsageUpdated(run, 'message_stop')
        break
      }

      case 'token_usage': {
        if (!run) break
        const current =
          typeof event.data.current === 'number' && Number.isFinite(event.data.current) && event.data.current >= 0
            ? event.data.current
            : run.estimatedContextTokens
        run.estimatedContextTokens = current
        if (typeof event.data.threshold === 'number' && Number.isFinite(event.data.threshold)) {
          run.autoCompactThresholdTokens = event.data.threshold > 0 ? event.data.threshold : undefined
        }
        run.contextWarning =
          event.data.warning === 'approaching' || event.data.warning === 'critical'
            ? event.data.warning
            : 'none'
        const rawPhase = event.data.phase
        const phase: UsageUpdatePhase | undefined =
          rawPhase === 'pre_call' || rawPhase === 'message_stop' || rawPhase === 'post_compact' || rawPhase === 'turn_end'
            ? rawPhase
            : undefined
        this.emitUsageUpdated(run, phase)
        break
      }

      case 'api_retry': {
        if (run) this.discardThinking(run, block => !block.completed)
        const attempt = event.attempt ?? ((run?.retry?.attempt ?? 0) + 1)
        const errorCode: AgentErrorCode | undefined =
          event.errorStatus === 429
            ? 'model_rate_limited'
            : event.errorStatus === 401 || event.errorStatus === 403
              ? 'model_auth_error'
              : event.errorStatus === 408 || event.errorStatus === 504 || event.errorCategory === 'timeout'
                ? 'model_timeout'
                : event.errorCategory === 'connection' || event.errorCategory === 'stream'
                  ? 'stream_interrupted'
                  : event.errorStatus != null && event.errorStatus >= 400
                    ? 'model_request_error'
                    : undefined
        const retryMessage = `Model request retrying (attempt=${attempt}, status=${event.errorStatus ?? 'network'})`
        const now = Date.now()
        if (run && run.admitted) {
          const retryState: RunRetryState = {
            attempt,
            ...(event.maxRetries !== undefined ? { maxRetries: event.maxRetries } : {}),
            ...(event.retryDelayMs !== undefined ? { retryDelayMs: event.retryDelayMs } : {}),
            ...(event.errorStatus !== undefined ? { errorStatus: event.errorStatus } : {}),
            ...(errorCode ? { errorCode } : {}),
            ...(event.errorCategory !== undefined ? { errorCategory: event.errorCategory } : {}),
            message: retryMessage,
            timestamp: now,
          }
          run.retry = retryState
          this.setRunPhase(
            run,
            'retrying_model',
            {
              attempt,
              ...(event.maxRetries !== undefined ? { maxAttempts: event.maxRetries } : {}),
            },
            true,
          )
          if (this.lifecycle === 'ready' && this.activeRun === run) {
            this.emit({
              type: 'model.retry',
              sessionId: this.sessionId,
              runId: run.runId,
              timestamp: now,
              attempt,
              ...(event.maxRetries !== undefined ? { maxRetries: event.maxRetries } : {}),
              ...(event.retryDelayMs !== undefined ? { retryDelayMs: event.retryDelayMs } : {}),
              ...(event.errorStatus !== undefined ? { errorStatus: event.errorStatus } : {}),
              ...(errorCode ? { errorCode } : {}),
              ...(event.errorCategory !== undefined ? { errorCategory: event.errorCategory } : {}),
              message: retryMessage,
            })
          }
        }
        if (this.lifecycle === 'ready') {
          this.emitDiagnostic('warn', retryMessage, errorCode, {
            attempt,
            ...(event.maxRetries !== undefined ? { maxRetries: event.maxRetries } : {}),
            ...(event.retryDelayMs !== undefined ? { retryDelayMs: event.retryDelayMs } : {}),
            ...(event.errorStatus !== undefined ? { errorStatus: event.errorStatus } : {}),
            ...(event.errorCategory !== undefined ? { errorCategory: event.errorCategory } : {}),
          })
        }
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
        if (this.persistenceState.mode === 'disabled') {
          this.armRunDeadline(run, 'turn_ack', this.internalDeps?.terminalAckTimeoutMs ?? DEFAULT_TERMINAL_ACK_TIMEOUT_MS)
        }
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
    const errMsg = scrubApiKey(
      `Runtime process exited unexpectedly (code=${String(info.code)}, signal=${String(info.signal)})`,
      this.options.model.apiKey,
    )
    const stderrTail = scrubApiKey(info.stderrTail ?? '', this.options.model.apiKey).slice(-4096).trim()
    this.invalidateRuntime(new AgentSdkError('runtime_crashed', errMsg), {
      exitCode: info.code, signal: info.signal, stderrTail,
    })
  }

  private handleControlTimeout(error: AgentSdkError): void {
    if (!this.invalidateRuntime(error)) return
    this.emitDiagnostic('error', error.message, error.code, { ...error.timeout })
  }

  private invalidateRuntime(
    error: AgentSdkError,
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null; stderrTail: string },
  ): boolean {
    if (this.lifecycle !== 'ready' || this.runtimeExitSettlingPromise) return false
    this.clearReadyTimer()
    this.lifecycle = 'unavailable'
    this.lifecycleError = { code: error.code, message: error.message }
    this.runtimeExitSettlingPromise = this.settleRuntimeExit(error, exit)
    return true
  }

  private async settleRuntimeExit(
    error: AgentSdkError,
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null; stderrTail: string },
  ): Promise<void> {
    this.attachmentPreparation?.controller.abort()
    await this.attachmentPreparation?.done.catch(() => {})
    let reclaimed = false
    try {
      await this.reclaimRuntime()
      reclaimed = true
    } catch (err) {
      this.emitDiagnostic('error', `Runtime exit cleanup failed: ${errorMessage(err)}`)
    }

    const run = this.activeRun
    if (run) {
      this.expireInteractions(run.runId, error.code)
      if (this.persistenceState.mode !== 'disabled') {
        await this.reconcilePersistedRunAfterTransportLoss(run, error)
      } else if (error.timeout?.phase === 'turn_ack' && (run.turnFinished || run.outcome)) {
        const outcome = run.turnFinished ? this.outcomeFromTurnFinished(run.turnFinished, error.message) : run.outcome!
        this.finalizeActiveRun(!run.turnFinished && run.status === 'cancelling' && outcome.status === 'completed'
          ? { status: 'cancelled' } : outcome)
      } else {
        this.finalizeActiveRun({
          status: 'interrupted',
          error: { code: error.code, message: error.message },
        })
      }
      await run.settledPromise
    }

    if (reclaimed) {
      if (!this.logId) {
        await this.snapshotStore?.discardAll().catch(err => {
          this.emitDiagnostic('error', `Attachment cleanup failed: ${errorMessage(err)}`, 'session_persistence_failed')
        })
      }
      this.releaseResources()
    }

    if (this.startupSettled && exit?.stderrTail && (this.lifecycle === 'unavailable' || this.lifecycle === 'closing')) {
      this.emitDiagnostic('error', error.message, error.code, exit)
    }
    if (this.lifecycle === 'unavailable' && this.startupSettled) {
      this.emit({
        type: 'session.state',
        sessionId: this.sessionId,
        timestamp: Date.now(),
        state: 'unavailable',
        error: this.lifecycleError ?? { code: error.code, message: error.message },
      })
    }
  }

  private async reconcilePersistedRunAfterTransportLoss(run: ActiveRunState, error: AgentSdkError): Promise<void> {
    if (this.activeRun !== run) return

    if (run.turnFinished) {
      this.markRunAdmitted(run)
      this.finalizeActiveRun(this.outcomeFromTurnFinished(run.turnFinished, error.message))
      return
    }

    const inspected = this.logId
      ? inspectJournalRunForRecovery(this.sdkPaths, this.sessionId, this.logId, run.runId)
      : { foundJournal: false, matchingLog: false, hasTurnStarted: false }

    if (run.ownsAttachments && this.snapshotStore && inspected.matchingLog && (!inspected.hasTurnStarted || inspected.turnFinishedStatus)) {
      try {
        if (inspected.turnFinishedStatus === 'completed') await this.snapshotStore.complete(run.runId)
        else await this.snapshotStore.discard(run.runId)
      } catch (err) {
        this.emitDiagnostic('error', `Attachment recovery failed: ${errorMessage(err)}`, 'session_persistence_failed')
      }
    }

    if (!run.admitted && !inspected.hasTurnStarted) {
      this.activeRun?.webTools.abort()
      this.activeRun = null
      run.admittedDoneResolve?.()
      run.settleResolve()
      run.rejectAdmission?.(error)
      return
    }

    this.markRunAdmitted(run)
    const status = inspected.turnFinishedStatus ?? 'interrupted'
    if (status === 'completed' || status === 'cancelled') {
      this.finalizeActiveRun({ status })
      return
    }
    const detail = inspected.errorMessage ?? error.message
    this.finalizeActiveRun({
      status,
      error: {
        code: status === 'interrupted' && !inspected.errorCode
          ? error.code
          : mapRuntimeErrorCode(inspected.errorCode, detail),
        message: scrubApiKey(detail, this.options.model.apiKey),
      },
    })
  }

  private discardThinking(
    run: ActiveRunState,
    matches: (block: ThinkingBlock) => boolean,
  ): void {
    const blockIds: string[] = []
    for (const [id, block] of run.thinkingBlocks) {
      if (!matches(block)) continue
      run.thinkingBlocks.delete(id)
      run.thinkingRedactor?.finish(id)
      blockIds.push(id)
    }
    if (blockIds.length > 0) {
      this.emit({ type: 'thinking.discarded', sessionId: this.sessionId, runId: run.runId, timestamp: Date.now(), blockIds })
    }
  }

  private finalizeActiveRun(outcome: {
    status: RunResult['status']
    error?: { code: AgentErrorCode; message: string }
  }): void {
    const run = this.activeRun
    if (!run) return
    if (run.attachmentFinalizing) return
    run.attachmentController?.abort()
    if (run.ownsAttachments && this.snapshotStore && (run.turnFinished || !this.logId)) {
      run.attachmentFinalizing = true
      const store = this.snapshotStore
      const finalize = async () => {
        const status = run.turnFinished?.persistenceFailed && this.logId
          ? this.getAttachmentRunStatus(run.runId).status
          : outcome.status
        if (status === 'completed') await store.complete(run.runId)
        else if (status) await store.discard(run.runId)
      }
      void finalize().then(() => this.finishActiveRun(run, outcome), error => {
        this.finishActiveRun(run, {
          status: 'failed',
          error: { code: 'session_persistence_failed', message: scrubApiKey(errorMessage(error), this.options.model.apiKey) },
        })
      })
      return
    }
    this.finishActiveRun(run, outcome)
  }

  private async respondAttachmentRequest(event: AttachmentReadRequest, run: ActiveRunState): Promise<void> {
    const signal = run.attachmentController!.signal
    if (signal.aborted) return
    const respond = async (reply: AttachmentReadReply) => {
      if (this.activeRun !== run || signal.aborted || this.lifecycle !== 'ready') return
      await this.client.respondAttachmentRead({ threadId: this.threadId, requestId: event.requestId, reply }).catch(() => {})
    }
    if (run.attachmentReadCount >= MAX_CONCURRENT_ATTACHMENT_READS) {
      await respond({ ok: false, error: 'Too many concurrent attachment reads. Retry after another read finishes.' })
      return
    }
    run.attachmentReadCount++
    let reply: AttachmentReadReply
    try {
      if (this.internalDeps?.readAttachment) {
        reply = await this.internalDeps.readAttachment({
          requestId: event.requestId, runId: event.runId, attachmentId: event.attachmentId, selection: event.selection,
        }, signal)
      } else {
        const resolved = await this.getSnapshotStore().resolve(event.attachmentId, run.runId)
        if (!resolved) throw new Error('Attachment is unavailable in this session')
        if (event.selection.pdf_mode === 'native' && this.options.model.inputCapabilities?.nativePdf !== true) {
          throw new Error('Native PDF input is not enabled for this session')
        }
        reply = await readAttachmentSnapshot(resolved.path, event.selection, signal, this.internalDeps?.runtimePath)
        if (reply.ok && reply.content.some(item => item.type === 'image')
            && this.options.model.inputCapabilities?.images !== true) {
          throw new Error('Model image input is not enabled for this session')
        }
      }
    } catch (error) {
      reply = { ok: false, error: scrubApiKey(errorMessage(error), this.options.model.apiKey).slice(0, 2048) || 'Attachment read failed' }
    } finally {
      run.attachmentReadCount--
    }
    await respond(reply)
  }

  private finishActiveRun(run: ActiveRunState, outcome: {
    status: RunResult['status']
    error?: { code: AgentErrorCode; message: string }
  }): void {
    if (this.activeRun !== run) return

    this.discardThinking(run, block => !block.completed)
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
      ...(run.usage ? { usage: run.usage } : {}),
      ...(run.persistenceError ? { persistenceError: run.persistenceError } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
    }

    // Interaction callbacks still belong to this run. Accept new work at its terminal event.
    this.expireInteractions(run.runId, 'run_ended')
    this.activeRun?.webTools.abort()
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
    this.clearReadyTimer()
    this.lifecycle = 'unavailable'
    const error = { code: 'protocol_mismatch' as const, message: scrubApiKey(message, this.options.model.apiKey) }
    this.lifecycleError = error
    if (this.activeRun && !this.activeRun.admitted) {
      const run = this.activeRun
      this.activeRun?.webTools.abort()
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
    if (!this.ephemeralArtifactsDir || this.ephemeralDirReleased) return
    this.ephemeralDirReleased = true
    removeEphemeralArtifactsDir(this.sdkPaths, this.ephemeralArtifactsDir)
  }

  private emitDiagnostic(
    level: 'info' | 'warn' | 'error',
    message: string,
    code?: AgentErrorCode,
    details?: Record<string, unknown>,
    includeRunId = true,
  ): void {
    if (this.lifecycle === 'ready' && this.startupSettled && !this.readyEmitted) {
      this.flushPendingReadyEvent()
    }
    const scrubbedDetails = details ? scrubDetailsRecord(details, this.options.model.apiKey) : undefined
    this.emit({
      type: 'diagnostic',
      sessionId: this.sessionId,
      ...(includeRunId && this.activeRun ? { runId: this.activeRun.runId } : {}),
      timestamp: Date.now(),
      level,
      ...(code ? { code } : {}),
      message: scrubApiKey(message, this.options.model.apiKey),
      ...(scrubbedDetails && Object.keys(scrubbedDetails).length > 0 ? { details: scrubbedDetails } : {}),
    })
  }

  private emit(event: EventPayload): void {
    this.pendingEmitQueue.push(event)
    if (this.eventsStaged || this.isDrainingEmitQueue) return
    this.isDrainingEmitQueue = true
    try {
      while (this.pendingEmitQueue.length > 0) {
        const next = this.pendingEmitQueue.shift()!
        const sequence = ++this.sequence
        const fullEvent = { ...next, sessionInstanceId: this.sessionInstanceId, sequence } as AgentEvent
        const subscriberSnapshot = Array.from(this.listeners.keys())
        const deliver = (fn: (ev: AgentEvent) => void, label: string): void => {
          try {
            fn(structuredClone(fullEvent))
          } catch (err) {
            // Isolate host callback failures; never interrupt agent execution.
            try {
              console.error(`[loom-agent-sdk] ${label} callback threw:`, scrubApiKey(errorMessage(err), this.options.model.apiKey))
            } catch {
              /* ignore */
            }
          }
        }
        deliver(this.options.onEvent, 'onEvent')
        for (const token of subscriberSnapshot) {
          const listener = this.listeners.get(token)
          if (!listener) continue
          deliver(listener, 'subscribe')
        }
      }
    } finally {
      this.isDrainingEmitQueue = false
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
