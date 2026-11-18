import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { AppServerV1, RunnerV1 } from '@loom/host-protocol'
import { buildRemoteTaskEnv } from '@loom/binary-env'
import type { RunnerDaemonAdapter } from './daemonSupervisor.js'
import { DirectoryRunnerError, runnerErrorMessage } from './directoryErrors.js'
import type { PersistedTaskState, TaskJournal } from './taskJournal.js'
import { validateDirectory } from './workspaceDirectory.js'
import { daemonSupportsIntegrationDelegationPolicy, parseDelegationThreadStart, requireIntegrationDelegationPolicy } from './delegationPolicy.js'

const LEGACY_AUTH_REVOCATION = 'Account authentication was revoked; execution stopped'

export class DirectoryTask {
  private daemon: RunnerDaemonAdapter | undefined
  private activation: Promise<void> | undefined
  private turn: Promise<RunnerV1.RunnerTurnSendResult> | undefined
  private configuration: Promise<RunnerV1.TaskConfigureResult> | undefined
  private releasePromise: Promise<void> | undefined
  private stopPromise: Promise<void> | undefined
  private unsubscribers: Array<() => void> = []
  private running = false
  private stopped = false
  private readonly approvalTimers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(readonly state: PersistedTaskState, private readonly deps: {
    journal: TaskJournal
    managedRoot: string
    auth: () => RunnerV1.RunnerAccountAuthEnv | undefined
    createDaemon: (env: Record<string, string>) => RunnerDaemonAdapter
    broadcast: (event: RunnerV1.RunnerEventEnvelope) => void
    activity: () => void
    isClosing: () => boolean
    supportsDelegationPolicy: () => Promise<boolean>
  }) {
    this.stopped = state.state === 'stopped'
    this.migrateLegacyAuthInterruption()
  }

  get active(): boolean { return this.daemon !== undefined }
  get busy(): boolean { return this.running || this.configuration !== undefined || this.state.state === 'awaiting_approval' }
  private get failed(): boolean { return this.state.state === 'failed' }
  get canRelease(): boolean {
    return !this.busy && (this.state.lastSeq === 0 || existsSync(this.recoveryFile))
  }
  private get recoveryFile(): string { return join(this.deps.journal.taskDir(this.state.taskId), 'context.json') }

  private async validateWorkspace(): Promise<void> {
    const current = await validateDirectory(this.state.worktreePath, { managedRoot: this.deps.managedRoot })
    if (current.remoteCwd !== this.state.worktreePath) {
      throw new DirectoryRunnerError('directory_changed', 'Saved task directory now points to a different location; select it again')
    }
  }

  private save(): void {
    this.state.updatedAt = Date.now()
    this.deps.journal.saveState(this.state)
    this.deps.activity()
  }

  private migrateLegacyAuthInterruption(): void {
    if (this.state.authInterruption || this.state.errorMessage !== LEGACY_AUTH_REVOCATION) return
    let previousState: RunnerV1.RunnerTaskState = this.state.state === 'failed' ? 'idle' : this.state.state
    let executionError: string | undefined
    for (const { threadId, event } of this.deps.journal.readEventsAfter(this.state.taskId, 0)) {
      if (threadId !== this.state.threadId) continue
      if (event.type === 'result') {
        previousState = event.isError ? 'failed' : 'completed'
        if (!event.isError) executionError = undefined
      } else if (event.type === 'error') {
        previousState = 'failed'
        executionError = runnerErrorMessage(event.message)
      } else if (previousState !== 'failed' && ['system_init', 'assistant_text', 'assistant_thinking', 'partial_assistant_text', 'partial_assistant_thinking', 'tool_use', 'tool_result', 'tool_progress', 'api_retry', 'permission_request'].includes(event.type)) {
        // A later request has no terminal result. Authentication recovery may admit a new turn, never replay it.
        previousState = 'running'
        executionError = undefined
      }
    }
    this.state.authInterruption = { revocation: { reason: 'unknown', message: LEGACY_AUTH_REVOCATION }, previousState }
    if (previousState === 'failed') this.state.errorMessage = executionError ?? 'Previous task execution failed before authentication was revoked'
    // Migration is not the revocation event and must not invent its time or caller.
    this.deps.journal.saveState(this.state)
  }

  private get authenticationFailed(): boolean {
    const interruption = this.state.authInterruption
    return this.failed && interruption !== undefined && interruption.recoveredAt === undefined &&
      this.state.errorMessage === interruption.revocation.message
  }

  private recordAuthInterruption(revocation: RunnerV1.RunnerAuthRevocation): void {
    const authenticationFailed = this.authenticationFailed
    const previousState = authenticationFailed ? this.state.authInterruption?.previousState : this.state.state
    this.state.authInterruption = { revocation: { ...revocation, message: runnerErrorMessage(revocation.message) }, previousState }
    if (['running', 'awaiting_approval', 'preparing'].includes(this.state.state) || authenticationFailed) {
      this.state.state = 'failed'
      this.state.errorMessage = this.state.authInterruption.revocation.message
    }
    this.state.pendingPermissions = []
    this.save()
  }

  private recoverAuthentication(): void {
    const interruption = this.state.authInterruption
    if (!interruption || interruption.recoveredAt !== undefined) return
    if (this.authenticationFailed && interruption.previousState !== undefined && interruption.previousState !== 'failed' && interruption.previousState !== 'stopped') {
      this.state.state = interruption.previousState === 'completed' ? 'completed' : 'idle'
      this.state.errorMessage = undefined
    }
    interruption.recoveredAt = Date.now()
    this.save()
  }

  async activate(): Promise<void> {
    if (this.activation) return this.activation
    const activation = this.startDaemon()
    this.activation = activation
    try { await activation }
    finally { if (this.activation === activation) this.activation = undefined }
  }

  private async startDaemon(): Promise<void> {
    if (this.releasePromise) await this.releasePromise
    if (this.authenticationFailed) throw new DirectoryRunnerError('authentication_interrupted', 'Authentication interrupted this request; submit a new request after reconnecting')
    if (this.daemon) return
    if (this.stopped) throw new DirectoryRunnerError('task_stopped', 'Task was stopped')
    await this.validateWorkspace()
    if (this.stopped) throw new DirectoryRunnerError('task_stopped', 'Task was stopped during directory validation')
    if (this.authenticationFailed) throw new DirectoryRunnerError('authentication_interrupted', 'Authentication interrupted this request; submit a new request after reconnecting')
    const auth = this.deps.auth()
    const context = this.state.executionContext
    if (!auth) throw new DirectoryRunnerError('authentication_required', 'Runner requires current account credentials')
    if (!context) throw new DirectoryRunnerError('context_missing', 'Task execution context is missing')
    if (this.state.lastSeq > 0 && !existsSync(this.recoveryFile)) {
      throw new DirectoryRunnerError('recovery_missing', 'Saved native context is missing; refusing to start an empty conversation')
    }
    const env = buildRemoteTaskEnv(context, auth)
    const daemon = this.deps.createDaemon({ ...env, LOOM_SESSION_ID: this.state.sessionId ?? this.state.taskId })
    this.daemon = daemon
    this.unsubscribers = [
      daemon.onEvent((threadId, event) => {
        if (this.daemon === daemon && threadId === this.state.threadId) this.onEvent(event)
      }),
      daemon.onExit((error) => {
        if (this.daemon !== daemon) return
        this.state.state = 'failed'
        this.state.errorMessage = runnerErrorMessage(error)
        this.state.pendingPermissions = []
        this.save()
        void this.release().catch((releaseError: unknown) => {
          this.state.errorMessage = runnerErrorMessage(releaseError)
          this.save()
        })
      }),
    ]
    try {
      await requireIntegrationDelegationPolicy(context.integrationSubsessionDelegation, () => daemonSupportsIntegrationDelegationPolicy(daemon))
      const started = parseDelegationThreadStart(await daemon.request(AppServerV1.APP_SERVER_METHODS.threadStart, {
        cwd: this.state.worktreePath,
        threadId: this.state.threadId,
        sessionId: this.state.sessionId ?? this.state.taskId,
        model: this.state.model,
        permissionMode: this.state.permissionMode,
        recoveryFile: this.recoveryFile,
        initialMessages: this.state.initialMessages,
        maxTurns: this.state.maxTurns,
        ...(context.integrationSubsessionDelegation === undefined ? {} : { integrationSubsessionDelegation: context.integrationSubsessionDelegation }),
      }, 30_000), context.integrationSubsessionDelegation)
      this.state.integrationDelegationPolicy = started.integrationDelegationPolicy
      this.save()
      if (this.stopped) throw new DirectoryRunnerError('task_stopped', 'Task was stopped during startup')
    } catch (error) {
      await this.release()
      throw error
    }
  }

  async updateAuth(auth: RunnerV1.RunnerAccountAuthEnv | undefined, revocation?: RunnerV1.RunnerAuthRevocation): Promise<void> {
    if (!auth) {
      this.recordAuthInterruption(revocation ?? { reason: 'unknown', message: LEGACY_AUTH_REVOCATION })
      await this.release()
      return
    }
    if (this.releasePromise) await this.releasePromise
    if (this.deps.auth() !== auth) return
    if (this.state.authInterruption && this.state.authInterruption.recoveredAt === undefined) {
      await this.release()
      await this.activation?.catch(() => {})
      await this.release()
      await this.turn?.catch(() => {})
      if (this.deps.auth() === auth) this.recoverAuthentication()
      return
    }
    const daemon = this.daemon
    if (!daemon) return
    try {
      await daemon.request(AppServerV1.APP_SERVER_METHODS.authUpdate,
        { env: auth }, 10_000)
    } catch (error) {
      if (this.deps.auth() !== auth) return
      this.recordAuthInterruption({
        reason: 'authentication_unavailable',
        message: `Task credentials could not be updated; execution stopped: ${runnerErrorMessage(error)}`,
        occurredAt: Date.now(),
      })
      await this.release()
      throw error
    }
  }

  send(params: RunnerV1.RunnerTurnSendParams, ensureActive: () => Promise<void>): Promise<RunnerV1.RunnerTurnSendResult> {
    if (this.busy) return Promise.reject(new DirectoryRunnerError('task_busy', 'Task is busy with a turn or configuration'))
    if (this.stopped) return Promise.reject(new DirectoryRunnerError('task_stopped', 'Task was stopped'))
    if (!this.deps.auth()) return Promise.reject(new DirectoryRunnerError('authentication_required', 'Runner requires current account credentials'))
    if (this.state.authInterruption && this.state.authInterruption.recoveredAt === undefined) return Promise.reject(new DirectoryRunnerError('authentication_required', 'Task credentials are being restored; retry after reconnecting'))
    const turn = this.executeSend(params, ensureActive)
    this.turn = turn
    const clear = () => { if (this.turn === turn) this.turn = undefined }
    void turn.then(clear, clear)
    return turn
  }

  configure(params: RunnerV1.TaskConfigureParams): Promise<RunnerV1.TaskConfigureResult> {
    if (this.stopped) return Promise.reject(new DirectoryRunnerError('task_stopped', 'Task was stopped'))
    if (this.busy || !['idle', 'completed', 'failed'].includes(this.state.state)) {
      return Promise.reject(new DirectoryRunnerError('task_busy', 'Task is busy; configure it after the current operation finishes'))
    }
    if (this.deps.isClosing()) return Promise.reject(new DirectoryRunnerError('execution_unavailable', 'Task is closing or being archived'))
    if (this.state.lastSeq > 0 && !existsSync(this.recoveryFile)) {
      return Promise.reject(new DirectoryRunnerError('recovery_missing', 'Saved native context is missing; refusing to discard the active conversation'))
    }
    const configuration = this.executeConfigure(params)
    this.configuration = configuration
    const clear = () => { if (this.configuration === configuration) this.configuration = undefined }
    void configuration.then(clear, clear)
    return configuration
  }

  private async executeConfigure(params: RunnerV1.TaskConfigureParams): Promise<RunnerV1.TaskConfigureResult> {
    await requireIntegrationDelegationPolicy(params.executionContext.integrationSubsessionDelegation, this.deps.supportsDelegationPolicy)
    await this.release()
    if (this.stopped || this.deps.isClosing()) throw new DirectoryRunnerError('execution_unavailable', 'Task was stopped, archived or closed during configuration')
    const next: PersistedTaskState = {
      ...this.state,
      executionContext: { ...params.executionContext },
      integrationDelegationPolicy: undefined,
      model: params.model ?? params.executionContext.model,
      maxTurns: params.maxTurns ?? this.state.maxTurns,
      updatedAt: Date.now(),
    }
    this.deps.journal.saveState(next)
    Object.assign(this.state, next)
    this.deps.activity()
    return { task: next }
  }

  private async executeSend(params: RunnerV1.RunnerTurnSendParams, ensureActive: () => Promise<void>): Promise<RunnerV1.RunnerTurnSendResult> {
    this.state.authInterruption = undefined
    const authInterruption = this.state.authInterruption
    this.running = true
    this.state.state = 'running'
    this.state.errorMessage = undefined
    this.save()
    try {
      await ensureActive()
      await this.validateWorkspace()
      if (this.stopped || !this.deps.auth()) throw new DirectoryRunnerError('execution_unavailable', 'Task was stopped or authentication was revoked')
      if (this.state.authInterruption !== authInterruption) throw new DirectoryRunnerError('authentication_interrupted', 'Authentication changed during this request; submit a new request to continue')
      const daemon = this.daemon
      if (!daemon) throw new DirectoryRunnerError('daemon_missing', 'Task daemon is unavailable')
      await daemon.request(AppServerV1.APP_SERVER_METHODS.turnSend, {
        threadId: this.state.threadId, text: params.text,
        messageId: params.messageId, images: params.images,
      })
      if (!this.stopped && !this.failed && this.state.authInterruption === authInterruption) this.state.state = 'completed'
      return { ok: true, lastSeq: this.state.lastSeq }
    } catch (error) {
      if (!this.stopped && this.state.authInterruption === authInterruption) {
        this.state.state = 'failed'
        this.state.errorMessage = runnerErrorMessage(error)
      }
      throw error
    } finally {
      this.running = false
      this.save()
    }
  }

  async interrupt(): Promise<void> {
    await this.daemon?.request(AppServerV1.APP_SERVER_METHODS.turnInterrupt, { threadId: this.state.threadId }, 5_000)
  }

  async respond(params: RunnerV1.RunnerPermissionRespondParams): Promise<void> {
    if (!this.state.pendingPermissions.some((item) => item.requestId === params.requestId)) return
    const daemon = this.daemon
    if (!daemon) throw new DirectoryRunnerError('daemon_missing', 'Approval task is no longer active')
    await daemon.request(AppServerV1.APP_SERVER_METHODS.permissionRespond, {
      threadId: this.state.threadId, requestId: params.requestId, decision: params.decision,
      updatedInput: params.updatedInput, updatedPermissions: params.updatedPermissions,
    }, 5_000)
    clearTimeout(this.approvalTimers.get(params.requestId))
    this.approvalTimers.delete(params.requestId)
    this.state.pendingPermissions = this.state.pendingPermissions.filter((item) => item.requestId !== params.requestId)
    if (!this.state.pendingPermissions.length && this.state.state === 'awaiting_approval') this.state.state = 'running'
    this.save()
  }

  async setMode(params: RunnerV1.RunnerPermissionSetModeParams): Promise<RunnerV1.RunnerPermissionSetModeResult> {
    const policy = params.offlineApprovalPolicy ?? (params.mode === 'bypassPermissions' ? 'bypassPermissions' : 'waitForApproval')
    if (policy === 'bypassPermissions' || params.mode === 'bypassPermissions') {
      await Promise.all([...this.state.pendingPermissions].map((item) => this.respond({ taskId: this.state.taskId, requestId: item.requestId, decision: 'allow' })))
    }
    await this.daemon?.request(AppServerV1.APP_SERVER_METHODS.threadSetPermissionMode, { threadId: this.state.threadId, mode: params.mode }, 5_000)
    this.state.permissionMode = params.mode
    this.state.offlineApprovalPolicy = policy
    this.save()
    return { ok: true, mode: params.mode, offlineApprovalPolicy: policy }
  }

  private onEvent(event: AppServerV1.ServerEvent): void {
    if (event.type === 'session_changes') return
    if (event.type === 'permission_request') {
      if (!this.state.pendingPermissions.some((item) => item.requestId === event.requestId)) {
        this.state.pendingPermissions.push({
          requestId: event.requestId, toolName: event.toolName, toolUseId: event.toolUseId,
          input: event.input, createdAt: Date.now(),
        })
      }
      this.state.state = 'awaiting_approval'
      const automatic = this.state.permissionMode === 'bypassPermissions' || this.state.offlineApprovalPolicy === 'bypassPermissions'
      const timer = setTimeout(() => {
        void this.respond({ taskId: this.state.taskId, requestId: event.requestId, decision: automatic ? 'allow' : 'deny' })
          .catch((error) => { this.state.errorMessage = runnerErrorMessage(error); this.save() })
      }, automatic ? 0 : 24 * 60 * 60 * 1000)
      timer.unref?.()
      this.approvalTimers.set(event.requestId, timer)
    } else if (event.type === 'permission_cancel') {
      clearTimeout(this.approvalTimers.get(event.requestId))
      this.approvalTimers.delete(event.requestId)
      this.state.pendingPermissions = this.state.pendingPermissions.filter((item) => item.requestId !== event.requestId)
    } else if (event.type === 'error') {
      this.state.errorMessage = event.message
    } else if (event.type === 'result') {
      this.state.pendingPermissions = []
      this.state.state = event.isError ? 'failed' : 'completed'
    }
    this.deps.broadcast(this.deps.journal.appendEvent(this.state, event))
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    this.stopped = true
    this.state.state = 'stopped'
    this.state.pendingPermissions = []
    const stopping = this.finishStop()
    this.stopPromise = stopping
    void stopping.catch(() => { if (this.stopPromise === stopping) this.stopPromise = undefined })
    return stopping
  }

  private async finishStop(): Promise<void> {
    await this.release()
    await this.activation?.catch(() => {})
    await this.release()
    await this.turn?.catch(() => {})
    await this.configuration?.catch(() => {})
    this.save()
  }

  release(): Promise<void> {
    if (this.releasePromise) return this.releasePromise
    const daemon = this.daemon
    if (!daemon) return Promise.resolve()
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe()
    for (const timer of this.approvalTimers.values()) clearTimeout(timer)
    this.approvalTimers.clear()
    const releasing = Promise.resolve().then(() => daemon.close()).then(() => {
      if (this.daemon === daemon) this.daemon = undefined
    }).finally(() => { if (this.releasePromise === releasing) this.releasePromise = undefined })
    this.releasePromise = releasing
    return releasing
  }
}
