import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { AttachmentStore } from '../attachmentStore.js'
import { readAttachmentSnapshot } from '../attachmentReader.js'
import { MAX_CONCURRENT_ATTACHMENT_READS, MAX_NATIVE_PDF_ATTACHMENT_BYTES, NATIVE_PDF_HOST_REFERENCE, SDK_ATTACHMENT_CAPABILITY, type AttachmentReadReply } from '../attachmentProtocol.js'
import { posix } from 'node:path'
import { emitStartupProgress, throwIfStartupAborted } from '../appServerClient.js'
import { normalizeBaseUrl } from '../env.js'
import { AgentSdkError, errorMessage, mapRuntimeErrorCode, scrubApiKey, scrubToolOutput, ToolOutputRedactor } from '../errors.js'
import { validateOptionalExecutionTarget } from '../executionTarget.js'
import {
  deriveSdkStoragePathsFromLoomRoot,
  normalizePathKey,
  resolveAccountKeyFromUserId,
  validateSessionIdInput,
} from '../internalDeps.js'
import { hasExited, waitForExit } from '../processTree.js'
import {
  BRIDGE_METHODS,
  BRIDGE_CAPABILITY_WEB_TOOLS,
  BRIDGE_PROTOCOL_VERSION,
  BridgeAttachmentStatusResultSchema,
  BridgeContainerToHostFrameSchema,
  BridgeHistoryAttachmentIdentityResultSchema,
  BridgeInitializeResultSchema,
  BridgeWorkspaceCheckResultSchema,
  DEFAULT_BRIDGE_INIT_TIMEOUT_MS,
  type BridgeArtifactVerifyReqFrame,
  type BridgeAttachmentReadReqFrame,
  type BridgeResponseFrame,
  type BridgeWebToolRequest,
} from '../protocol/bridgeV1.js'
import {
  DEFAULT_CANCEL_SETTLE_TIMEOUT_MS,
  DEFAULT_CONTROL_RPC_TIMEOUT_MS,
  DEFAULT_INITIALIZE_TIMEOUT_MS,
  DEFAULT_PERMISSION_RESPOND_TIMEOUT_MS,
  DEFAULT_SESSION_DELETE_TIMEOUT_MS,
  DEFAULT_SESSION_RESUME_TIMEOUT_MS,
  DEFAULT_THREAD_START_TIMEOUT_MS,
  DEFAULT_TURN_ADMISSION_TIMEOUT_MS,
  ModelConfigSchema,
  SessionRuntimeTimeoutsSchema,
} from '../protocol/v1.js'
import type { WorkspaceHistoryBinding } from '../protocol/workspaceScope.js'
import { SessionStartupCleanupError } from '../sessionOwner.js'
import {
  hasPersistedSessionState,
  inspectLatestJournalRunBySessionId,
  inspectJournalRunForRecovery,
  listPersistedSessions,
  readAccountSessionMessages,
  readSessionMessages,
  validateHistoryLimitTurns,
} from '../sessionStore.js'
import { SKILL_CATALOG_WAIT_MS } from '../skillCatalog.js'
import { MAX_SKILLS_DIRS } from '../skillsStore.js'
import type {
  AgentErrorCode,
  AgentEvent,
  AgentSession,
  ArtifactFileRef,
  DockerExecutionTarget,
  DockerWorkspaceCheckOptions,
  DockerWorkspaceCheckResult,
  InteractionResponse,
  ModelConfig,
  PersistedSessionSummary,
  PersistedTurn,
  ResponseReceipt,
  ResumeAgentSessionOptions,
  ResumedAgentSession,
  RunInput,
  RunOptions,
  RunResult,
  RuntimeTimeoutDetails,
  SessionOptions,
  SessionPersistenceMode,
  SessionStartupProgress,
  SessionState,
  SkillsStatus,
} from '../types.js'
import { configuredWebTools, WebToolRun } from '../webTools.js'
import { SDK_VERSION } from '../version.js'
import { HostLlmProxy } from './hostLlmProxy.js'
import { attachBoundedNdjsonReader, PriorityNdjsonWriter } from './priorityWriter.js'
import { DockerCliAdapter, type ContainerRuntimeAdapter } from './runtimeAdapter.js'
import {
  resolveDockerWorkspaceRoot,
  resolveOfflineHistoryWorkspaceSourceHash,
  verifyAndMapContainerArtifactOnHost,
  verifyDockerExecutionTarget,
  type VerifiedDockerTarget,
} from './targetVerifier.js'

export interface InternalContainerDeps {
  adapter?: ContainerRuntimeAdapter
  fetchImpl?: typeof fetch
  hostPlatform?: NodeJS.Platform
  packageRoot?: string
  explicitBundleDir?: string
  skipBundleHostSourceCheck?: boolean
  stageEvents?: boolean
}

interface PendingBridgeRpc {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

class BridgeReplyError extends AgentSdkError {}

interface InFlightHostRun {
  webTools: WebToolRun
  runId?: string
  preparedRunId?: string
  preparingAttachments?: boolean
  attachmentController?: AbortController
  attachmentPreparation?: Promise<unknown>
  accumulatedText: string
  resolveAdmission: (val: { runId: string }) => void
  rejectAdmission: (err: Error) => void
  resolveRun?: (res: RunResult) => void
  verifiedArtifactsByContainerPath: Map<string, ArtifactFileRef>
  toolOutputRedactor: ToolOutputRedactor
  thinkingRedactor?: ToolOutputRedactor
}

const MAX_STDERR_TAIL_CHARS = 8192
const OPEN_SESSION_RPC_MARGIN_MS = 5_000
const MAX_TIMER_DELAY_MS = 2_147_483_647
const activeContainerPersistedLeases = new Set<string>()
const activeContainerDeleteLeases = new Set<string>()

function containerStateKey(verified: VerifiedDockerTarget): string {
  return verified.realHostStateDir
    ? `hostState:${normalizePathKey(verified.realHostStateDir)}`
    : `container:${verified.lockedContainerId}:${verified.stateHomeDir}`
}

function makeContainerLeaseKey(verified: VerifiedDockerTarget, accountKey: string | undefined, sessionId: string): string {
  return `${containerStateKey(verified)}\0${accountKey ?? ''}\0${sessionId}`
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

export function validateContainerSessionInputs(options: SessionOptions): {
  target: DockerExecutionTarget
  persistenceMode: SessionPersistenceMode
  permissionMode: 'default' | 'bypassPermissions'
  sessionId?: string
  accountKey?: string
  normalizedModel: ModelConfig
} {
  if (options?.validateSubmittedResult !== undefined) {
    throw new AgentSdkError('invalid_config', 'validateSubmittedResult is supported only by local sessions')
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'SessionOptions are required')
  }
  configuredWebTools(options.webTools)
  if (typeof options.onEvent !== 'function') {
    throw new AgentSdkError('invalid_config', 'SessionOptions.onEvent callback is required')
  }
  if (options.onStartupProgress !== undefined && typeof options.onStartupProgress !== 'function') {
    throw new AgentSdkError('invalid_config', 'SessionOptions.onStartupProgress must be a function when provided')
  }
  validateSignal(options.signal, 'SessionOptions.signal')

  if (!options.executionTarget || options.executionTarget.kind !== 'docker') {
    throw new AgentSdkError('invalid_config', 'Expected executionTarget.kind === "docker"')
  }

  const persistenceMode: SessionPersistenceMode = options.persistence ?? 'create_or_resume'
  if (persistenceMode !== 'disabled' && persistenceMode !== 'create_or_resume' && persistenceMode !== 'resume_only') {
    throw new AgentSdkError('invalid_config', 'persistence must be "disabled", "create_or_resume", or "resume_only"')
  }
  const permissionMode = options.permissionMode ?? 'default'
  if (permissionMode !== 'default' && permissionMode !== 'bypassPermissions') {
    throw new AgentSdkError('invalid_config', 'permissionMode must be "default" or "bypassPermissions"')
  }
  if (persistenceMode === 'resume_only' && options.sessionId === undefined) {
    throw new AgentSdkError('invalid_config', 'sessionId is required when persistence is "resume_only"')
  }
  const sessionId = options.sessionId !== undefined ? validateSessionIdInput(options.sessionId) : undefined
  const accountKey = resolveAccountKeyFromUserId(options.userId)

  if (options.runtimeTimeouts !== undefined) {
    const parsedTimeouts = SessionRuntimeTimeoutsSchema.safeParse(options.runtimeTimeouts)
    if (!parsedTimeouts.success) {
      throw new AgentSdkError('invalid_config', `Invalid runtimeTimeouts: ${parsedTimeouts.error.message}`)
    }
  }

  const parsedModel = ModelConfigSchema.safeParse(options.model)
  if (!parsedModel.success) {
    throw new AgentSdkError('invalid_config', `Invalid model configuration: ${parsedModel.error.message}`)
  }
  let baseUrl: string
  try {
    baseUrl = normalizeBaseUrl(parsedModel.data.baseUrl)
  } catch (err) {
    throw new AgentSdkError('invalid_config', errorMessage(err), err)
  }

  if (typeof options.workspaceRoot !== 'string' || !options.workspaceRoot.trim()) {
    throw new AgentSdkError('invalid_config', 'workspaceRoot must be a non-empty POSIX path in container mode')
  }
  if (options.instructions !== undefined && typeof options.instructions !== 'string') {
    throw new AgentSdkError('invalid_config', 'instructions must be a string')
  }
  if (options.domainKnowledgeMode !== undefined) {
    if (options.domainKnowledgeMode !== 'hybrid' && options.domainKnowledgeMode !== 'strict') {
      throw new AgentSdkError('invalid_config', 'domainKnowledgeMode must be "hybrid" or "strict"')
    }
    if (!options.domainKnowledgeDir) {
      throw new AgentSdkError('invalid_config', 'domainKnowledgeMode requires domainKnowledgeDir')
    }
  }
  if (options.skillsDirs !== undefined) {
    if (!Array.isArray(options.skillsDirs) || options.skillsDirs.length < 1 || options.skillsDirs.length > MAX_SKILLS_DIRS) {
      throw new AgentSdkError('invalid_config', `skillsDirs must be an array of 1 to ${MAX_SKILLS_DIRS} container directory paths`)
    }
  }

  return {
    target: options.executionTarget,
    persistenceMode,
    permissionMode,
    ...(sessionId ? { sessionId } : {}),
    ...(accountKey ? { accountKey } : {}),
    normalizedModel: { ...parsedModel.data, baseUrl, thinking: parsedModel.data.thinking || undefined },
  }
}

function buildBridgeExecEnv(verified: VerifiedDockerTarget): Record<string, string> {
  return {
    ...verified.sanitizedEnv,
    HOME: verified.stateHomeDir,
    IS_SANDBOX: verified.assumeSandbox ? '1' : '0',
    LOOM_BRIDGE_PROTOCOL: BRIDGE_PROTOCOL_VERSION,
    LOOM_BRIDGE_BUNDLE_DIR: verified.bundleMountPath,
  }
}

function parseBridgeInitialization(raw: unknown) {
  const parsed = BridgeInitializeResultSchema.safeParse(raw)
  if (!parsed.success) {
    throw new AgentSdkError('protocol_mismatch', `Invalid bridge/initialize response: ${parsed.error.message}`)
  }
  if (parsed.data.sdkVersion !== SDK_VERSION) {
    throw new AgentSdkError(
      'protocol_mismatch',
      `Container bridge version (${parsed.data.sdkVersion}) does not match host SDK (${SDK_VERSION})`,
    )
  }
  return parsed.data
}

function verifiedWorkspaceBinding(target: VerifiedDockerTarget): WorkspaceHistoryBinding {
  return {
    containerWorkspaceRoot: target.normalizedWorkspaceRoot,
    hostWorkspaceSourceHash: target.hostWorkspaceSourceHash,
    ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
  }
}

function offlineWorkspaceBinding(
  target: DockerExecutionTarget | undefined,
  workspaceRoot: string | undefined,
  hostPlatform?: NodeJS.Platform,
): WorkspaceHistoryBinding | undefined {
  if (!target || workspaceRoot === undefined) return undefined
  return {
    containerWorkspaceRoot: workspaceRoot,
    hostWorkspaceSourceHash: resolveOfflineHistoryWorkspaceSourceHash(target, workspaceRoot, hostPlatform),
    ...(target.workspaceId !== undefined ? { workspaceId: target.workspaceId } : {}),
  }
}

export class ContainerSessionProxy implements AgentSession {
  readonly sessionId: string
  private stateSnapshot: SessionState
  private readonly listeners = new Set<(event: AgentEvent) => void>()
  private readonly stagedEvents: AgentEvent[] = []
  private eventsStaged = false
  private readyFlushTimer: ReturnType<typeof setTimeout> | null = null
  private nextRpcId = 1
  private readonly pendingRpcs = new Map<number, PendingBridgeRpc>()
  private inFlightRun: InFlightHostRun | null = null
  private disposePromise: Promise<void> | null = null
  private procExited = false
  private transportDisconnected = false
  private stderrTail = ''
  private leaseReleased = false
  private snapshotStore?: AttachmentStore
  private readonly attachmentReads = new Map<string, AbortController>()

  private constructor(
    sessionId: string,
    initialState: SessionState,
    private readonly options: SessionOptions,
    private readonly normalizedModel: ModelConfig,
    private readonly verifiedTarget: VerifiedDockerTarget,
    private readonly accountKey: string | undefined,
    private readonly leaseKey: string | undefined,
    private readonly proc: ChildProcess,
    private readonly writer: PriorityNdjsonWriter,
    private readonly llmProxy: HostLlmProxy | null,
    private readonly hostPlatform: NodeJS.Platform,
    private readonly supportsAttachments: boolean,
    private readonly attachmentLogId?: string,
  ) {
    this.sessionId = sessionId
    this.stateSnapshot = structuredClone(initialState)
    this.listeners.add(options.onEvent)
  }

  static async create(
    options: SessionOptions,
    internalDeps?: InternalContainerDeps,
  ): Promise<ContainerSessionProxy> {
    const validated = validateContainerSessionInputs(options)
    const opened = await ContainerSessionProxy.openInternal({
      mode: 'create',
      options,
      validated,
      internalDeps,
    })
    return opened.session
  }

  static async resume(
    options: ResumeAgentSessionOptions,
    internalDeps?: InternalContainerDeps,
  ): Promise<{ session: ContainerSessionProxy; turns: PersistedTurn[]; nextCursor: string | null }> {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new AgentSdkError('invalid_config', 'resumeAgentSession options with sessionId are required')
    }
    const { historyLimitTurns, ...rest } = options
    const limitTurns = validateHistoryLimitTurns(historyLimitTurns, 'resumeAgentSession.historyLimitTurns')
    const sessionOptions: SessionOptions = { ...rest, persistence: 'resume_only' }
    const validated = validateContainerSessionInputs(sessionOptions)
    const opened = await ContainerSessionProxy.openInternal({
      mode: 'resume',
      options: sessionOptions,
      validated,
      limitTurns,
      internalDeps,
    })
    return {
      session: opened.session,
      turns: opened.turns ?? [],
      nextCursor: opened.nextCursor ?? null,
    }
  }

  private static async openInternal(params: {
    mode: 'create' | 'resume'
    options: SessionOptions
    validated: ReturnType<typeof validateContainerSessionInputs>
    limitTurns?: number
    internalDeps?: InternalContainerDeps
  }): Promise<{ session: ContainerSessionProxy; turns?: PersistedTurn[]; nextCursor?: string | null }> {
    const { mode, options, validated, limitTurns, internalDeps } = params
    const signal = options.signal
    throwIfStartupAborted(signal)

    const adapter = internalDeps?.adapter ?? new DockerCliAdapter(validated.target.dockerBinary ?? 'docker')
    const hostPlatform = internalDeps?.hostPlatform ?? process.platform

    const verifiedTarget = await verifyDockerExecutionTarget({
      target: validated.target,
      workspaceRoot: options.workspaceRoot,
      outputDir: options.outputDir,
      domainKnowledgeDir: options.domainKnowledgeDir,
      skillsDirs: options.skillsDirs,
      redactApiKey: validated.normalizedModel.apiKey,
      adapter,
      hostPlatform,
      packageRoot: internalDeps?.packageRoot,
      explicitBundleDir: internalDeps?.explicitBundleDir,
      skipBundleHostSourceCheck: internalDeps?.skipBundleHostSourceCheck,
      signal,
    })

    const effectiveSessionId = validated.sessionId ?? randomUUID().replace(/-/g, '').slice(0, 24)
    const leaseKey = validated.persistenceMode !== 'disabled'
      ? makeContainerLeaseKey(verifiedTarget, validated.accountKey, effectiveSessionId)
      : undefined

    if (leaseKey) {
      if (activeContainerPersistedLeases.has(leaseKey) || activeContainerDeleteLeases.has(leaseKey)) {
        throw new AgentSdkError('session_busy', `Another active session or delete already holds persisted session "${effectiveSessionId}"`)
      }
      activeContainerPersistedLeases.add(leaseKey)
    }

    let child: ChildProcess | undefined
    let proxy: ContainerSessionProxy | undefined
    let bootstrapActive = true
    try {
      const spawnStart = performance.now()
      emitStartupProgress(options.onStartupProgress, { phase: 'spawn', status: 'started', elapsedMs: 0 })
      const bridgeProcess = await adapter.spawnExec({
        containerId: verifiedTarget.lockedContainerId,
        user: verifiedTarget.user,
        env: buildBridgeExecEnv(verifiedTarget),
        command: posix.join(verifiedTarget.bundleMountPath, 'loom-bridge'),
        signal,
      })
      child = bridgeProcess
      emitStartupProgress(options.onStartupProgress, {
        phase: 'spawn',
        status: 'completed',
        elapsedMs: Math.round(performance.now() - spawnStart),
      })

      if (!child.stdin || !child.stdout) {
        throw new AgentSdkError('runtime_unavailable', 'Container exec did not provide stdin/stdout pipes')
      }

      const bootstrapPending = new Map<number, PendingBridgeRpc & { expireIfPastDeadline: () => boolean }>()
      let bootstrapFailure: AgentSdkError | undefined
      const failBootstrap = (err: AgentSdkError) => {
        if (!bootstrapActive) return
        bootstrapFailure = err
        bootstrapActive = false
        for (const pending of bootstrapPending.values()) pending.reject(err)
        bootstrapPending.clear()
      }
      const writer = new PriorityNdjsonWriter(child.stdin, (err) => {
        if (proxy) proxy.handleTransportFailure(`Container stdin failed: ${err.message}`)
        else failBootstrap(new AgentSdkError('runtime_unavailable', `Container stdin failed: ${err.message}`, err))
      })
      const llmProxy = verifiedTarget.networkMode === 'host-proxy'
        ? new HostLlmProxy(validated.normalizedModel, writer, internalDeps?.fetchImpl, (id, signal) => {
            if (!proxy) throw new Error('Attachment session is not ready')
            return proxy.readNativePdfForModel(id, signal)
          })
        : null

      let stderrTail = ''
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data', (chunk: string) => {
        stderrTail = scrubApiKey(stderrTail + chunk, validated.normalizedModel.apiKey).slice(-MAX_STDERR_TAIL_CHARS)
        if (proxy) proxy.stderrTail = stderrTail
      })
      const bridgeExitError = (code: number | null, sig: NodeJS.Signals | null) => {
        const diag = stderrTail.trim() ? ` (stderr: ${stderrTail.trim().slice(-1024)})` : ''
        return new AgentSdkError(
          'runtime_unavailable',
          `Container bridge exited during startup (code=${String(code)}, signal=${String(sig)})${diag}`,
        )
      }
      const assertBridgeRunning = () => {
        if (bootstrapFailure) throw bootstrapFailure
        if (hasExited(bridgeProcess)) throw bridgeExitError(bridgeProcess.exitCode, bridgeProcess.signalCode)
      }

      const earlyEvents: AgentEvent[] = []

      attachBoundedNdjsonReader({
        stream: child.stdout,
        onLine: (line) => {
          if (proxy) {
            proxy.handleInboundLine(line)
            return
          }
          if (!bootstrapActive || signal?.aborted) return
          let parsedJson: unknown
          try {
            parsedJson = JSON.parse(line)
          } catch {
            failBootstrap(new AgentSdkError('protocol_mismatch', 'Invalid JSON from container bridge during startup'))
            return
          }
          const parsedFrame = BridgeContainerToHostFrameSchema.safeParse(parsedJson)
          if (!parsedFrame.success) {
            failBootstrap(new AgentSdkError('protocol_mismatch', `Malformed frame from container bridge: ${parsedFrame.error.message}`))
            return
          }
          const frame = parsedFrame.data
          if (frame.kind === 'res') {
            const pending = bootstrapPending.get(frame.id)
            if (!pending || pending.expireIfPastDeadline()) return
            if (frame.ok) {
              pending.resolve(frame.result)
            } else {
              const timeout = frame.error?.timeout
              const phase = timeout?.phase
              const startupTimeout: RuntimeTimeoutDetails | undefined = timeout && (phase === 'spawn' || phase === 'initialize' || phase === 'thread_start' || phase === 'restore')
                ? { ...timeout, phase }
                : undefined
              pending.reject(
                new AgentSdkError(
                  (frame.error?.code as AgentErrorCode) ?? 'runtime_unavailable',
                  scrubApiKey(frame.error?.message ?? 'Bridge startup request failed', validated.normalizedModel.apiKey),
                  undefined,
                  startupTimeout,
                ),
              )
            }
          } else if (frame.kind === 'evt') {
            if (frame.channel === 'startup.progress') {
              emitStartupProgress(options.onStartupProgress, frame.payload as SessionStartupProgress)
            } else if (frame.channel === 'agent.event') {
              earlyEvents.push(frame.payload as AgentEvent)
            }
          } else if (frame.kind === 'llm.req') {
            llmProxy?.handleRequest(frame)
          } else if (frame.kind === 'llm.abort') {
            llmProxy?.handleAbort(frame)
          }
        },
        onError: (err) => {
          if (proxy) {
            proxy.handleTransportFailure(`Container stdout error: ${err.message}`)
          } else {
            failBootstrap(new AgentSdkError('runtime_unavailable', `Container stdout failed: ${err.message}`, err))
          }
        },
      })

      // Drain stdout before reconciling. A terminal frame may still be buffered at exit.
      child.on('close', (code, sig) => {
        if (proxy) {
          proxy.handleProcessExit(code, sig)
        } else if (bootstrapActive) {
          failBootstrap(bridgeExitError(code, sig))
        }
      })

      let bootRpcSeq = 1
      const callBootstrapRpc = (
        method: string,
        rpcParams: Record<string, unknown>,
        phase: 'initialize' | 'thread_start' | 'restore',
        budgetMs: number,
      ): Promise<unknown> => {
        throwIfStartupAborted(signal)
        assertBridgeRunning()
        const id = bootRpcSeq++
        return new Promise((resolvePromise, rejectPromise) => {
          const startedAt = performance.now()
          let timer: ReturnType<typeof setTimeout> | undefined
          const finish = () => {
            bootstrapPending.delete(id)
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
          }
          const reject = (err: Error) => {
            finish()
            bootstrapActive = false
            rejectPromise(err)
          }
          const onAbort = () => reject(new AgentSdkError('session_closed', 'Container session startup was aborted'))
          const expireIfPastDeadline = (elapsedMs = performance.now() - startedAt): boolean => {
            if (elapsedMs < budgetMs) return false
            reject(new AgentSdkError(
              'model_timeout',
              `Container RPC ${method} timed out after ${budgetMs}ms`,
              undefined,
              { phase, budgetMs, elapsedMs: Math.round(elapsedMs) },
            ))
            return true
          }
          const checkDeadline = () => {
            const elapsedMs = performance.now() - startedAt
            if (expireIfPastDeadline(elapsedMs)) return
            // Node runs timers beyond the signed 32-bit limit after 1 ms.
            timer = setTimeout(checkDeadline, Math.min(MAX_TIMER_DELAY_MS, Math.ceil(budgetMs - elapsedMs)))
            timer.unref?.()
          }
          bootstrapPending.set(id, {
            resolve: (val) => {
              finish()
              resolvePromise(val)
            },
            reject,
            expireIfPastDeadline,
          })
          signal?.addEventListener('abort', onAbort, { once: true })
          checkDeadline()
          if (bootstrapActive) writer.writeControl({ kind: 'req', id, method, params: rpcParams })
        })
      }

      // 1. bridge/initialize
      const rawInit = await callBootstrapRpc(
        BRIDGE_METHODS.initialize,
        {
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          sdkVersion: SDK_VERSION,
          networkMode: verifiedTarget.networkMode,
          ...(verifiedTarget.setupScript ? { setupScript: verifiedTarget.setupScript } : {}),
        },
        'initialize',
        options.runtimeTimeouts?.initializeMs ?? DEFAULT_BRIDGE_INIT_TIMEOUT_MS,
      )
      const bridgeInit = parseBridgeInitialization(rawInit)
      const bridgeCapabilities = bridgeInit.capabilities
      const webTools = configuredWebTools(options.webTools)
      if (webTools.length && !bridgeCapabilities.includes(BRIDGE_CAPABILITY_WEB_TOOLS)) {
        throw new AgentSdkError('protocol_mismatch', 'Container bridge does not support host web tools')
      }

      // 2. session/create or session/resume (never send real apiKey in host-proxy mode!)
      const modelForContainer: ModelConfig = verifiedTarget.networkMode === 'host-proxy'
        ? { ...validated.normalizedModel, apiKey: 'host-proxy-managed-credential' }
        : validated.normalizedModel.inputCapabilities?.nativePdf
          ? { ...validated.normalizedModel, inputCapabilities: { ...validated.normalizedModel.inputCapabilities, nativePdf: false } }
          : validated.normalizedModel

      const workspaceBindingPayload = validated.persistenceMode !== 'disabled'
        ? {
            containerWorkspaceRoot: verifiedTarget.normalizedWorkspaceRoot,
            hostWorkspaceSourceHash: verifiedTarget.hostWorkspaceSourceHash,
            ...(verifiedTarget.workspaceId ? { workspaceId: verifiedTarget.workspaceId } : {}),
            ...(verifiedTarget.allowWorkspaceRebind ? { allowWorkspaceRebind: true } : {}),
          }
        : undefined

      const runtimeInitBudget = options.runtimeTimeouts?.initializeMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS
      const newThreadBudget = options.runtimeTimeouts?.threadStartMs ?? DEFAULT_THREAD_START_TIMEOUT_MS
      const resumeBudget = options.runtimeTimeouts?.resumeMs ?? DEFAULT_SESSION_RESUME_TIMEOUT_MS
      const restoring = mode === 'resume' || validated.persistenceMode === 'resume_only'
      const mayRestore = validated.persistenceMode === 'create_or_resume' && validated.sessionId !== undefined
      const startBudget = restoring ? resumeBudget : mayRestore ? Math.max(newThreadBudget, resumeBudget) : newThreadBudget

      const startRaw = await callBootstrapRpc(
        mode === 'resume' ? BRIDGE_METHODS.sessionResume : BRIDGE_METHODS.sessionCreate,
        {
          workspaceRoot: verifiedTarget.normalizedWorkspaceRoot,
          ...(verifiedTarget.normalizedWorkingDirectory ? { workingDirectory: verifiedTarget.normalizedWorkingDirectory } : {}),
          ...(verifiedTarget.normalizedOutputDir ? { outputDir: verifiedTarget.normalizedOutputDir } : {}),
          model: modelForContainer,
          ...(options.instructions !== undefined ? { instructions: options.instructions } : {}),
          ...(options.domainKnowledgeDir ? { domainKnowledgeDir: posix.resolve(options.domainKnowledgeDir) } : {}),
          ...(options.domainKnowledgeMode ? { domainKnowledgeMode: options.domainKnowledgeMode } : {}),
          ...(options.skillsDirs ? { skillsDirs: options.skillsDirs.map((d) => posix.resolve(d)) } : {}),
          ...(webTools.length ? { webTools } : {}),
          sessionId: effectiveSessionId,
          ...(options.userId !== undefined ? { userId: options.userId } : {}),
          ...(mode === 'create' ? { persistence: validated.persistenceMode } : {}),
          permissionMode: validated.permissionMode,
          ...(options.runtimeTimeouts ? { runtimeTimeouts: options.runtimeTimeouts } : {}),
          ...(mode === 'resume' && limitTurns !== undefined ? { historyLimitTurns: limitTurns } : {}),
          ...(workspaceBindingPayload ? { workspaceBinding: workspaceBindingPayload } : {}),
        },
        restoring ? 'restore' : 'thread_start',
        runtimeInitBudget + startBudget + OPEN_SESSION_RPC_MARGIN_MS,
      ) as {
        sessionId: string
        initialState: SessionState
        logId?: string
        turns?: PersistedTurn[]
        nextCursor?: string | null
      }

      throwIfStartupAborted(signal)
      assertBridgeRunning()
      bootstrapActive = false

      proxy = new ContainerSessionProxy(
        startRaw.sessionId,
        startRaw.initialState,
        options,
        validated.normalizedModel,
        verifiedTarget,
        validated.accountKey,
        leaseKey,
        child,
        writer,
        llmProxy,
        hostPlatform,
        bridgeCapabilities.includes(SDK_ATTACHMENT_CAPABILITY),
        startRaw.logId,
      )
      proxy.nextRpcId = bootRpcSeq
      proxy.stderrTail = stderrTail
      proxy.eventsStaged = internalDeps?.stageEvents === true
      if (proxy.supportsAttachments && proxy.attachmentLogId) await proxy.reconcileAttachmentSnapshots()

      for (const ev of earlyEvents) {
        proxy.stageOrScheduleEarlyEvent(ev)
      }
      if (!proxy.eventsStaged) {
        proxy.scheduleEarlyEventsFlush()
      }

      emitStartupProgress(options.onStartupProgress, { phase: 'ready', status: 'completed', elapsedMs: 0 })
      return {
        session: proxy,
        turns: startRaw.turns,
        nextCursor: startRaw.nextCursor,
      }
    } catch (err) {
      bootstrapActive = false
      if (proxy) {
        try {
          await proxy.dispose()
        } catch (cleanupErr) {
          throw new SessionStartupCleanupError(proxy, err, cleanupErr, validated.normalizedModel.apiKey)
        }
      } else if (child) {
        try {
          child.stdin?.end()
          if (!await waitForExit(child, 2_000)) {
            child.kill('SIGKILL')
            await waitForExit(child, 500)
          }
        } catch {
          // Ignore best-effort child cleanup error.
        }
        if (leaseKey) activeContainerPersistedLeases.delete(leaseKey)
      } else if (leaseKey) {
        activeContainerPersistedLeases.delete(leaseKey)
      }

      if (err instanceof AgentSdkError || err instanceof SessionStartupCleanupError) throw err
      throw new AgentSdkError('runtime_unavailable', `Failed to start container session: ${errorMessage(err)}`, err)
    }
  }

  async ownsResumeTarget(
    options: ResumeAgentSessionOptions & { executionTarget: DockerExecutionTarget },
    accountKey: string | undefined,
  ): Promise<boolean> {
    if (!this.leaseKey || this.leaseReleased || this.sessionId !== options.sessionId || this.accountKey !== accountKey) {
      return false
    }
    const target = options.executionTarget
    const verified = await verifyDockerExecutionTarget({
      target,
      workspaceRoot: options.workspaceRoot,
      outputDir: options.outputDir,
      domainKnowledgeDir: options.domainKnowledgeDir,
      skillsDirs: options.skillsDirs,
      redactApiKey: options.model.apiKey,
      adapter: new DockerCliAdapter(target.dockerBinary ?? 'docker'),
      signal: options.signal,
    })
    if (makeContainerLeaseKey(verified, accountKey, options.sessionId) !== this.leaseKey) return false

    const previous = verifiedWorkspaceBinding(this.verifiedTarget)
    const next = verifiedWorkspaceBinding(verified)
    if (!verified.allowWorkspaceRebind && (
      previous.hostWorkspaceSourceHash !== next.hostWorkspaceSourceHash ||
      previous.containerWorkspaceRoot !== next.containerWorkspaceRoot ||
      previous.workspaceId !== next.workspaceId
    )) {
      throw new AgentSdkError(
        'session_recovery_failed',
        `Persisted session "${options.sessionId}" belongs to a different workspace. Pass allowWorkspaceRebind: true to explicitly migrate this session.`,
      )
    }
    return true
  }

  readResumeHistoryPage(limitTurns: number): { turns: PersistedTurn[]; nextCursor: string | null } | undefined {
    if (!this.verifiedTarget.realHostStateDir) return undefined
    const sdkPaths = deriveSdkStoragePathsFromLoomRoot(this.verifiedTarget.realHostStateDir, this.accountKey)
    return readAccountSessionMessages(sdkPaths, this.sessionId, limitTurns, {
      apiKeyForRedaction: this.normalizedModel.apiKey,
    })
  }

  publishStagedEvents(): void {
    if (!this.eventsStaged) return
    this.eventsStaged = false
    this.flushEarlyEventsSync()
  }

  private stageOrScheduleEarlyEvent(ev: AgentEvent): void {
    this.applyEventToSnapshot(ev)
    this.stagedEvents.push(ev)
  }

  private scheduleEarlyEventsFlush(): void {
    if (this.readyFlushTimer || this.stagedEvents.length === 0) return
    this.readyFlushTimer = setTimeout(() => {
      this.readyFlushTimer = null
      this.flushEarlyEventsSync()
    }, 0)
    this.readyFlushTimer.unref?.()
  }

  private flushEarlyEventsSync(): void {
    if (this.readyFlushTimer) {
      clearTimeout(this.readyFlushTimer)
      this.readyFlushTimer = null
    }
    if (this.eventsStaged || this.stagedEvents.length === 0) return
    const batch = this.stagedEvents.splice(0, this.stagedEvents.length)
    for (const ev of batch) {
      this.dispatchToListeners(ev)
    }
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    if (typeof listener !== 'function') {
      throw new AgentSdkError('invalid_config', 'subscribe listener must be a function')
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState(): SessionState {
    return structuredClone(this.stateSnapshot)
  }

  hasPendingRun(): boolean {
    return this.inFlightRun !== null
  }

  send(input: RunInput, options?: RunOptions): Promise<{ runId: string }> {
    validateSignal(options?.signal, 'send options.signal')
    return this.startRun(input, undefined, options?.signal)
  }

  private attachmentStore(): AttachmentStore {
    if (!this.supportsAttachments || (this.stateSnapshot.persistence.mode !== 'disabled' && !this.attachmentLogId)) {
      throw new AgentSdkError('protocol_mismatch', 'Container does not support SDK attachment storage')
    }
    if (!this.snapshotStore) {
      const store = new AttachmentStore({
        sessionId: this.sessionId,
        accountKey: this.accountKey,
        ...(this.attachmentLogId ? { logId: this.attachmentLogId } : { sessionInstanceId: this.stateSnapshot.sessionInstanceId }),
      })
      store.assertNotMounted(this.verifiedTarget.allContainerMounts.filter(mount => mount.type === 'bind').map(mount => mount.source))
      this.snapshotStore = store
    }
    return this.snapshotStore
  }

  private async reconcileAttachmentSnapshots(): Promise<void> {
    const store = new AttachmentStore({
      sessionId: this.sessionId, accountKey: this.accountKey, logId: this.attachmentLogId!,
    })
    for (const runId of await store.listPendingRunIds()) {
      try {
        const result = await this.readAttachmentRunStatus(runId)
        if (result.present && result.status === 'completed') await store.complete(runId)
        else if (!result.present || result.status) await store.discard(runId)
      } catch {
        // Keep the snapshot until the authoritative journal can be checked.
      }
    }
  }

  private async readAttachmentRunStatus(runId: string) {
    const result = await this.callBridgeRpc(BRIDGE_METHODS.attachmentStatus, { runId }, DEFAULT_CONTROL_RPC_TIMEOUT_MS)
    const parsed = BridgeAttachmentStatusResultSchema.safeParse(result)
    if (!parsed.success) throw new AgentSdkError('protocol_mismatch', 'Invalid attachment run status from container bridge')
    return parsed.data
  }

  private async startRun(input: RunInput, resolveRun?: (result: RunResult) => void, signal?: AbortSignal): Promise<{ runId: string }> {
    if (signal?.aborted) throw new AgentSdkError('session_closed', 'Send was aborted before starting')
    this.flushEarlyEventsSync()
    if (this.disposePromise || this.stateSnapshot.lifecycle !== 'ready') {
      throw new AgentSdkError(
        this.stateSnapshot.lifecycle === 'unavailable' ? 'runtime_crashed' : 'session_closed',
        `Session "${this.sessionId}" is ${this.stateSnapshot.lifecycle}`,
      )
    }
    if (this.inFlightRun || this.stateSnapshot.activeRun) {
      throw new AgentSdkError('session_busy', `Session "${this.sessionId}" already has an active run`)
    }
    if (!input || typeof input !== 'object' || typeof input.text !== 'string' || !input.text.trim()) {
      throw new AgentSdkError('invalid_config', 'RunInput.text must be a non-empty string')
    }

    let resolveAdmission!: InFlightHostRun['resolveAdmission']
    let rejectAdmission!: InFlightHostRun['rejectAdmission']
    const admissionPromise = new Promise<{ runId: string }>((resolve, reject) => {
      resolveAdmission = resolve
      rejectAdmission = reject
    })
    void admissionPromise.catch(() => {})
    const runTracker: InFlightHostRun = {
      webTools: new WebToolRun(),
      accumulatedText: '',
      resolveAdmission,
      rejectAdmission,
      resolveRun,
      verifiedArtifactsByContainerPath: new Map(),
      toolOutputRedactor: new ToolOutputRedactor(this.normalizedModel.apiKey),
      attachmentController: new AbortController(),
      ...(this.normalizedModel.thinking && { thinkingRedactor: new ToolOutputRedactor(this.normalizedModel.apiKey) }),
    }
    this.inFlightRun = runTracker
    if (input.attachments !== undefined && !Array.isArray(input.attachments)) {
      this.inFlightRun = null
      throw new AgentSdkError('invalid_config', 'RunInput.attachments must be an array')
    }
    let attachments
    if (input.attachments?.length) {
      const runId = randomUUID()
      const bounded = AbortSignal.any([runTracker.attachmentController!.signal, AbortSignal.timeout(60_000), ...(signal ? [signal] : [])])
      runTracker.preparingAttachments = true
      try {
        const store = this.attachmentStore()
        runTracker.preparedRunId = runId
        const preparation = store.prepare(runId, input.attachments, bounded)
        runTracker.attachmentPreparation = preparation
        attachments = await preparation
        bounded.throwIfAborted()
        if (this.inFlightRun !== runTracker || this.disposePromise || this.transportDisconnected) {
          throw new AgentSdkError('session_closed', 'Container session ended while preparing attachments')
        }
        if (attachments.some(item => item.mediaType.startsWith('image/')) && this.normalizedModel.inputCapabilities?.images !== true) {
          throw new AgentSdkError('invalid_config', 'Model image input is not enabled for this session')
        }
      } catch (error) {
        await this.snapshotStore?.discard(runId)
        if (this.inFlightRun === runTracker) this.inFlightRun = null
        throw error
      } finally {
        runTracker.preparingAttachments = false
      }
    }

    const onAbort = () => {
      if (this.inFlightRun === runTracker) void this.cancel().catch(() => {})
    }
    if (!resolveRun) signal?.addEventListener('abort', onAbort, { once: true })
    void this.callBridgeRpc(
      BRIDGE_METHODS.sessionSend,
      { text: input.text, ...(input.skill ? { skill: input.skill } : {}),
        ...(attachments ? { runId: runTracker.preparedRunId, attachments } : {}) },
      DEFAULT_TURN_ADMISSION_TIMEOUT_MS + DEFAULT_CONTROL_RPC_TIMEOUT_MS,
    ).then((raw) => {
      const runId = (raw as { runId?: unknown } | undefined)?.runId
      if (typeof runId !== 'string' || !runId || (runTracker.runId && runTracker.runId !== runId)
          || (runTracker.preparedRunId && runTracker.preparedRunId !== runId)) {
        this.handleTransportFailure('Invalid run identity in the container bridge admission reply')
        return
      }
      runTracker.runId = runId
      runTracker.resolveAdmission({ runId })
    }, async (err: Error) => {
      if (this.inFlightRun !== runTracker || runTracker.runId) return
      if (err instanceof BridgeReplyError && runTracker.preparedRunId) {
        const runId = runTracker.preparedRunId
        try {
          const status = await this.readAttachmentRunStatus(runId)
          if (!status.present && this.inFlightRun === runTracker && !runTracker.runId) await this.snapshotStore?.discard(runId)
        } catch {
          // Without a verified status the published batch remains available for recovery.
        }
      }
      if (this.inFlightRun !== runTracker || runTracker.runId) return
      runTracker.attachmentController?.abort()
      runTracker.webTools.abort()
      this.inFlightRun = null
      runTracker.rejectAdmission(err)
    })
    if (!resolveRun && signal?.aborted) onAbort()
    try {
      return await admissionPromise
    } finally {
      if (!resolveRun) signal?.removeEventListener('abort', onAbort)
    }
  }

  async run(input: RunInput, options?: RunOptions): Promise<RunResult> {
    if (options?.signal !== undefined) {
      validateSignal(options.signal, 'RunOptions.signal')
      if (options.signal.aborted) {
        throw new AgentSdkError('session_closed', 'Run was aborted before starting')
      }
    }

    let resultPromiseResolve!: (res: RunResult) => void
    const resultPromise = new Promise<RunResult>((r) => { resultPromiseResolve = r })

    const onAbort = () => {
      if (this.inFlightRun?.resolveRun === resultPromiseResolve) {
        void this.cancel().catch(() => {})
      }
    }
    options?.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      await this.startRun(input, resultPromiseResolve, options?.signal)
      return await resultPromise
    } finally {
      options?.signal?.removeEventListener('abort', onAbort)
    }
  }

  async respond(input: InteractionResponse): Promise<ResponseReceipt> {
    this.flushEarlyEventsSync()
    if (this.stateSnapshot.lifecycle !== 'ready') {
      throw new AgentSdkError('session_closed', `Session "${this.sessionId}" is not ready`)
    }
    const raw = await this.callBridgeRpc(
      BRIDGE_METHODS.sessionRespond,
      input as unknown as Record<string, unknown>,
      DEFAULT_PERMISSION_RESPOND_TIMEOUT_MS,
    )
    return raw as ResponseReceipt
  }

  async cancel(): Promise<{ confirmed: boolean }> {
    this.flushEarlyEventsSync()
    this.inFlightRun?.attachmentController?.abort()
    if (this.inFlightRun?.preparingAttachments) {
      await this.inFlightRun.attachmentPreparation?.catch(() => {})
      return { confirmed: true }
    }
    if (this.stateSnapshot.lifecycle !== 'ready') {
      return { confirmed: true }
    }
    this.inFlightRun?.webTools.abort()
    try {
      const raw = await this.callBridgeRpc(
        BRIDGE_METHODS.sessionCancel, {},
        DEFAULT_CANCEL_SETTLE_TIMEOUT_MS + DEFAULT_CONTROL_RPC_TIMEOUT_MS,
      )
      return raw as { confirmed: boolean }
    } catch (err) {
      if (err instanceof AgentSdkError && err.code === 'model_timeout') return { confirmed: false }
      throw err
    }
  }

  async dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.flushEarlyEventsSync()
    if (this.disposePromise) return this.disposePromise
    this.disposePromise = Promise.resolve().then(() => this.doDispose()).catch((err) => {
      this.disposePromise = null
      throw err
    })
    return this.disposePromise
  }

  private async doDispose(): Promise<void> {
    this.inFlightRun?.webTools.abort()
    if (this.stateSnapshot.lifecycle === 'closed') return
    if (this.stateSnapshot.lifecycle !== 'closing') {
      this.emitLocalEvent({
        type: 'session.state',
        sessionId: this.sessionId,
        sessionInstanceId: this.stateSnapshot.sessionInstanceId,
        sequence: this.stateSnapshot.sequence + 1,
        timestamp: Date.now(),
        state: 'closing',
      })
    }

    this.llmProxy?.dispose()
    this.inFlightRun?.attachmentController?.abort()
    await this.inFlightRun?.attachmentPreparation?.catch(() => {})

    try {
      if (!this.procExited && !hasExited(this.proc)) {
        if (!this.transportDisconnected) {
          await this.callBridgeRpc(BRIDGE_METHODS.sessionDispose, {}, DEFAULT_CONTROL_RPC_TIMEOUT_MS).catch(() => {})
        }
        this.proc.stdin?.end()
        if (!await waitForExit(this.proc, 5_000)) {
          this.proc.kill('SIGTERM')
          if (!await waitForExit(this.proc, 2_000)) {
            this.proc.kill('SIGKILL')
            if (!await waitForExit(this.proc, 1_000)) {
              throw new AgentSdkError('runtime_unavailable', `Container exec process for session "${this.sessionId}" did not exit after SIGKILL`)
            }
          }
        }
      }
    } catch (err) {
      const sdkErr = err instanceof AgentSdkError
        ? err
        : new AgentSdkError('runtime_unavailable', `Container session cleanup failed: ${errorMessage(err)}`, err)
      this.stateSnapshot.error = { code: sdkErr.code, message: sdkErr.message }
      throw sdkErr
    }

    const closedError = new AgentSdkError('session_closed', 'Session disposed')
    this.rejectPendingRpcs(closedError)
    if (this.inFlightRun) {
      const pendingRun = this.inFlightRun
      this.inFlightRun?.webTools.abort()
      this.inFlightRun = null
      if (!pendingRun.runId) {
        pendingRun.rejectAdmission(closedError)
      } else {
        this.discardIncompleteThinking(pendingRun.runId)
        const interruptedResult: RunResult = {
          runId: pendingRun.runId,
          status: 'interrupted',
          text: pendingRun.accumulatedText,
          files: [],
          referenceFiles: [],
          invokedSkills: [],
          error: { code: 'session_closed', message: 'Session disposed while run was active' },
        }
        this.emitLocalEvent({
          type: 'run.completed',
          sessionId: this.sessionId,
          sessionInstanceId: this.stateSnapshot.sessionInstanceId,
          sequence: this.stateSnapshot.sequence + 1,
          runId: interruptedResult.runId,
          timestamp: Date.now(),
          result: interruptedResult,
        })
        pendingRun.resolveRun?.(structuredClone(interruptedResult))
      }
    }

    if (!this.attachmentLogId) await this.snapshotStore?.discardAll()
    this.writer.close()
    this.releaseLease()

    this.emitLocalEvent({
      type: 'session.state',
      sessionId: this.sessionId,
      sessionInstanceId: this.stateSnapshot.sessionInstanceId,
      sequence: this.stateSnapshot.sequence + 1,
      timestamp: Date.now(),
      state: 'closed',
    })
  }

  private releaseLease(): void {
    if (this.leaseReleased) return
    this.leaseReleased = true
    if (this.leaseKey) {
      activeContainerPersistedLeases.delete(this.leaseKey)
    }
  }

  private callBridgeRpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    if (this.transportDisconnected || this.procExited || hasExited(this.proc)) {
      return Promise.reject(new AgentSdkError('runtime_crashed', `Container bridge for session "${this.sessionId}" is not running`))
    }
    const id = this.nextRpcId++
    return new Promise((resolvePromise, rejectPromise) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      if (timeoutMs && timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pendingRpcs.delete(id)
          rejectPromise(new AgentSdkError('model_timeout', `Container bridge RPC ${method} timed out after ${timeoutMs}ms`))
          if (method === BRIDGE_METHODS.sessionSend) {
            this.handleTransportFailure('Container bridge stopped responding to session/send')
          }
        }, timeoutMs)
        timer.unref?.()
      }
      this.pendingRpcs.set(id, {
        resolve: (val) => {
          if (timer) clearTimeout(timer)
          resolvePromise(val)
        },
        reject: (err) => {
          if (timer) clearTimeout(timer)
          rejectPromise(err)
        },
      })
      this.writer.writeControl({ kind: 'req', id, method, sessionId: this.sessionId, params })
    })
  }

  private handleInboundLine(line: string): void {
    if (this.transportDisconnected || this.stateSnapshot.lifecycle === 'closed') return
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(line)
    } catch {
      this.handleTransportFailure('Container bridge emitted invalid JSON')
      return
    }
    const parsedFrame = BridgeContainerToHostFrameSchema.safeParse(parsedJson)
    if (!parsedFrame.success) {
      this.handleTransportFailure(`Container bridge emitted malformed protocol frame: ${parsedFrame.error.message}`)
      return
    }

    const frame = parsedFrame.data
    switch (frame.kind) {
      case 'res':
        this.handleBridgeResponse(frame)
        return
      case 'evt':
        if (frame.channel === 'startup.progress') {
          emitStartupProgress(this.options.onStartupProgress, frame.payload as SessionStartupProgress)
        } else if (frame.channel === 'agent.event') {
          this.handleContainerAgentEvent(frame.payload as AgentEvent)
        }
        return
      case 'webTool.req':
        void this.handleWebToolRequest(frame).catch(() => {})
        return
      case 'artifact.verify.req':
        this.handleArtifactVerifyReq(frame)
        return
      case 'attachment.read.req':
        void this.handleAttachmentReadReq(frame)
        return
      case 'attachment.read.cancel':
        this.attachmentReads.get(frame.requestId)?.abort()
        return
      case 'llm.req':
        this.llmProxy?.handleRequest(frame)
        return
      case 'llm.abort':
        this.llmProxy?.handleAbort(frame)
        return
    }
  }

  private async handleAttachmentReadReq(frame: BridgeAttachmentReadReqFrame): Promise<void> {
    const tracker = this.inFlightRun
    const request = frame.request
    if (frame.sessionId !== this.sessionId || tracker?.runId !== request.runId || !tracker.attachmentController
      || tracker.attachmentController.signal.aborted || this.attachmentReads.has(request.requestId)) return
    if (this.attachmentReads.size >= MAX_CONCURRENT_ATTACHMENT_READS) {
      this.writer.writeControl({ kind: 'attachment.read.res', requestId: request.requestId,
        reply: { ok: false, error: 'Too many concurrent attachment reads. Retry after another read finishes.' } })
      return
    }
    const controller = new AbortController()
    this.attachmentReads.set(request.requestId, controller)
    const signal = AbortSignal.any([controller.signal, tracker.attachmentController.signal])
    let reply: AttachmentReadReply
    try {
      const resolved = await this.attachmentStore().resolve(request.attachmentId, request.runId)
      if (!resolved) throw new Error('Attachment is unavailable in this session')
      if (request.selection.pdf_mode === 'native') {
        this.assertNativePdfRoute(resolved.descriptor)
        if (request.selection.offset !== undefined || request.selection.limit !== undefined ||
          request.selection.pages !== undefined || request.selection.docx_image !== undefined) {
          throw new Error('Native PDF reads require the whole document')
        }
        reply = { ok: true, content: [{ type: 'document', data: NATIVE_PDF_HOST_REFERENCE + request.attachmentId,
          encodedBytes: Math.ceil(resolved.descriptor.size / 3) * 4 }] }
      } else {
        reply = await readAttachmentSnapshot(resolved.path, request.selection, signal)
      }
      if (reply.ok && reply.content.some(item => item.type === 'image') && this.normalizedModel.inputCapabilities?.images !== true) {
        throw new Error('Model image input is not enabled for this session')
      }
    } catch (error) {
      reply = { ok: false, error: scrubApiKey(errorMessage(error), this.normalizedModel.apiKey).slice(0, 2048) || 'Attachment read failed' }
    } finally {
      this.attachmentReads.delete(request.requestId)
    }
    if (this.inFlightRun !== tracker || signal.aborted) return
    this.writer.writeBulk({ kind: 'attachment.read.res', requestId: request.requestId, reply })
  }

  private assertNativePdfRoute(attachment: { mediaType: string; size: number }): void {
    if (attachment.mediaType !== 'application/pdf' || this.normalizedModel.inputCapabilities?.nativePdf !== true
      || this.verifiedTarget.networkMode !== 'host-proxy') {
      throw new Error('Native PDF requires a PDF attachment, endpoint support, and Docker host-proxy mode')
    }
    if (attachment.size > MAX_NATIVE_PDF_ATTACHMENT_BYTES) throw new Error('Native PDF exceeds the attachment response budget')
  }

  private async readNativePdfForModel(attachmentId: string, signal: AbortSignal): Promise<string> {
    const tracker = this.inFlightRun
    if (!tracker?.runId || !tracker.attachmentController) throw new Error('Attachment run is unavailable')
    const resolved = await this.attachmentStore().resolve(attachmentId, tracker.runId)
    if (!resolved) throw new Error('Attachment is unavailable in this session')
    this.assertNativePdfRoute(resolved.descriptor)
    const content = await readAttachmentSnapshot(resolved.path, { pdf_mode: 'native' },
      AbortSignal.any([signal, tracker.attachmentController.signal]))
    if (!content.ok) throw new Error(content.error)
    const document = content.content.find(item => item.type === 'document')
    if (!document) throw new Error('Attachment did not return a native PDF')
    return document.data
  }

  private handleBridgeResponse(frame: BridgeResponseFrame): void {
    const pending = this.pendingRpcs.get(frame.id)
    if (!pending) return
    this.pendingRpcs.delete(frame.id)
    if (frame.ok) {
      pending.resolve(frame.result)
    } else {
      pending.reject(
        new BridgeReplyError(
          (frame.error?.code as AgentErrorCode) ?? 'runtime_crashed',
          scrubApiKey(frame.error?.message ?? 'Container bridge request failed', this.normalizedModel.apiKey),
        ),
      )
    }
  }

  private async handleWebToolRequest(frame: BridgeWebToolRequest): Promise<void> {
    const tracker = this.inFlightRun
    const result = tracker?.runId === frame.runId && frame.sessionId === this.sessionId
      ? await tracker.webTools.execute(frame.request, this.options.webTools)
      : { status: 'not_allowed' as const }
    if (tracker !== this.inFlightRun || this.stateSnapshot.lifecycle !== 'ready') return
    this.writer.writeControl({ kind: 'webTool.res', reqId: frame.reqId, result })
  }

  private handleArtifactVerifyReq(frame: BridgeArtifactVerifyReqFrame): void {
    const tracker = this.inFlightRun
    if (!tracker || frame.sessionId !== this.sessionId) {
      this.writer.writeControl({
        kind: 'artifact.verify.res',
        reqId: frame.reqId,
        ok: false,
        error: 'Artifact verification requires an active run in the current session',
      })
      return
    }
    const verified = new Map<string, ArtifactFileRef>()
    for (const candidate of frame.files) {
      const checked = verifyAndMapContainerArtifactOnHost({
        verifiedTarget: this.verifiedTarget,
        realContainerPath: candidate.realPath,
        expectedSize: candidate.size,
        hostPlatform: this.hostPlatform,
      })
      if (!checked.ok) {
        this.writer.writeControl({
          kind: 'artifact.verify.res',
          reqId: frame.reqId,
          ok: false,
          error: checked.error,
        })
        return
      }
      const artifact: ArtifactFileRef = {
        path: checked.hostPath,
        containerPath: checked.containerPath,
        name: candidate.name,
        ...(candidate.mimeType ? { mimeType: candidate.mimeType } : {}),
      }
      verified.set(candidate.path, artifact)
      verified.set(candidate.realPath, artifact)
    }
    tracker.verifiedArtifactsByContainerPath = verified
    this.writer.writeControl({
      kind: 'artifact.verify.res',
      reqId: frame.reqId,
      ok: true,
    })
  }

  private mapCompletedFiles(files: ArtifactFileRef[], tracker: InFlightHostRun): ArtifactFileRef[] {
    return files.flatMap((file) => {
      const verified = tracker.verifiedArtifactsByContainerPath.get(file.path)
      if (!verified) return []
      return [{
        path: verified.path,
        name: file.name,
        ...(file.mimeType ? { mimeType: file.mimeType } : {}),
        containerPath: verified.containerPath,
      }]
    })
  }

  private handleContainerAgentEvent(rawEvent: AgentEvent): void {
    if (!rawEvent || typeof rawEvent !== 'object') {
      this.handleTransportFailure('Container bridge emitted an invalid agent event')
      return
    }
    if (rawEvent.sessionId !== this.sessionId || rawEvent.sessionInstanceId !== this.stateSnapshot.sessionInstanceId) return
    if (rawEvent.type === 'session.state' && this.disposePromise) return
    let event = rawEvent
    if (event.type === 'thinking.delta' || event.type === 'thinking.completed' || event.type === 'thinking.discarded') {
      const tracker = this.inFlightRun
      if (tracker?.runId !== event.runId || !tracker.thinkingRedactor) return
      // 代理模式下内层 Runtime 只认识回环凭证，宿主还要对真实 API Key 做跨帧脱敏。
      if (event.type === 'thinking.delta') {
        event = { ...event, delta: tracker.thinkingRedactor.push(event.blockId, event.delta) }
      } else if (event.type === 'thinking.completed') {
        tracker.thinkingRedactor.finish(event.blockId)
        event = { ...event, text: scrubToolOutput(event.text, this.normalizedModel.apiKey) }
      } else {
        for (const id of event.blockIds) tracker.thinkingRedactor.finish(id)
      }
    }
    if (event.type === 'run.completed') {
      const tracker = this.inFlightRun
      if (!tracker || tracker.runId !== event.runId) return
      const mappedFiles = event.result.status === 'completed'
        ? this.mapCompletedFiles(event.result.files, tracker)
        : []
      event = {
        ...event,
        result: {
          ...event.result,
          files: mappedFiles,
        },
      }
    }

    if (this.eventsStaged) {
      this.stageOrScheduleEarlyEvent(event)
      return
    }
    this.flushEarlyEventsSync()
    this.emitLocalEvent(event)
  }

  private emitLocalEvent(event: AgentEvent, attachmentFinalized = false): void {
    if (!attachmentFinalized && event.type === 'run.completed') {
      const tracker = this.inFlightRun
      tracker?.attachmentController?.abort()
      if (tracker?.preparedRunId === event.runId && this.snapshotStore) {
        const completed = event
        const finalize = event.result.status === 'completed'
          ? this.snapshotStore.complete(event.runId)
          : this.snapshotStore.discard(event.runId)
        void finalize.then(() => this.emitLocalEvent(completed, true), error => {
          this.emitLocalEvent({ ...completed, result: { ...completed.result, status: 'failed', error: {
            code: 'session_persistence_failed', message: scrubApiKey(errorMessage(error), this.normalizedModel.apiKey),
          } } }, true)
        })
        return
      }
    }
    if (event.type === 'tool.progress' && event.toolName === 'Bash') {
      const tracker = this.inFlightRun
      if (tracker?.runId !== event.runId) return
      const chunk = tracker.toolOutputRedactor.push(event.toolUseId, event.outputDelta)
      if (!chunk) return
      event = { ...event, outputDelta: chunk }
    } else if (event.type === 'tool.completed' && event.toolName === 'Bash') {
      const tracker = this.inFlightRun
      if (tracker?.runId === event.runId) tracker.toolOutputRedactor.finish(event.toolUseId)
      event = { ...event, outputPreview: scrubToolOutput(event.outputPreview, this.normalizedModel.apiKey) }
    }
    this.applyEventToSnapshot(event)
    this.dispatchToListeners(event)
  }

  private dispatchToListeners(event: AgentEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(structuredClone(event))
      } catch {
        // Host listener errors must never break the SDK state machine.
      }
    }
  }

  private applyEventToSnapshot(event: AgentEvent): void {
    if (event.sequence > this.stateSnapshot.sequence) {
      this.stateSnapshot.sequence = event.sequence
    }
    switch (event.type) {
      case 'session.state':
        this.stateSnapshot.lifecycle = event.state
        if (event.error) this.stateSnapshot.error = { ...event.error }
        break
      case 'session.persistence':
        this.stateSnapshot.persistence = {
          ...this.stateSnapshot.persistence,
          locked: event.locked,
          ...(event.error ? { error: { ...event.error } } : {}),
        }
        break
      case 'run.state': {
        if (!this.inFlightRun || (this.inFlightRun.runId && this.inFlightRun.runId !== event.runId)
          || (this.inFlightRun.preparedRunId && this.inFlightRun.preparedRunId !== event.runId)) break
        this.inFlightRun.runId = event.runId
        this.inFlightRun.resolveAdmission({ runId: event.runId })
        const mappedStatus = event.status === 'started' ? 'running' : event.status
        if (!this.stateSnapshot.activeRun || this.stateSnapshot.activeRun.runId !== event.runId) {
          this.stateSnapshot.activeRun = {
            runId: event.runId,
            status: mappedStatus,
            phase: 'waiting_model',
            ...(event.userMessage ? { userMessage: { ...event.userMessage } } : {}),
            assistantMessages: [],
            ...(this.normalizedModel.thinking && { thinkingBlocks: [] }),
            activeTools: [],
            pendingInteractions: [],
            referenceFiles: [],
            invokedSkills: [],
            compacting: false,
          }
        } else {
          this.stateSnapshot.activeRun.status = mappedStatus
        }
        break
      }
      case 'run.phase':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.phase = event.phase
          this.stateSnapshot.activeRun.phaseDetail = event.detail ? { ...event.detail } : undefined
        }
        break
      case 'message.delta':
        if (this.inFlightRun) this.inFlightRun.accumulatedText += event.delta
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          const existing = this.stateSnapshot.activeRun.assistantMessages.find((m) => m.messageId === event.messageId)
          if (existing) existing.text += event.delta
          else this.stateSnapshot.activeRun.assistantMessages.push({ messageId: event.messageId, text: event.delta })
        }
        break
      case 'message.completed':
        if (this.inFlightRun) this.inFlightRun.accumulatedText = event.text
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          const existing = this.stateSnapshot.activeRun.assistantMessages.find((m) => m.messageId === event.messageId)
          if (existing) existing.text = event.text
          else this.stateSnapshot.activeRun.assistantMessages.push({ messageId: event.messageId, text: event.text })
        }
        break
      case 'message.discarded':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          const dropSet = new Set(event.messageIds)
          this.stateSnapshot.activeRun.assistantMessages = this.stateSnapshot.activeRun.assistantMessages.filter(
            (m) => !dropSet.has(m.messageId),
          )
        }
        break
      case 'thinking.delta':
      case 'thinking.completed': {
        const run = this.stateSnapshot.activeRun
        if (run?.runId !== event.runId) break
        const blocks = run.thinkingBlocks ??= []
        const existing = blocks.find(block => block.blockId === event.blockId)
        const completed = event.type === 'thinking.completed'
        const text = completed ? event.text : (existing?.text ?? '') + event.delta
        if (existing) Object.assign(existing, { text, completed })
        else blocks.push({ blockId: event.blockId, text, completed })
        break
      }
      case 'thinking.discarded': {
        const run = this.stateSnapshot.activeRun
        if (run?.runId !== event.runId || !run.thinkingBlocks) break
        const ids = new Set(event.blockIds)
        run.thinkingBlocks = run.thinkingBlocks.filter(block => !ids.has(block.blockId))
        break
      }
      case 'tool.started':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.activeTools.push({
            toolUseId: event.toolUseId,
            toolName: event.toolName,
            input: { ...event.input },
            progressPreview: '',
          })
        }
        break
      case 'tool.progress':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          const t = this.stateSnapshot.activeRun.activeTools.find((item) => item.toolUseId === event.toolUseId)
          if (t) t.progressPreview = (t.progressPreview + event.outputDelta).slice(-1000)
        }
        break
      case 'tool.completed':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.activeTools = this.stateSnapshot.activeRun.activeTools.filter(
            (item) => item.toolUseId !== event.toolUseId,
          )
        }
        break
      case 'interaction.requested':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.pendingInteractions.push(structuredClone(event.interaction))
          this.stateSnapshot.activeRun.pendingInteraction = this.stateSnapshot.activeRun.pendingInteractions[0]
        }
        break
      case 'interaction.resolved':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.pendingInteractions = this.stateSnapshot.activeRun.pendingInteractions.filter(
            (item) => item.interactionId !== event.interactionId,
          )
          this.stateSnapshot.activeRun.pendingInteraction = this.stateSnapshot.activeRun.pendingInteractions[0]
        }
        break
      case 'context.domain_knowledge':
        this.stateSnapshot.domainKnowledge = structuredClone(event.knowledge)
        break
      case 'context.skills':
        this.stateSnapshot.skills = structuredClone(event.skills)
        break
      case 'context.skill_invoked':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.invokedSkills.push({ ...event.skill })
        }
        break
      case 'context.compaction':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.compacting = event.compacting
        }
        if (event.phase !== 'started') {
          this.stateSnapshot.lastCompaction = {
            phase: event.phase,
            trigger: event.trigger,
            timestamp: event.timestamp,
            ...(event.preTokens !== undefined ? { preTokens: event.preTokens } : {}),
            ...(event.postTokens !== undefined ? { postTokens: event.postTokens } : {}),
            ...(event.ptlTruncatedAttempts !== undefined ? { ptlTruncatedAttempts: event.ptlTruncatedAttempts } : {}),
            ...(event.usage ? { usage: { ...event.usage } } : {}),
            ...(event.reason ? { reason: event.reason } : {}),
            ...(event.error ? { error: { ...event.error } } : {}),
            ...(event.consecutiveFailures !== undefined ? { consecutiveFailures: event.consecutiveFailures } : {}),
            ...(event.circuitBroken !== undefined ? { circuitBroken: event.circuitBroken } : {}),
          }
        }
        break
      case 'model.retry':
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.retry = {
            attempt: event.attempt,
            ...(event.maxRetries !== undefined ? { maxRetries: event.maxRetries } : {}),
            ...(event.retryDelayMs !== undefined ? { retryDelayMs: event.retryDelayMs } : {}),
            ...(event.errorStatus !== undefined ? { errorStatus: event.errorStatus } : {}),
            ...(event.errorCode ? { errorCode: event.errorCode } : {}),
            ...(event.errorCategory ? { errorCategory: event.errorCategory } : {}),
            message: event.message,
            timestamp: event.timestamp,
          }
        }
        break
      case 'usage.updated': {
        const snap = {
          run: {
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            cacheReadInputTokens: event.cacheReadInputTokens,
            cacheCreationInputTokens: event.cacheCreationInputTokens,
          },
          session: { ...event.sessionTotals },
          estimatedContextTokens: event.estimatedContextTokens,
          maxContextTokens: event.maxContextTokens,
          ...(event.autoCompactThresholdTokens !== undefined ? { autoCompactThresholdTokens: event.autoCompactThresholdTokens } : {}),
          contextWarning: event.contextWarning,
          updatedAt: event.timestamp,
        }
        this.stateSnapshot.usage = snap
        if (this.stateSnapshot.activeRun?.runId === event.runId) {
          this.stateSnapshot.activeRun.usage = snap
        }
        break
      }
      case 'run.completed': {
        this.stateSnapshot.activeRun = null
        this.stateSnapshot.lastResult = structuredClone(event.result)
        if (this.inFlightRun && (!this.inFlightRun.runId || this.inFlightRun.runId === event.runId)) {
          const tracker = this.inFlightRun
          this.inFlightRun?.webTools.abort()
          this.inFlightRun = null
          tracker.resolveRun?.(structuredClone(event.result))
        }
        break
      }
      case 'diagnostic':
        break
    }
  }

  private handleTransportFailure(reason: string): void {
    if (this.disposePromise || this.stateSnapshot.lifecycle === 'closing' || this.stateSnapshot.lifecycle === 'closed') {
      return
    }
    this.reconcileUnexpectedDisconnect(reason)
  }

  private handleProcessExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.procExited = true
    if (this.disposePromise || this.stateSnapshot.lifecycle === 'closing' || this.stateSnapshot.lifecycle === 'closed') {
      this.rejectPendingRpcs(new AgentSdkError('session_closed', 'Container bridge closed during disposal'))
      return
    }
    const diag = this.stderrTail.trim() ? ` (stderr: ${this.stderrTail.trim().slice(-1024)})` : ''
    this.reconcileUnexpectedDisconnect(
      `Container bridge exited unexpectedly (code=${String(code)}, signal=${String(signal)})${diag}`,
    )
  }

  private rejectPendingRpcs(error: AgentSdkError): void {
    for (const pending of this.pendingRpcs.values()) pending.reject(error)
    this.pendingRpcs.clear()
  }

  private reconcileUnexpectedDisconnect(rawReason: string): void {
    if (this.transportDisconnected || this.stateSnapshot.lifecycle === 'closed') {
      return
    }
    this.transportDisconnected = true
    this.flushEarlyEventsSync()
    this.stateSnapshot.lifecycle = 'unavailable'
    this.llmProxy?.dispose()
    this.writer.close()
    this.proc.stdin?.end()

    const cleanReason = scrubApiKey(rawReason, this.normalizedModel.apiKey)
    const crashErr = new AgentSdkError('runtime_crashed', cleanReason)

    this.rejectPendingRpcs(crashErr)

    const activeTracker = this.inFlightRun
    this.inFlightRun?.webTools.abort()
    this.inFlightRun = null

    if (activeTracker) {
      this.reconcileRunOnDisconnect(activeTracker, cleanReason)
    }

    this.releaseLease()

    if (this.stderrTail.trim()) {
      this.emitLocalEvent({
        type: 'diagnostic',
        sessionId: this.sessionId,
        sessionInstanceId: this.stateSnapshot.sessionInstanceId,
        sequence: this.stateSnapshot.sequence + 1,
        timestamp: Date.now(),
        level: 'error',
        code: 'runtime_crashed',
        message: cleanReason,
      })
    }

    this.emitLocalEvent({
      type: 'session.state',
      sessionId: this.sessionId,
      sessionInstanceId: this.stateSnapshot.sessionInstanceId,
      sequence: this.stateSnapshot.sequence + 1,
      timestamp: Date.now(),
      state: 'unavailable',
      error: { code: 'runtime_crashed', message: cleanReason },
    })
  }

  private reconcileRunOnDisconnect(tracker: InFlightHostRun, crashReason: string): void {
    tracker.attachmentController?.abort()
    let knownRunId = tracker.runId ?? this.stateSnapshot.activeRun?.runId
    const candidateRunId = knownRunId ?? tracker.preparedRunId
    const isPersisted = this.stateSnapshot.persistence.mode !== 'disabled'
    let inspected: ReturnType<typeof inspectJournalRunForRecovery> | undefined

    if (isPersisted && this.verifiedTarget.realHostStateDir && candidateRunId) {
      const sdkPaths = deriveSdkStoragePathsFromLoomRoot(this.verifiedTarget.realHostStateDir, this.accountKey)
      inspected = this.attachmentLogId
        ? inspectJournalRunForRecovery(sdkPaths, this.sessionId, this.attachmentLogId, candidateRunId)
        : inspectLatestJournalRunBySessionId(sdkPaths, this.sessionId, candidateRunId)
      if (inspected.matchingLog && inspected.hasTurnStarted) knownRunId ??= candidateRunId
      if (tracker.preparedRunId && inspected.matchingLog && (!inspected.hasTurnStarted || inspected.turnFinishedStatus)) {
        const settle = inspected.turnFinishedStatus === 'completed'
          ? this.snapshotStore?.complete(candidateRunId)
          : this.snapshotStore?.discard(candidateRunId)
        void settle?.catch(() => {})
      }
    }

    if (knownRunId) {
      this.discardIncompleteThinking(knownRunId)
      tracker.resolveAdmission({ runId: knownRunId })
    }
    if (knownRunId && inspected) {
      const terminalStatus = inspected.turnFinishedStatus ?? 'interrupted'
      const verifiedFiles: ArtifactFileRef[] = terminalStatus === 'completed'
        ? Array.from(new Map(
            Array.from(tracker.verifiedArtifactsByContainerPath.values()).map((file) => [file.containerPath, file]),
          ).values())
        : []

      const detailMsg = scrubApiKey(inspected.errorMessage ?? crashReason, this.normalizedModel.apiKey)
      const reconciledResult: RunResult = {
        runId: knownRunId,
        status: terminalStatus,
        text: tracker.accumulatedText,
        files: verifiedFiles,
        referenceFiles: this.stateSnapshot.activeRun?.referenceFiles ?? [],
        invokedSkills: this.stateSnapshot.activeRun?.invokedSkills ?? [],
        ...(this.stateSnapshot.activeRun?.usage ? { usage: this.stateSnapshot.activeRun.usage } : {}),
        ...(terminalStatus === 'completed' || terminalStatus === 'cancelled'
          ? {}
          : {
              error: {
                code: terminalStatus === 'interrupted' && !inspected.errorCode
                  ? 'runtime_crashed'
                  : mapRuntimeErrorCode(inspected.errorCode, detailMsg),
                message: detailMsg,
              },
            }),
      }
      this.emitLocalEvent({
        type: 'run.completed',
        sessionId: this.sessionId,
        sessionInstanceId: this.stateSnapshot.sessionInstanceId,
        sequence: this.stateSnapshot.sequence + 1,
        runId: knownRunId,
        timestamp: Date.now(),
        result: reconciledResult,
      })
      tracker.resolveRun?.(structuredClone(reconciledResult))
      return
    }

    // Without hostStateDir (or before runId was assigned): distinguish pre-admission vs admitted
    if (!knownRunId) {
      if (isPersisted && !this.verifiedTarget.realHostStateDir) {
        this.emitLocalEvent({
          type: 'diagnostic',
          sessionId: this.sessionId,
          sessionInstanceId: this.stateSnapshot.sessionInstanceId,
          sequence: this.stateSnapshot.sequence + 1,
          timestamp: Date.now(),
          level: 'warn',
          code: 'runtime_crashed',
          message: 'Transport disconnected before admission confirmation without hostStateDir; verify persisted history after container recovery.',
          details: { reconciliation: 'unverified_without_host_state_dir' },
        })
      }
      this.stateSnapshot.activeRun = null
      tracker.rejectAdmission(new AgentSdkError('runtime_crashed', crashReason))
      return
    }

    if (isPersisted && !this.verifiedTarget.realHostStateDir) {
      this.emitLocalEvent({
        type: 'diagnostic',
        sessionId: this.sessionId,
        sessionInstanceId: this.stateSnapshot.sessionInstanceId,
        sequence: this.stateSnapshot.sequence + 1,
        runId: knownRunId,
        timestamp: Date.now(),
        level: 'warn',
        code: 'runtime_crashed',
        message: 'Transport disconnected without hostStateDir; terminal status could not be reconciled against container journal.',
        details: { reconciliation: 'unverified_without_host_state_dir' },
      })
    }

    const fallbackInterrupted: RunResult = {
      runId: knownRunId,
      status: 'interrupted',
      text: tracker.accumulatedText,
      files: [],
      referenceFiles: this.stateSnapshot.activeRun?.referenceFiles ?? [],
      invokedSkills: this.stateSnapshot.activeRun?.invokedSkills ?? [],
      ...(this.stateSnapshot.activeRun?.usage ? { usage: this.stateSnapshot.activeRun.usage } : {}),
      error: {
        code: 'runtime_crashed',
        message: isPersisted && !this.verifiedTarget.realHostStateDir
          ? `${crashReason} (reconciliation unverified without hostStateDir; check session history after recovery)`
          : crashReason,
      },
    }
    this.emitLocalEvent({
      type: 'run.completed',
      sessionId: this.sessionId,
      sessionInstanceId: this.stateSnapshot.sessionInstanceId,
      sequence: this.stateSnapshot.sequence + 1,
      runId: knownRunId,
      timestamp: Date.now(),
      result: fallbackInterrupted,
    })
    tracker.resolveRun?.(structuredClone(fallbackInterrupted))
  }

  private discardIncompleteThinking(runId: string): void {
    const run = this.stateSnapshot.activeRun
    if (run?.runId !== runId) return
    const blockIds = run.thinkingBlocks?.filter(block => !block.completed).map(block => block.blockId)
    if (!blockIds?.length) return
    this.emitLocalEvent({
      type: 'thinking.discarded',
      sessionId: this.sessionId,
      sessionInstanceId: this.stateSnapshot.sessionInstanceId,
      sequence: this.stateSnapshot.sequence + 1,
      runId,
      timestamp: Date.now(),
      blockIds,
    })
  }
}

async function runOneShotBridgeCommand<T>(options: {
  target: DockerExecutionTarget
  method: string
  params: Record<string, unknown> | ((verified: VerifiedDockerTarget) => Record<string, unknown>)
  timeoutMs: number
  signal?: AbortSignal
  internalDeps?: InternalContainerDeps
  workspaceRoot?: string
  outputDir?: string
  verifiedTarget?: VerifiedDockerTarget
  beforeDelete?: (readIdentity?: () => Promise<unknown>) => Promise<false | { expectedLogId?: string | null }>
}): Promise<{ result: T; verified: VerifiedDockerTarget }> {
  const { target, method, params, timeoutMs, signal, internalDeps } = options
  const workspaceCheck = method === BRIDGE_METHODS.workspaceCheck
  throwIfStartupAborted(signal)

  const adapter = internalDeps?.adapter ?? new DockerCliAdapter(target.dockerBinary ?? 'docker')
  const verified = options.verifiedTarget ?? await verifyDockerExecutionTarget({
    target,
    workspaceRoot: options.workspaceRoot,
    outputDir: options.outputDir,
    adapter,
    hostPlatform: internalDeps?.hostPlatform,
    packageRoot: internalDeps?.packageRoot,
    explicitBundleDir: internalDeps?.explicitBundleDir,
    skipBundleHostSourceCheck: internalDeps?.skipBundleHostSourceCheck,
    signal,
  })

  const child = await adapter.spawnExec({
    containerId: verified.lockedContainerId,
    user: verified.user,
    env: buildBridgeExecEnv({ ...verified, networkMode: 'direct', setupScript: undefined }),
    command: posix.join(verified.bundleMountPath, 'loom-bridge'),
    signal,
  })

  let completed = false
  try {
    if (!child.stdin || !child.stdout) {
      throw new AgentSdkError('runtime_unavailable', 'Container exec did not provide stdio pipes')
    }
    const writer = new PriorityNdjsonWriter(child.stdin)
    throwIfStartupAborted(signal)
    let stderrTail = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2048)
    })

    const pending = new Map<number, PendingBridgeRpc>()
    attachBoundedNdjsonReader({
      stream: child.stdout,
      onLine: (line) => {
        try {
          const parsed = BridgeContainerToHostFrameSchema.safeParse(JSON.parse(line))
          if (!parsed.success || parsed.data.kind !== 'res') return
          const entry = pending.get(parsed.data.id)
          if (!entry) return
          pending.delete(parsed.data.id)
          if (parsed.data.ok) entry.resolve(parsed.data.result)
          else entry.reject(new AgentSdkError((parsed.data.error?.code as AgentErrorCode) ?? 'runtime_unavailable', parsed.data.error?.message ?? 'Bridge command failed'))
        } catch {
          // Handled on exit/timeout.
        }
      },
      onError: (err) => {
        for (const p of pending.values()) p.reject(err)
        pending.clear()
      },
    })

    child.on('exit', (code, sig) => {
      const diag = stderrTail.trim() ? `: ${stderrTail.trim()}` : ''
      const err = new AgentSdkError('runtime_unavailable', `Container bridge exited (code=${String(code)}, signal=${String(sig)})${diag}`)
      for (const p of pending.values()) p.reject(err)
      pending.clear()
    })

    let seq = 1
    const stopPendingCommand = () => {
      try {
        if (workspaceCheck) child.stdin?.end()
        else child.kill('SIGKILL')
      } catch {
        // The finalizer waits for exit and retries termination.
      }
    }
    const sendRpc = (m: string, p: Record<string, unknown>, budget: number) =>
      new Promise<unknown>((resolvePromise, rejectPromise) => {
        throwIfStartupAborted(signal)
        const id = seq++
        const onAbort = () => {
          pending.delete(id)
          clearTimeout(timer)
          stopPendingCommand()
          rejectPromise(new AgentSdkError(method === BRIDGE_METHODS.skillsList ? 'skills_unavailable' : 'session_closed', 'Operation cancelled'))
        }
        const timer = setTimeout(() => {
          pending.delete(id)
          signal?.removeEventListener('abort', onAbort)
          stopPendingCommand()
          rejectPromise(
            new AgentSdkError(
              method === BRIDGE_METHODS.skillsList ? 'skills_unavailable' : workspaceCheck ? 'runtime_unavailable' : 'model_timeout',
              method === BRIDGE_METHODS.skillsList
                ? `Skill catalog scan timed out after ${budget}ms`
                : `Container bridge ${m} timed out after ${budget}ms`,
            ),
          )
        }, budget)
        timer.unref?.()
        signal?.addEventListener('abort', onAbort, { once: true })
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            resolvePromise(v)
          },
          reject: (e) => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', onAbort)
            rejectPromise(e)
          },
        })
        writer.writeControl({ kind: 'req', id, method: m, params: p })
      })

    const initialization = await sendRpc(
      BRIDGE_METHODS.initialize,
      { protocolVersion: BRIDGE_PROTOCOL_VERSION, sdkVersion: SDK_VERSION, networkMode: 'direct' },
      Math.min(timeoutMs, DEFAULT_BRIDGE_INIT_TIMEOUT_MS),
    )
    const { capabilities } = parseBridgeInitialization(initialization)
    const scopedParams = typeof params === 'function'
      ? params(verified)
      : options.workspaceRoot === undefined
        ? params
        : { ...params, workspaceBinding: verifiedWorkspaceBinding(verified) }
    let extra: { expectedLogId?: string | null } = {}
    if (options.beforeDelete) {
      const readIdentity = capabilities.includes(SDK_ATTACHMENT_CAPABILITY)
        ? () => sendRpc(BRIDGE_METHODS.historyAttachmentIdentity, scopedParams, timeoutMs) : undefined
      const next = await options.beforeDelete(readIdentity)
      if (next === false) {
        completed = true
        return { result: { deleted: false } as T, verified }
      }
      extra = next
    }
    const out = await sendRpc(method, { ...scopedParams, ...extra }, timeoutMs) as T
    completed = true
    return { result: out, verified }
  } finally {
    let exited = false
    try {
      child.stdin?.end()
      exited = await waitForExit(child, 1_000)
      if (!exited) {
        child.kill('SIGKILL')
        exited = await waitForExit(child, 250)
      }
    } catch { /* keep the original operation error if one exists */ }
    if (workspaceCheck && completed && !exited && !hasExited(child)) {
      throw new AgentSdkError('runtime_unavailable', 'Could not confirm exit of the Docker workspace preflight process')
    }
  }
}

export async function checkDockerWorkspaceOnTarget(
  options: DockerWorkspaceCheckOptions,
  internalDeps?: InternalContainerDeps,
): Promise<DockerWorkspaceCheckResult> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'DockerWorkspaceCheckOptions are required')
  }
  const target = validateOptionalExecutionTarget(options.executionTarget)
  if (!target) {
    throw new AgentSdkError('invalid_config', 'checkDockerWorkspace requires executionTarget.kind "docker"')
  }
  validateSignal(options.signal, 'checkDockerWorkspace.signal')
  const workspaceRoot = resolveDockerWorkspaceRoot(target, options.workspaceRoot)
  const { result, verified } = await runOneShotBridgeCommand<unknown>({
    target,
    workspaceRoot,
    outputDir: options.outputDir,
    method: BRIDGE_METHODS.workspaceCheck,
    params: (verifiedTarget) => ({
      workspaceRoot: verifiedTarget.normalizedWorkspaceRoot,
      ...(verifiedTarget.normalizedWorkingDirectory ? { workingDirectory: verifiedTarget.normalizedWorkingDirectory } : {}),
      ...(verifiedTarget.normalizedOutputDir ? { outputDir: verifiedTarget.normalizedOutputDir } : {}),
    }),
    signal: options.signal,
    timeoutMs: DEFAULT_CONTROL_RPC_TIMEOUT_MS,
    internalDeps,
  })
  throwIfStartupAborted(options.signal)
  const parsed = BridgeWorkspaceCheckResultSchema.safeParse(result)
  if (!parsed.success) throw new AgentSdkError('protocol_mismatch', `Invalid workspace/check response: ${parsed.error.message}`)
  return { containerId: verified.lockedContainerId, sdkVersion: SDK_VERSION }
}

export async function listContainerOrHostSessions(
  options?: {
    limit?: number
    cursor?: string
    userId?: string
    hostStateDir?: string
    executionTarget?: DockerExecutionTarget
    workspaceRoot?: string
  },
  internalDeps?: InternalContainerDeps,
): Promise<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }> {
  const target = options?.executionTarget
  const workspaceRoot = target?.kind === 'docker' ? resolveDockerWorkspaceRoot(target, options?.workspaceRoot) : undefined
  const hostStateDir = options?.hostStateDir ?? target?.hostStateDir
  if (hostStateDir !== undefined) {
    return listPersistedSessions(
      { limit: options?.limit, cursor: options?.cursor, userId: options?.userId },
      { loomRootDir: hostStateDir, historyWorkspaceBinding: offlineWorkspaceBinding(target, workspaceRoot, internalDeps?.hostPlatform) },
    )
  }
  if (target?.kind === 'docker') {
    const { result } = await runOneShotBridgeCommand<{ sessions: PersistedSessionSummary[]; nextCursor: string | null }>({
      target,
      workspaceRoot,
      method: BRIDGE_METHODS.historyList,
      params: {
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
        ...(options?.cursor !== undefined ? { cursor: options.cursor } : {}),
        ...(options?.userId !== undefined ? { userId: options.userId } : {}),
      },
      timeoutMs: DEFAULT_CONTROL_RPC_TIMEOUT_MS,
      internalDeps,
    })
    return result
  }
  return listPersistedSessions(options)
}

export async function getContainerOrHostSessionMessages(
  options: {
    sessionId: string
    userId?: string
    before?: string
    limitTurns?: number
    hostStateDir?: string
    executionTarget?: DockerExecutionTarget
    workspaceRoot?: string
  },
  internalDeps?: InternalContainerDeps,
): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'getSessionMessages options with sessionId are required')
  }
  const target = options.executionTarget
  const workspaceRoot = target?.kind === 'docker' ? resolveDockerWorkspaceRoot(target, options.workspaceRoot) : undefined
  const hostStateDir = options.hostStateDir ?? target?.hostStateDir
  if (hostStateDir !== undefined) {
    return readSessionMessages(
      {
        sessionId: options.sessionId,
        userId: options.userId,
        before: options.before,
        limitTurns: options.limitTurns,
      },
      { loomRootDir: hostStateDir, historyWorkspaceBinding: offlineWorkspaceBinding(target, workspaceRoot, internalDeps?.hostPlatform) },
    )
  }
  if (target?.kind === 'docker') {
    const { result } = await runOneShotBridgeCommand<{ turns: PersistedTurn[]; nextCursor: string | null }>({
      target,
      workspaceRoot,
      method: BRIDGE_METHODS.historyMessages,
      params: {
        sessionId: options.sessionId,
        ...(options.userId !== undefined ? { userId: options.userId } : {}),
        ...(options.before !== undefined ? { before: options.before } : {}),
        ...(options.limitTurns !== undefined ? { limitTurns: options.limitTurns } : {}),
      },
      timeoutMs: DEFAULT_CONTROL_RPC_TIMEOUT_MS,
      internalDeps,
    })
    return result
  }
  return readSessionMessages(options)
}

export async function hasContainerOrHostPersistedSession(
  options: {
    sessionId: string
    userId?: string
    hostStateDir?: string
    executionTarget?: DockerExecutionTarget
    workspaceRoot?: string
  },
  internalDeps?: InternalContainerDeps,
): Promise<boolean> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new AgentSdkError('invalid_config', 'options with sessionId are required')
  }
  const target = options.executionTarget
  const workspaceRoot = target?.kind === 'docker' ? resolveDockerWorkspaceRoot(target, options.workspaceRoot) : undefined
  const hostStateDir = options.hostStateDir ?? target?.hostStateDir
  if (hostStateDir !== undefined) {
    return hasPersistedSessionState(
      { sessionId: options.sessionId, userId: options.userId },
      { loomRootDir: hostStateDir, historyWorkspaceBinding: offlineWorkspaceBinding(target, workspaceRoot, internalDeps?.hostPlatform) },
    )
  }
  if (target?.kind === 'docker') {
    const { result } = await runOneShotBridgeCommand<{ exists: boolean }>({
      target,
      workspaceRoot,
      method: BRIDGE_METHODS.historyHas,
      params: {
        sessionId: options.sessionId,
        ...(options.userId !== undefined ? { userId: options.userId } : {}),
      },
      timeoutMs: DEFAULT_CONTROL_RPC_TIMEOUT_MS,
      internalDeps,
    })
    return result.exists
  }
  return hasPersistedSessionState(options)
}

export async function deleteContainerPersistedSession(
  options: {
    sessionId: string
    userId?: string
    executionTarget: DockerExecutionTarget
    workspaceRoot?: string
  },
  internalDeps?: InternalContainerDeps,
): Promise<boolean> {
  const sessionId = validateSessionIdInput(options.sessionId)
  const accountKey = resolveAccountKeyFromUserId(options.userId)
  const adapter = internalDeps?.adapter ?? new DockerCliAdapter(options.executionTarget.dockerBinary ?? 'docker')
  const workspaceRoot = resolveDockerWorkspaceRoot(options.executionTarget, options.workspaceRoot)

  // Must run inside the active container so it acquires the same kernel-namespace OS lock!
  const verified = await verifyDockerExecutionTarget({
    target: options.executionTarget,
    workspaceRoot,
    adapter,
    hostPlatform: internalDeps?.hostPlatform,
    packageRoot: internalDeps?.packageRoot,
    explicitBundleDir: internalDeps?.explicitBundleDir,
    skipBundleHostSourceCheck: internalDeps?.skipBundleHostSourceCheck,
  })

  const leaseKey = makeContainerLeaseKey(verified, accountKey, sessionId)
  if (activeContainerPersistedLeases.has(leaseKey) || activeContainerDeleteLeases.has(leaseKey)) {
    throw new AgentSdkError('session_busy', `Persisted session "${sessionId}" is currently active and cannot be deleted`)
  }
  activeContainerDeleteLeases.add(leaseKey)

  try {
    const scope = { sessionId, accountKey, deletionNamespace: containerStateKey(verified) }
    const pending = await AttachmentStore.pendingDeletions(scope)
    const cleanup = new Set<string>()
    let markedLogId: string | undefined
    const { result } = await runOneShotBridgeCommand<{ deleted: boolean }>({
      target: options.executionTarget,
      workspaceRoot,
      verifiedTarget: verified,
      method: BRIDGE_METHODS.historyDelete,
      params: {
        sessionId,
        ...(options.userId !== undefined ? { userId: options.userId } : {}),
      },
      timeoutMs: DEFAULT_SESSION_DELETE_TIMEOUT_MS,
      internalDeps: { ...internalDeps, adapter },
      beforeDelete: async (readIdentity) => {
        if (!readIdentity) {
          if (pending.length > 0) throw new AgentSdkError('protocol_mismatch', 'Container bridge does not support conditional attachment deletion')
          return {}
        }
        const identity = BridgeHistoryAttachmentIdentityResultSchema.safeParse(await readIdentity())
        if (!identity.success) throw new AgentSdkError('protocol_mismatch', 'Invalid container attachment journal identity')
        if (!identity.data.inScope) return false
        const { logId } = identity.data
        for (const oldLogId of pending) {
          if (oldLogId !== logId) cleanup.add(oldLogId)
        }
        if (logId && await new AttachmentStore({ ...scope, logId }).markDeletion()) markedLogId = logId
        return { expectedLogId: logId }
      },
    })
    if (result.deleted && markedLogId) cleanup.add(markedLogId)
    for (const logId of cleanup) await new AttachmentStore({ ...scope, logId }).discardAll()
    return result.deleted || cleanup.size > 0
  } finally {
    activeContainerDeleteLeases.delete(leaseKey)
  }
}

export async function listContainerSkills(
  options: {
    skillsDirs: string[]
    signal?: AbortSignal
    executionTarget: DockerExecutionTarget
  },
  internalDeps?: InternalContainerDeps,
): Promise<SkillsStatus> {
  validateSignal(options.signal, 'listSkills.signal')
  if (options.signal?.aborted) {
    throw new AgentSdkError('skills_unavailable', 'Skill catalog scan cancelled')
  }
  if (
    !Array.isArray(options.skillsDirs) ||
    options.skillsDirs.length < 1 ||
    options.skillsDirs.length > MAX_SKILLS_DIRS ||
    options.skillsDirs.some((d) => typeof d !== 'string' || !d.trim())
  ) {
    throw new AgentSdkError('invalid_config', `listSkills.skillsDirs must have 1 to ${MAX_SKILLS_DIRS} non-empty paths`)
  }
  const { result } = await runOneShotBridgeCommand<SkillsStatus>({
    target: options.executionTarget,
    method: BRIDGE_METHODS.skillsList,
    params: { skillsDirs: options.skillsDirs },
    timeoutMs: SKILL_CATALOG_WAIT_MS,
    signal: options.signal,
    internalDeps,
  })
  return result
}
