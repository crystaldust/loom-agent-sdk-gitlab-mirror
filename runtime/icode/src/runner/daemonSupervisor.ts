import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { AppServerV1 } from '@loom/host-protocol'
import { GRACEFUL_STDIN_EOF_EXIT_MS, hasExited, terminateProcessTree, waitForExit } from '@loom/icode-sdk/dist/processTree'
import { stripDaemonIdentity } from '../utils/subprocessEnv.js'

export interface RunnerDaemonEventListener {
  (threadId: string, event: AppServerV1.ServerEvent): void
}

export interface RunnerDaemonAdapter {
  ensureStarted(): Promise<void>
  /** Absent on older adapters; callers must treat policy support as unavailable. */
  getCapabilities?(): Promise<readonly string[]>
  request<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>
  onEvent(listener: RunnerDaemonEventListener): () => void
  onExit(listener: (error: Error) => void): () => void
  close(): Promise<void>
}

interface PendingRpc {
  resolve: (val: unknown) => void
  reject: (err: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

export class SubprocessDaemonSupervisor implements RunnerDaemonAdapter {
  private proc: ChildProcessWithoutNullStreams | null = null
  private startPromise: Promise<void> | null = null
  private nextRpcId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private readonly eventListeners = new Set<RunnerDaemonEventListener>()
  private readonly exitListeners = new Set<(error: Error) => void>()
  private currentAuthEnv: Record<string, string> = {}
  private closePromise: Promise<void> | undefined
  private cleanupPromise: Promise<void> | undefined
  private closed = false
  private capabilities: readonly string[] = []

  constructor(
    private readonly opts: {
      binaryPath?: string
      initialEnv?: Record<string, string>
    } = {},
  ) {
    if (opts.initialEnv) {
      this.currentAuthEnv = { ...opts.initialEnv }
    }
  }

  onEvent(listener: RunnerDaemonEventListener): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  onExit(listener: (error: Error) => void): () => void {
    this.exitListeners.add(listener)
    return () => {
      this.exitListeners.delete(listener)
    }
  }

  async ensureStarted(): Promise<void> {
    if (this.closed) throw new Error('app-server daemon supervisor is closed')
    if (this.cleanupPromise) await this.cleanupPromise
    if (this.closed) throw new Error('app-server daemon supervisor is closed')
    if (this.startPromise) return this.startPromise
    if (this.proc && !hasExited(this.proc) && !this.proc.killed) return
    this.startPromise = this.spawnAndInitialize().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private async spawnAndInitialize(): Promise<void> {
    this.capabilities = []
    const childEnv: NodeJS.ProcessEnv = {
      ...stripDaemonIdentity({ ...process.env }),
      ...this.currentAuthEnv,
      LOOM_APP_SERVER: '1',
      LOOM_INTERNAL_AUTH_BINDING: '',
      LOOM_INTERNAL_AUTH_SCOPE: '',
      LOOM_ASSUME_SANDBOX: '1',
    }
    delete childEnv.LOOM_INTERNAL_HOST_LIVENESS_FD

    const bin = this.opts.binaryPath ?? process.execPath
    const child = spawn(bin, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
      detached: process.platform !== 'win32',
    })
    this.proc = child

    const rl = createInterface({ input: child.stdout })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>
      } catch {
        return
      }
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (entry.timer) clearTimeout(entry.timer)
        if (msg.error && typeof msg.error === 'object') {
          const errObj = msg.error as { code?: string; message?: string }
          entry.reject(new Error(`${errObj.code ?? 'rpc_error'}: ${errObj.message ?? 'unknown'}`))
        } else {
          entry.resolve(msg.result)
        }
        return
      }
      if (msg.method === 'event' && msg.params && typeof msg.params === 'object') {
        const params = msg.params as { threadId?: string; event?: AppServerV1.ServerEvent }
        if (typeof params.threadId === 'string' && params.event) {
          for (const listener of this.eventListeners) {
            try {
              listener(params.threadId, params.event)
            } catch {
              // Ignore listener errors
            }
          }
        }
      }
    })

    let failureObserved = false
    const onProcessFailure = (err: Error) => {
      if (this.proc !== child || failureObserved) return
      failureObserved = true
      for (const [id, entry] of this.pending.entries()) {
        this.pending.delete(id)
        if (entry.timer) clearTimeout(entry.timer)
        entry.reject(err)
      }
      // An exited group leader can leave Bash/MCP descendants behind. Keep its handle
      // until the shared cleanup finishes, including when close() races this callback.
      void this.cleanupChild(child).then(() => {
        for (const listener of this.exitListeners) {
          try {
            listener(err)
          } catch {
            // One subscriber must not prevent the others from observing the exit.
          }
        }
      }, (error: unknown) => {
        // Retain the rejected cleanup and child handle: neither restart nor close may
        // claim completion while the old process tree is still unconfirmed.
        process.stderr.write(`[runner] Daemon tree cleanup failed: ${error instanceof Error ? error.message : String(error)}\n`)
      })
    }
    child.once('exit', (code, signal) => onProcessFailure(new Error(
      `app-server daemon exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
    )))
    child.once('error', onProcessFailure)

    // Perform initialize handshake without session-changes-v1 capability
    const initialized = await this.rawRequest(
      AppServerV1.APP_SERVER_METHODS.initialize,
      {
        protocolVersion: AppServerV1.APP_SERVER_PROTOCOL_VERSION,
        clientInfo: {
          name: 'loom-runner',
          version: '1.0.0',
          host: 'loomx-runner',
        },
        capabilities: ['thread-api', 'ui-intent-push'],
      },
      30_000,
    )
    const parsed = AppServerV1.InitializeResultSchema.safeParse(initialized)
    this.capabilities = parsed.success ? [...parsed.data.capabilities] : []
  }

  async getCapabilities(): Promise<readonly string[]> {
    await this.ensureStarted()
    return this.capabilities
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    if (method === AppServerV1.APP_SERVER_METHODS.authUpdate) {
      if (params.clear) {
        this.currentAuthEnv = {}
      } else if (params.env && typeof params.env === 'object') {
        Object.assign(this.currentAuthEnv, params.env as Record<string, string>)
      }
    }
    await this.ensureStarted()
    return this.rawRequest<T>(method, params, timeoutMs)
  }

  private rawRequest<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T> {
    const child = this.proc
    if (this.closed || !child || hasExited(child) || child.killed) {
      return Promise.reject(new Error('app-server daemon is not running'))
    }
    const id = this.nextRpcId++
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      if (typeof timeoutMs === 'number' && timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`RPC ${method} timed out after ${timeoutMs}ms`))
        }, timeoutMs)
      }
      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      })
      const payload = JSON.stringify({ id, method, params }) + '\n'
      child.stdin.write(payload, (err) => {
        if (err) {
          this.pending.delete(id)
          if (timer) clearTimeout(timer)
          reject(err)
        }
      })
    })
  }

  async close(): Promise<void> {
    this.closed = true
    if (this.closePromise) return this.closePromise
    const closing = this.closeAndWait()
    this.closePromise = closing
    return closing
  }

  private async closeAndWait(): Promise<void> {
    if (this.proc) await this.cleanupChild(this.proc)
    await this.startPromise?.catch(() => {})
    if (this.cleanupPromise) await this.cleanupPromise
    this.currentAuthEnv = {}
  }

  private cleanupChild(child: ChildProcessWithoutNullStreams): Promise<void> {
    if (this.cleanupPromise) return this.cleanupPromise
    child.stdin.end()
    // EOF asks app-server to drain its own cleanup registry. Starting a Windows
    // tree helper immediately races that graceful exit before ownership capture.
    const cleanup = waitForExit(child, GRACEFUL_STDIN_EOF_EXIT_MS).then(async exited => {
      if (!exited) process.stderr.write('[runner] stdin EOF grace expired, escalating to process tree termination\n')
      await terminateProcessTree(child, {
        graceMs: 2_000,
        logger: { warn: (message) => process.stderr.write(`[runner] ${message}\n`) },
      })
    }).then(() => {
      if (this.proc === child) this.proc = null
      if (this.cleanupPromise === cleanup) this.cleanupPromise = undefined
    })
    this.cleanupPromise = cleanup
    return cleanup
  }
}
