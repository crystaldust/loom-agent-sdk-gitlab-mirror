import { AgentSdkError } from './errors.js'
import {
  normalizeResumeOptions,
  SessionOwner,
  SessionStartupCleanupError,
  validateSessionOptions,
} from './sessionOwner.js'
import type { AgentSession, AgentSessionManager, ResumeAgentSessionOptions, ResumedAgentSession, SessionOptions } from './types.js'

export class SessionManager implements AgentSessionManager {
  private current?: AgentSession
  private operation?: Promise<unknown>
  private closed = false
  private disposal?: Promise<void>

  replaceSession(options: SessionOptions): Promise<AgentSession> {
    return this.replace(() => validateSessionOptions(options), () => SessionOwner.create(options))
  }

  resumeSession(options: ResumeAgentSessionOptions): Promise<ResumedAgentSession> {
    return this.replace(
      () => validateSessionOptions(normalizeResumeOptions(options).sessionOptions),
      () => SessionOwner.resume(options),
    )
  }

  getSession(): AgentSession | undefined {
    if (this.closed || this.operation) return undefined
    return this.current?.getState().lifecycle === 'ready' ? this.current : undefined
  }

  closeSession(): Promise<void> {
    return this.perform(() => this.closeCurrent())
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
    await this.closeCurrent()
  }

  private async closeCurrent(): Promise<void> {
    if (!this.current) return
    await this.current.dispose()
    this.current = undefined
  }

  private ensureOpen(): void {
    if (this.closed) throw new AgentSdkError('session_closed', 'Session manager is closed')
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

  private replace<Result extends AgentSession | ResumedAgentSession>(
    validate: () => void,
    open: () => Promise<Result>,
  ): Promise<Result> {
    return this.perform(async () => {
      this.ensureOpen()
      validate()
      if (this.current?.getState().activeRun) {
        throw new AgentSdkError('session_busy', 'The current session has an active run. Close it explicitly to interrupt.')
      }
      await this.closeCurrent()
      this.ensureOpen()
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
    })
  }
}
