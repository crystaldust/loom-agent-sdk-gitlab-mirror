import { throwIfStartupAborted } from './appServerClient.js'
import { ContainerSessionProxy, validateContainerSessionInputs } from './container/containerSessionProxy.js'
import { AgentSdkError, errorMessage, scrubApiKey } from './errors.js'
import { validateOptionalExecutionTarget } from './executionTarget.js'
import {
  normalizeResumeOptions,
  SessionOwner,
  SessionStartupCleanupError,
  validateSessionOptions,
} from './sessionOwner.js'
import type { AgentSession, AgentSessionManager, ResumeAgentSessionOptions, ResumedAgentSession, SessionOptions } from './types.js'

export class SessionManager implements AgentSessionManager {
  private current?: AgentSession
  private staged?: AgentSession
  private operation?: Promise<unknown>
  private closed = false
  private disposal?: Promise<void>

  replaceSession(options: SessionOptions): Promise<AgentSession> {
    return this.perform(async () => {
      this.ensureOpen()
      if (validateOptionalExecutionTarget(options?.executionTarget)) {
        validateContainerSessionInputs(options)
        return this.replaceCurrent(() => ContainerSessionProxy.create(options), options.signal)
      }
      validateSessionOptions(options)
      return this.replaceCurrent(() => SessionOwner.create(options), options.signal)
    })
  }

  resumeSession(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession> {
    return this.perform(async () => {
      this.ensureOpen()
      const dockerTarget = validateOptionalExecutionTarget(options?.executionTarget)
      const { sessionOptions, limitTurns } = normalizeResumeOptions(options)
      if (dockerTarget) {
        const { accountKey, normalizedModel } = validateContainerSessionInputs({ ...sessionOptions, executionTarget: dockerTarget })
        const requested = { ...options, model: normalizedModel, executionTarget: dockerTarget }
        this.ensureIdle()
        const current = this.current
        if (!current) return this.replaceCurrent(() => ContainerSessionProxy.resume(requested), requested.signal)
        if (current instanceof ContainerSessionProxy && await current.ownsResumeTarget(requested, accountKey)) {
          current.readResumeHistoryPage(limitTurns)
          return this.replaceCurrent(() => ContainerSessionProxy.resume(requested), requested.signal)
        }
        return this.resumeContainerBeforeClosingCurrent(requested)
      }
      const { accountKey, model } = validateSessionOptions(sessionOptions)
      const requested = { ...options, model }
      this.ensureIdle()
      const current = this.current
      if (!current) return this.replaceCurrent(() => SessionOwner.resume(requested), requested.signal)
      if (current instanceof SessionOwner && current.ownsPersistedSession(requested.sessionId, accountKey)) {
        // Reopening the current journal requires the existing lease to be released.
        current.readResumeHistoryPage(limitTurns)
        return this.replaceCurrent(() => SessionOwner.resume(requested), requested.signal)
      }
      return this.resumeBeforeClosingCurrent(requested)
    })
  }

  getSession(): AgentSession | undefined {
    if (this.closed || this.operation) return undefined
    return this.current?.getState().lifecycle === 'ready' ? this.current : undefined
  }

  closeSession(): Promise<void> {
    return this.perform(() => this.closeOwnedSessions())
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.closed = true
    const operation = this.operation
    this.disposal = this.finishShutdown(operation).catch((err) => {
      this.disposal = undefined
      throw err
    })
    return this.disposal
  }

  private async finishShutdown(operation: Promise<unknown> | undefined): Promise<void> {
    // A failed operation can still own a Runtime. Its reference is retained until close succeeds.
    await operation?.catch(() => undefined)
    await this.closeOwnedSessions()
  }

  private async closeCurrent(): Promise<void> {
    if (!this.current) return
    await this.current.dispose()
    this.current = undefined
  }

  private async closeStaged(): Promise<void> {
    if (!this.staged) return
    await this.staged.dispose()
    this.staged = undefined
  }

  private async closeOwnedSessions(): Promise<void> {
    const results = await Promise.allSettled([this.closeCurrent(), this.closeStaged()])
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new AgentSdkError('session_closed', 'Session manager is closed')
  }

  private ensureIdle(): void {
    if ((this.current instanceof ContainerSessionProxy && this.current.hasPendingRun()) || this.current?.getState().activeRun) {
      throw new AgentSdkError('session_busy', 'The current session has an active run. Close it explicitly to interrupt.')
    }
  }

  private perform<Result>(operation: () => Promise<Result>): Promise<Result> {
    if (this.closed) return Promise.reject(new AgentSdkError('session_closed', 'Session manager is closed'))
    if (this.operation) return Promise.reject(new AgentSdkError('session_busy', 'A session change is already in progress'))
    const pending = Promise.resolve().then(operation)
    this.operation = pending
    const clear = () => { this.operation = undefined }
    void pending.then(clear, clear)
    return pending
  }

  private async replaceCurrent<Result extends AgentSession | ResumedAgentSession>(
    open: () => Promise<Result>,
    signal?: AbortSignal,
  ): Promise<Result> {
    this.ensureIdle()
    await this.closeStaged()
    this.ensureOpen()
    throwIfStartupAborted(signal)
    this.ensureIdle()
    await this.closeCurrent()
    this.ensureOpen()
    throwIfStartupAborted(signal)
    let result: Result
    try {
      result = await open()
    } catch (err) {
      if (err instanceof SessionStartupCleanupError) this.current = err.session
      throw err
    }
    this.current = 'session' in result ? result.session : result
    this.ensureOpen()
    return result
  }

  private async resumeBeforeClosingCurrent(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession> {
    await this.closeStaged()
    this.ensureOpen()
    throwIfStartupAborted(options.signal)
    this.ensureIdle()
    let result: Awaited<ReturnType<typeof SessionOwner.resume>>
    try {
      result = await SessionOwner.resume(options, { stageEvents: true })
      this.staged = result.session
    } catch (err) {
      if (err instanceof SessionStartupCleanupError) this.staged = err.session
      throw err
    }
    try {
      this.ensureOpen()
      throwIfStartupAborted(options.signal)
      this.ensureIdle()
      if (result.session.getState().lifecycle !== 'ready') {
        throw new AgentSdkError('runtime_crashed', 'Restored Runtime exited before session switch')
      }
      await this.closeCurrent()
      this.ensureOpen()
      throwIfStartupAborted(options.signal)
      if (result.session.getState().lifecycle !== 'ready') {
        throw new AgentSdkError('runtime_crashed', 'Restored Runtime exited during session switch')
      }
    } catch (err) {
      try {
        await this.closeStaged()
      } catch (cleanupError) {
        const message = scrubApiKey(`Session switch failed: ${errorMessage(err)}; staged Runtime cleanup failed: ${errorMessage(cleanupError)}`, options.model.apiKey)
        throw new AgentSdkError('runtime_unavailable', message, cleanupError)
      }
      throw err
    }
    this.current = result.session
    this.staged = undefined
    result.session.publishStagedEvents()
    return result
  }

  private async resumeContainerBeforeClosingCurrent(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession> {
    await this.closeStaged()
    this.ensureOpen()
    throwIfStartupAborted(options.signal)
    this.ensureIdle()
    let result: Awaited<ReturnType<typeof ContainerSessionProxy.resume>>
    try {
      result = await ContainerSessionProxy.resume(options, { stageEvents: true })
      this.staged = result.session
    } catch (err) {
      if (err instanceof SessionStartupCleanupError) this.staged = err.session
      throw err
    }
    try {
      this.ensureOpen()
      throwIfStartupAborted(options.signal)
      this.ensureIdle()
      if (result.session.getState().lifecycle !== 'ready') {
        throw new AgentSdkError('runtime_crashed', 'Restored container session exited before session switch')
      }
      await this.closeCurrent()
      this.ensureOpen()
      throwIfStartupAborted(options.signal)
      if (result.session.getState().lifecycle !== 'ready') {
        throw new AgentSdkError('runtime_crashed', 'Restored container session exited during session switch')
      }
    } catch (err) {
      try {
        await this.closeStaged()
      } catch (cleanupError) {
        const message = scrubApiKey(
          `Session switch failed: ${errorMessage(err)}; staged container cleanup failed: ${errorMessage(cleanupError)}`,
          options.model.apiKey,
        )
        throw new AgentSdkError('runtime_unavailable', message, cleanupError)
      }
      throw err
    }
    this.current = result.session
    this.staged = undefined
    result.session.publishStagedEvents()
    return result
  }
}
