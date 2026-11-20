import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { AgentSdkError, errorMessage, mapRuntimeErrorCode, scrubApiKey } from './errors.js'
import { SDK_VERSION } from './version.js'
import {
  DETACH_FOR_PROCESS_GROUP,
  GRACEFUL_STDIN_EOF_EXIT_MS,
  hasExited,
  isTreeAlive,
  terminateProcessTree,
  waitForExit,
} from './processTree.js'
import {
  APP_SERVER_METHODS,
  APP_SERVER_PROTOCOL_VERSION,
  DEFAULT_CONTROL_RPC_TIMEOUT_MS,
  DEFAULT_INITIALIZE_TIMEOUT_MS,
  DEFAULT_TURN_INTERRUPT_TIMEOUT_MS,
  InitializeResultSchema,
  JsonRpcResponseSchema,
  OkResultSchema,
  SDK_SERVER_CAPABILITY_JOURNAL,
  SDK_SERVER_CAPABILITY_SKILLS,
  ServerNotificationSchema,
  SessionDeleteResultSchema,
  ThreadStartResultSchema,
  type InitializeResult,
  type PermissionRespondParams,
  type ServerEvent,
  type ThreadStartParams,
  type ThreadStartResult,
  type TurnSendParams,
} from './protocol/v1.js'

const IGNORED_INTERNAL_EVENT_TYPES = new Set([
  'ade_capabilities',
  'image_context',
  'kernel_trace',
  'subactivity',
  'error_notice',
  'hook_event',
  'session_changes',
  'assistant_thinking',
  'partial_assistant_thinking',
  'subagent_update',
  'task_notification',
])

export interface AppServerClientOptions {
  runtimePath: string
  cwd: string
  env: NodeJS.ProcessEnv
  apiKeyForRedaction?: string
  requireSkillsCapability?: boolean
  onEvent: (threadId: string, event: ServerEvent) => void
  onExit: (info: { code: number | null; signal: NodeJS.Signals | null; stderrTail: string }) => void
  onDiagnostic?: (level: 'info' | 'warn' | 'error', message: string) => void
  onProtocolError?: (message: string) => void
}

interface PendingRpc {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

const MAX_STDERR_CHARS = 8192

export class AppServerClient {
  private proc: ChildProcess | null = null
  private nextId = 1
  private pending = new Map<number, PendingRpc>()
  private disposePromise: Promise<void> | null = null
  private disposed = false
  private stderrTail = ''
  private initialized = false
  private serverCapabilities: string[] = []
  private exitNotified = false
  private transportFailing = false
  private stdoutDrained = false
  private stdoutDrainPromise: Promise<void> = Promise.resolve()
  private exitPromise: Promise<void> = Promise.resolve()

  constructor(private readonly opts: AppServerClientOptions) {}

  get hasExited(): boolean {
    return this.proc === null ? this.disposed : hasExited(this.proc)
  }

  get hasTransportTerminated(): boolean {
    return this.disposed || this.transportFailing || this.hasExited
  }

  get capabilities(): readonly string[] {
    return this.serverCapabilities
  }

  async waitForSettledExit(): Promise<void> {
    await this.exitPromise
  }

  async start(): Promise<InitializeResult> {
    if (this.proc) {
      throw new AgentSdkError('runtime_unavailable', 'AppServerClient already started')
    }
    const child = spawn(this.opts.runtimePath, [], {
      cwd: this.opts.cwd,
      env: this.opts.env,
      // Closing the protocol input stops and drains active turns on Windows.
      stdio: DETACH_FOR_PROCESS_GROUP ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: DETACH_FOR_PROCESS_GROUP,
    })
    this.proc = child

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        child.removeListener('spawn', onSpawn)
        reject(new AgentSdkError('runtime_unavailable', `Failed to spawn runtime: ${err.message}`, err))
      }
      const onSpawn = () => {
        child.removeListener('error', onError)
        resolve()
      }
      child.once('error', onError)
      child.once('spawn', onSpawn)
    })

    if (child.stderr) {
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        const clean = scrubApiKey(chunk, this.opts.apiKeyForRedaction)
        this.stderrTail = (this.stderrTail + clean).slice(-MAX_STDERR_CHARS)
      })
      child.stderr.on('error', (err) => this.failTransport(`Runtime stderr failed: ${err.message}`))
    }

    let resolveStdoutDrain!: () => void
    this.stdoutDrained = child.stdout ? false : true
    const markStdoutDrained = () => {
      if (this.stdoutDrained) return
      this.stdoutDrained = true
      resolveStdoutDrain()
    }
    this.stdoutDrainPromise = child.stdout
      ? new Promise<void>((resolve) => {
          resolveStdoutDrain = resolve
        })
      : Promise.resolve()

    if (child.stdout) {
      const decoder = new StringDecoder('utf8')
      let stdoutLineBuffer = ''
      const flushCompleteLines = () => {
        let nlIdx = stdoutLineBuffer.indexOf('\n')
        while (nlIdx !== -1) {
          let line = stdoutLineBuffer.slice(0, nlIdx)
          if (line.endsWith('\r')) line = line.slice(0, -1)
          stdoutLineBuffer = stdoutLineBuffer.slice(nlIdx + 1)
          this.handleLine(line)
          nlIdx = stdoutLineBuffer.indexOf('\n')
        }
      }
      child.stdout.on('data', (chunk: Buffer | string) => {
        stdoutLineBuffer += typeof chunk === 'string' ? chunk : decoder.write(chunk)
        flushCompleteLines()
      })
      child.stdout.on('end', () => {
        stdoutLineBuffer += decoder.end()
        flushCompleteLines()
        // Any unterminated fragment at EOF (crash mid-frame) is dropped rather than misclassified as protocol_mismatch.
        stdoutLineBuffer = ''
        markStdoutDrained()
      })
      child.stdout.on('close', () => {
        stdoutLineBuffer = ''
        markStdoutDrained()
        void (async () => {
          if (this.disposed || this.transportFailing || hasExited(child)) return
          await waitForExit(child, 50)
          if (!this.disposed && !this.transportFailing && !hasExited(child)) {
            this.failTransport('Runtime stdout channel closed')
          }
        })()
      })
      child.stdout.on('error', (err) => this.failTransport(`Runtime stdout failed: ${err.message}`))
    }

    let resolveExitPromise!: () => void
    this.exitPromise = new Promise<void>((resolve) => {
      resolveExitPromise = resolve
    })

    child.on('exit', (code, signal) => {
      void (async () => {
        try {
          await this.waitForStdoutDrain(250)
          this.rejectAllPending(
            new AgentSdkError(
              'runtime_crashed',
              `Runtime exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
            ),
          )
          if (!this.exitNotified && !this.disposed) {
            this.exitNotified = true
            this.opts.onExit({ code, signal, stderrTail: this.stderrTail })
          }
          await this.dispose().catch(err => this.opts.onDiagnostic?.('error', `Runtime exit cleanup failed: ${errorMessage(err)}`))
        } finally {
          resolveExitPromise()
        }
      })()
    })

    child.on('error', (err) => {
      this.failTransport(`Runtime process error: ${err.message}`)
    })
    child.stdin?.on('error', (err) => {
      this.failTransport(`Runtime stdin failed: ${err.message}`)
    })

    try {
      const rawResult = await this.callRpc(
        APP_SERVER_METHODS.initialize,
        {
          protocolVersion: APP_SERVER_PROTOCOL_VERSION,
          clientInfo: { name: 'loom-agent-sdk', version: SDK_VERSION, host: 'electron' },
          capabilities: ['thread-api'],
        },
        DEFAULT_INITIALIZE_TIMEOUT_MS,
      )
      const parsed = InitializeResultSchema.safeParse(rawResult)
      if (!parsed.success) {
        throw new AgentSdkError('protocol_mismatch', `Invalid initialize response: ${parsed.error.message}`)
      }
      if (parsed.data.protocolVersion !== APP_SERVER_PROTOCOL_VERSION) {
        throw new AgentSdkError(
          'protocol_mismatch',
          `Protocol version mismatch: expected ${APP_SERVER_PROTOCOL_VERSION}, got ${parsed.data.protocolVersion}`,
        )
      }
      if (!parsed.data.capabilities.includes('thread-api')) {
        throw new AgentSdkError('protocol_mismatch', 'Runtime did not confirm the required thread-api capability')
      }
      if (!parsed.data.capabilities.includes(SDK_SERVER_CAPABILITY_JOURNAL)) {
        throw new AgentSdkError('protocol_mismatch', `Runtime did not confirm the required ${SDK_SERVER_CAPABILITY_JOURNAL} capability`)
      }
      if (this.opts.requireSkillsCapability && !parsed.data.capabilities.includes(SDK_SERVER_CAPABILITY_SKILLS)) {
        throw new AgentSdkError('protocol_mismatch', `Runtime did not confirm the required ${SDK_SERVER_CAPABILITY_SKILLS} capability`)
      }
      this.serverCapabilities = [...parsed.data.capabilities]
      this.initialized = true
      return parsed.data
    } catch (err) {
      await this.dispose().catch(() => {})
      if (err instanceof AgentSdkError) throw err
      throw new AgentSdkError('runtime_unavailable', `Runtime initialize failed: ${errorMessage(err)}`, err)
    }
  }

  async startThread(params: ThreadStartParams): Promise<ThreadStartResult> {
    this.ensureReady()
    const raw = await this.callRpc(APP_SERVER_METHODS.threadStart, params, DEFAULT_CONTROL_RPC_TIMEOUT_MS)
    const parsed = ThreadStartResultSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AgentSdkError('protocol_mismatch', `Invalid thread/start response: ${parsed.error.message}`)
    }
    return parsed.data
  }

  async stopThread(threadId: string, timeoutMs = DEFAULT_CONTROL_RPC_TIMEOUT_MS): Promise<void> {
    if (!this.proc || hasExited(this.proc)) return
    const raw = await this.callRpc(APP_SERVER_METHODS.threadStop, { threadId }, timeoutMs)
    const parsed = OkResultSchema.safeParse(raw)
    if (!parsed.success || !parsed.data.ok) {
      throw new AgentSdkError('runtime_crashed', 'thread/stop failed')
    }
  }

  async sendTurn(params: TurnSendParams): Promise<void> {
    this.ensureReady()
    const raw = await this.callRpc(APP_SERVER_METHODS.turnSend, params, undefined)
    const parsed = OkResultSchema.safeParse(raw)
    if (!parsed.success || !parsed.data.ok) throw new AgentSdkError('protocol_mismatch', 'Invalid turn/send acknowledgement')
  }

  async interruptTurn(threadId: string, runId?: string, timeoutMs = DEFAULT_TURN_INTERRUPT_TIMEOUT_MS): Promise<boolean> {
    if (!this.proc || hasExited(this.proc)) return true
    const raw = await this.callRpc(
      APP_SERVER_METHODS.turnInterrupt,
      { threadId, ...(runId ? { runId } : {}) },
      timeoutMs,
    )
    const parsed = OkResultSchema.safeParse(raw)
    return parsed.success && parsed.data.ok
  }

  async deletePersistedSession(
    sessionId: string,
    accountKey?: string,
    timeoutMs = DEFAULT_CONTROL_RPC_TIMEOUT_MS,
  ): Promise<boolean> {
    this.ensureReady()
    const raw = await this.callRpc(
      APP_SERVER_METHODS.sessionDelete,
      accountKey ? { sessionId, accountKey } : { sessionId },
      timeoutMs,
    )
    const parsed = SessionDeleteResultSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AgentSdkError('protocol_mismatch', `Invalid session/delete response: ${parsed.error.message}`)
    }
    return parsed.data.deleted
  }

  async respondPermission(params: PermissionRespondParams): Promise<boolean> {
    this.ensureReady()
    const raw = await this.callRpc(APP_SERVER_METHODS.permissionRespond, params, DEFAULT_CONTROL_RPC_TIMEOUT_MS)
    const parsed = OkResultSchema.safeParse(raw)
    return parsed.success && parsed.data.ok
  }

  private async waitForStdoutDrain(timeoutMs: number): Promise<void> {
    if (this.stdoutDrained) return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.stdoutDrainPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposed = true
    const pending = this.doDispose().catch((err) => {
      if (this.disposePromise === pending) this.disposePromise = null
      throw err
    })
    this.disposePromise = pending
    return pending
  }

  private async doDispose(): Promise<void> {
    const proc = this.proc
    if (!proc) {
      this.rejectAllPending(new AgentSdkError('session_closed', 'Runtime disposed'))
      return
    }

    try {
      proc.stdin?.end()
      const exitedGracefully = await waitForExit(proc, GRACEFUL_STDIN_EOF_EXIT_MS)
      if (exitedGracefully) {
        await this.waitForStdoutDrain(250)
      }
      this.rejectAllPending(new AgentSdkError('session_closed', 'Runtime disposed'))
      if (exitedGracefully && !isTreeAlive(proc)) {
        if (!DETACH_FOR_PROCESS_GROUP && proc.pid !== undefined && proc.exitCode !== 0) {
          this.opts.onDiagnostic?.('warn', 'Windows Runtime exited before its process tree could be checked')
        }
        return
      }
      if (!exitedGracefully) {
        this.opts.onDiagnostic?.('warn', `Runtime did not exit within ${GRACEFUL_STDIN_EOF_EXIT_MS}ms after stdin EOF; terminating process tree`)
      }
      await terminateProcessTree(proc)
    } finally {
      for (const stream of proc.stdio) stream?.destroy()
    }
  }

  private ensureReady(): void {
    if (this.disposed) {
      throw new AgentSdkError('session_closed', 'Session already disposed')
    }
    if (!this.proc || !this.initialized || hasExited(this.proc)) {
      throw new AgentSdkError('runtime_crashed', 'Runtime process is not running')
    }
  }

  private callRpc(method: string, params: unknown, timeoutMs: number | undefined): Promise<unknown> {
    const proc = this.proc
    if (!proc || !proc.stdin || hasExited(proc)) {
      return Promise.reject(new AgentSdkError('runtime_crashed', `Cannot call ${method}: runtime not running`))
    }

    const id = this.nextId++
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'

    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingRpc = { method, resolve, reject }
      if (timeoutMs !== undefined && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new AgentSdkError('model_timeout', `RPC ${method} timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        entry.timer.unref?.()
      }
      this.pending.set(id, entry)

      proc.stdin!.write(payload, 'utf8', (err) => {
        if (err) {
          const pending = this.pending.get(id)
          if (pending) {
            this.pending.delete(id)
            if (pending.timer) clearTimeout(pending.timer)
            reject(new AgentSdkError('runtime_crashed', `Failed to write RPC ${method}: ${err.message}`, err))
          }
        }
      })
    })
  }

  private handleLine(line: string): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(trimmed)
    } catch {
      this.failProtocol('Runtime stdout contains an invalid JSON frame')
      return
    }
    if (typeof parsedJson !== 'object' || parsedJson === null || Array.isArray(parsedJson)) {
      this.failProtocol('Runtime protocol frame must be a JSON object')
      return
    }
    if ('jsonrpc' in parsedJson && parsedJson.jsonrpc !== '2.0') {
      this.failProtocol('Runtime frame declares an unsupported JSON-RPC version')
      return
    }

    if (typeof parsedJson === 'object' && parsedJson !== null && 'id' in parsedJson && (parsedJson as { id?: unknown }).id !== undefined) {
      const resp = JsonRpcResponseSchema.safeParse(parsedJson)
      if (!resp.success) {
        this.failProtocol(`Malformed JSON-RPC response: ${resp.error.message}`)
        return
      }
      const numId = resp.data.id
      if (typeof numId !== 'number' || !Number.isSafeInteger(numId) || numId < 1 || numId >= this.nextId) {
        this.failProtocol('Runtime response id does not match an issued numeric request id')
        return
      }
      const pending = this.pending.get(numId)
      if (!pending) return
      this.pending.delete(numId)
      if (pending.timer) clearTimeout(pending.timer)
      if (resp.data.error) {
        pending.reject(
          new AgentSdkError(
            mapRuntimeErrorCode(String(resp.data.error.code), resp.data.error.message),
            scrubApiKey(resp.data.error.message, this.opts.apiKeyForRedaction),
          ),
        )
      } else {
        pending.resolve(resp.data.result)
      }
      return
    }

    const rawNotif = parsedJson as { method?: unknown; params?: { threadId?: unknown; event?: { type?: unknown } } }
    if (rawNotif.method === 'event' && rawNotif.params !== undefined) {
      const evType = rawNotif.params?.event?.type
      if (typeof evType === 'string' && IGNORED_INTERNAL_EVENT_TYPES.has(evType)) {
        return
      }
      const notif = ServerNotificationSchema.safeParse(rawNotif.params)
      if (!notif.success) {
        this.failProtocol(`Malformed server event: ${notif.error.message}`)
        return
      }
      this.opts.onEvent(notif.data.threadId, notif.data.event)
      return
    }
    this.failProtocol('Runtime sent an unknown or incomplete protocol notification')
  }

  private failProtocol(message: string): void {
    if (this.disposed) return
    const clean = scrubApiKey(message, this.opts.apiKeyForRedaction)
    this.rejectAllPending(new AgentSdkError('protocol_mismatch', clean))
    this.opts.onProtocolError?.(clean)
    void this.dispose().catch(err => this.opts.onDiagnostic?.('error', `Protocol cleanup failed: ${errorMessage(err)}`))
  }

  private failTransport(message: string): void {
    if (this.disposed || this.transportFailing) return
    this.transportFailing = true
    const clean = scrubApiKey(message, this.opts.apiKeyForRedaction)
    void (async () => {
      if (!this.stdoutDrained) {
        await this.waitForStdoutDrain(250)
      }
      this.rejectAllPending(new AgentSdkError('runtime_crashed', clean))
      if (!this.exitNotified && !this.disposed) {
        this.exitNotified = true
        this.opts.onExit({ code: this.proc?.exitCode ?? null, signal: this.proc?.signalCode ?? null, stderrTail: this.stderrTail })
      }
      await this.dispose().catch(err => this.opts.onDiagnostic?.('error', `Transport cleanup failed: ${errorMessage(err)}`))
    })()
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(err)
    }
  }
}
