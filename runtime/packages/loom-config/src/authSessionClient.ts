import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import type { AuthStoreCommand, AuthVersion } from '@loom/host-protocol/auth-store/v1'
import { AuthStoreOutputFrameSchema, AuthStoreRequestFrameSchema, type AuthStoreEventFrame, type AuthStoreResponseFrame } from '@loom/host-protocol/auth-store/v1/wire'

type Response = AuthStoreResponseFrame['response']
export type AuthSessionRequestOptions = { signal?: AbortSignal; timeoutMs?: number }
type DisconnectStage = 'eof' | 'input_error' | 'output_error' | 'write_error' | 'invalid_frame' | 'spawn_error' | 'exit' | 'disposed'
export type AuthSessionDiagnostic =
  | { event: 'request_failed'; command: AuthStoreCommand['command']; stage: 'timeout' | 'canceled'; code: 'operation_result_unknown'; durationMs: number }
  | { event: 'transport_closed'; stage: DisconnectStage; code: 'helper_disconnected'; systemCode?: string }
  | { event: 'helper_exit'; exitCode: number | null; signal: NodeJS.Signals | null }
export interface AuthSessionTransport {
  input: Readable
  output: Writable
  dispose(): void
  waitForExit?(): Promise<void>
}
export class AuthSessionClientError extends Error {
  constructor(readonly code: 'helper_disconnected' | 'operation_result_unknown' | 'invalid_request', message: string, readonly diagnostic?: AuthSessionDiagnostic) {
    super(message); this.name = 'AuthSessionClientError'
  }
}

// No raw frames, command payloads or parser diagnostics enter errors or logging.
export class AuthSessionClient {
  private readonly pending = new Map<string, { resolve(value: Response): void; reject(error: Error): void; cleanup(): void }>()
  private readonly listeners = new Set<(event: AuthStoreEventFrame) => void>()
  private readonly reader: ReturnType<typeof createInterface>
  private disconnected = false
  private timedOut = false
  private disconnectDiagnostic?: AuthSessionDiagnostic

  get needsReconnect(): boolean { return this.disconnected || this.timedOut }

  waitForExit(): Promise<void> { return this.transport.waitForExit?.() ?? Promise.resolve() }

  constructor(private readonly transport: AuthSessionTransport, private readonly onDiagnostic?: (diagnostic: AuthSessionDiagnostic) => void) {
    this.reader = createInterface({ input: transport.input, crlfDelay: Infinity })
    this.reader.on('line', line => this.receive(line))
    this.reader.on('close', () => this.disconnect('eof'))
    transport.input.on('error', () => this.disconnect('input_error'))
    transport.output.on('error', () => this.disconnect('output_error'))
  }

  // The host must resolve and verify its own bundled native binary before calling.
  // There is no user PATH, environment override, Node runtime or shell fallback.
  static spawn(options: { binaryPath: string; onDiagnostic?: (diagnostic: AuthSessionDiagnostic) => void }): AuthSessionClient {
    if (!isAbsolute(options.binaryPath)) throw new Error('Authentication helper requires a verified absolute path')
    const child = spawn(options.binaryPath, ['--internal-auth-store-stdio'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false })
    let resolveExit!: () => void
    let rejectExit!: (error: Error) => void
    let killTimer: ReturnType<typeof setTimeout> | undefined
    let exitTimer: ReturnType<typeof setTimeout> | undefined
    let processFinished = false
    let stopFailed = false
    const exitWait = () => {
      const promise = new Promise<void>((resolve, reject) => { resolveExit = resolve; rejectExit = reject })
      // Fast disposal may have no awaiting owner. Explicit replacement still
      // observes this attempt's rejection through waitForExit().
      void promise.catch(() => {})
      return promise
    }
    let exited = exitWait()
    const finished = () => { processFinished = true; clearTimeout(killTimer); clearTimeout(exitTimer); resolveExit() }
    const terminate = () => {
      if (processFinished) return
      if (stopFailed) { stopFailed = false; exited = exitWait() }
      try { child.stdin.end() } catch { /* A broken pipe must not skip process termination. */ }
      if (child.exitCode !== null || child.signalCode !== null) { finished(); return }
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGKILL') } catch { /* Confirm actual exit before deciding this attempt failed. */ }
        }
      }, 2000)
      killTimer.unref()
      exitTimer = setTimeout(() => {
        stopFailed = true
        rejectExit(new AuthSessionClientError('helper_disconnected', 'Authentication helper did not exit'))
      }, 4000)
      exitTimer.unref()
      try { child.kill('SIGTERM') } catch { /* Escalation and exit confirmation still run. */ }
    }
    child.once('exit', finished)
    child.once('error', () => { if (child.pid === undefined) finished() })
    const client = new AuthSessionClient({
      input: child.stdout,
      output: child.stdin,
      dispose: terminate,
      waitForExit: () => {
        if (processFinished || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
        // A later close retries termination of the same owned process after a
        // failed attempt, rather than permanently reusing a rejected wait.
        if (stopFailed) terminate()
        return exited
      },
    }, options.onDiagnostic)
    child.on('error', (error: Error) => {
      const code = 'code' in error && typeof error.code === 'string' && /^(?:ENOENT|EACCES|ENOEXEC|EMFILE|ENFILE|ENOMEM|EAGAIN|EPERM)$/.test(error.code) ? error.code : undefined
      client.disconnect('spawn_error', code)
    })
    child.on('exit', (exitCode, signal) => {
      client.diagnose({ event: 'helper_exit', exitCode, signal: signal ?? null })
      client.disconnect('exit')
    })
    return client
  }

  request(command: AuthStoreCommand, options: AuthSessionRequestOptions = {}): Promise<Response> {
    return this.sendRequest(command, options)
  }

  private sendRequest(command: AuthStoreCommand, options: AuthSessionRequestOptions, onResponse?: () => void): Promise<Response> {
    if (this.disconnected) return Promise.reject(new AuthSessionClientError('helper_disconnected', 'Authentication helper disconnected', this.disconnectDiagnostic))
    const frame = AuthStoreRequestFrameSchema.safeParse({ type: 'request', id: randomUUID(), command })
    if (!frame.success) return Promise.reject(new AuthSessionClientError('invalid_request', 'Invalid authentication command'))
    if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) return Promise.reject(new AuthSessionClientError('invalid_request', 'Invalid authentication timeout'))
    if (options.signal?.aborted) {
      const diagnostic: AuthSessionDiagnostic = { event: 'request_failed', command: command.command, stage: 'canceled', code: 'operation_result_unknown', durationMs: 0 }
      this.diagnose(diagnostic)
      return Promise.reject(new AuthSessionClientError('operation_result_unknown', 'Authentication request canceled', diagnostic))
    }
    return new Promise<Response>((resolve, reject) => {
      const id = frame.data.id
      const startedAt = performance.now()
      const fail = (stage: 'canceled' | 'timeout') => {
        if (!this.pending.has(id)) return
        if (stage === 'timeout') this.timedOut = true
        const diagnostic: AuthSessionDiagnostic = { event: 'request_failed', command: command.command, stage, code: 'operation_result_unknown', durationMs: Math.max(0, Math.round(performance.now() - startedAt)) }
        this.pending.get(id)?.cleanup()
        this.pending.delete(id)
        this.diagnose(diagnostic)
        reject(new AuthSessionClientError('operation_result_unknown', stage === 'canceled' ? 'Authentication request canceled' : 'Authentication operation result unknown', diagnostic))
      }
      const cancel = () => {
        fail('canceled')
      }
      const timer = setTimeout(() => {
        fail('timeout')
      }, options.timeoutMs ?? 30000)
      timer.unref()
      this.pending.set(id, { resolve(value) { onResponse?.(); resolve(value) }, reject, cleanup() { clearTimeout(timer); options.signal?.removeEventListener('abort', cancel) } })
      options.signal?.addEventListener('abort', cancel, { once: true })
      try { this.transport.output.write(JSON.stringify(frame.data) + '\n', error => { if (error) this.disconnect('write_error') }) }
      catch { this.disconnect('write_error') }
    })
  }

  async subscribe(listener: (event: AuthStoreEventFrame) => void, afterVersion?: AuthVersion, options: AuthSessionRequestOptions = {}): Promise<() => void> {
    let eventCount = 0
    let eventsAtResponse: number | undefined
    const observer = (event: AuthStoreEventFrame) => { eventCount++; listener(event) }
    this.listeners.add(observer)
    try {
      // Promise continuations can run after later frames in the same input chunk.
      // Only those later events supersede the response, not earlier broadcasts.
      const response = await this.sendRequest({ command: 'subscribe', ...(afterVersion ? { afterVersion } : {}) }, options, () => { eventsAtResponse = eventCount })
      if (response.kind === 'snapshot') { if (eventCount === eventsAtResponse) listener({ type: 'changed', snapshot: response.snapshot }) }
      else if (response.kind === 'error') { if (eventCount === eventsAtResponse) listener({ type: 'storeError', error: response.error }) }
      else throw new AuthSessionClientError('helper_disconnected', 'Invalid authentication subscription response')
      return () => { this.listeners.delete(observer) }
    } catch (error) { this.listeners.delete(observer); throw error }
  }

  queryOperation(operationId: string): Promise<Response> {
    return this.request({ command: 'queryOperation', operationId })
  }

  private receive(line: string) {
    if (this.disconnected) return
    let value: unknown
    try { if (Buffer.byteLength(line) > 1024 * 1024) throw new Error('Frame too large'); value = JSON.parse(line) }
    catch { this.disconnect('invalid_frame'); return }
    const parsed = AuthStoreOutputFrameSchema.safeParse(value)
    if (!parsed.success) { this.disconnect('invalid_frame'); return }
    if (parsed.data.type === 'response') {
      const pending = this.pending.get(parsed.data.id)
      if (!pending) return // Canceled or timed out calls may still complete remotely.
      this.pending.delete(parsed.data.id)
      pending.cleanup()
      pending.resolve(parsed.data.response)
    } else {
      for (const listener of this.listeners) { try { listener(parsed.data) } catch { /* UI observers cannot break the private pipe. */ } }
    }
  }

  private diagnose(diagnostic: AuthSessionDiagnostic): void {
    try { this.onDiagnostic?.(diagnostic) } catch { /* Diagnostics cannot alter authentication or cleanup. */ }
  }

  dispose(): void { this.disconnect('disposed') }

  private disconnect(stage: DisconnectStage, systemCode?: string): void {
    if (this.disconnected) return
    this.disconnected = true
    const diagnostic: AuthSessionDiagnostic = { event: 'transport_closed', stage, code: 'helper_disconnected', ...(systemCode ? { systemCode } : {}) }
    this.disconnectDiagnostic = diagnostic
    this.diagnose(diagnostic)
    for (const pending of this.pending.values()) {
      pending.cleanup()
      pending.reject(new AuthSessionClientError('helper_disconnected', 'Authentication helper disconnected', diagnostic))
    }
    this.pending.clear()
    for (const listener of this.listeners) { try { listener({ type: 'storeError', error: { code: 'helper_disconnected' } }) } catch { /* Observer failure is isolated. */ } }
    this.listeners.clear()
    this.reader.close()
    try { this.transport.dispose() } catch { /* Pending calls already received a fixed transport error. */ }
  }
}
