import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { AppServerV1, RunnerV1 } from '@loom/host-protocol'
import { TaskJournal, type PersistedTaskState } from './taskJournal.js'
import { DirectoryRunnerRuntime } from './directoryRunner.js'
import { DirectoryRunnerError, runnerErrorMessage } from './directoryErrors.js'
import { z, ZodError } from 'zod'
import { lock } from '../utils/lockfile.js'
import { resolveRunnerEndpoint, ensurePrivateRunnerDirectory, listenRunnerEndpoint, connectRunnerEndpoint,
  type RunnerEndpoint, type RunnerEndpointListener } from './runnerEndpoint.js'
import { requireWindowsRunnerVacant, windowsRunnerIdentityPath, writeWindowsRunnerOwner } from './windowsRunnerIdentity.js'
import { inspectWindowsProcess } from './windowsProcess.js'
import { WorkspaceGitManager } from './workspaceGit.js'
import { daemonSupportsIntegrationDelegationPolicy, INTEGRATION_DELEGATION_POLICY_CAPABILITY, startDelegationThread, requireIntegrationDelegationPolicy } from './delegationPolicy.js'
import {
  SubprocessDaemonSupervisor,
  type RunnerDaemonAdapter,
} from './daemonSupervisor.js'

const M = RunnerV1.RUNNER_METHODS
const DEFAULT_IDLE_EXIT_MS = 30 * 60 * 1000 // 30 minutes
const ClientRequestSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
})

interface ClientConn {
  id: number
  socket: Duplex
  subscribedTasks: Set<string>
  write(obj: Record<string, unknown>): void
}

export class RunnerServer {
  readonly accountDir: string
  get socketPath(): string { return this.endpoint?.path ?? join(this.accountDir, 'runner.sock') }
  readonly pidPath: string
  private taskJournal: TaskJournal | undefined
  get journal(): TaskJournal {
    if (!this.taskJournal) throw new Error('Runner journal is not initialized before startup')
    return this.taskJournal
  }
  private legacyGit: WorkspaceGitManager | undefined
  get git(): WorkspaceGitManager { return this.legacyGit ??= new WorkspaceGitManager(this.accountDir) }
  readonly daemon: RunnerDaemonAdapter
  private directory: DirectoryRunnerRuntime | undefined
  private readonly accountKey: string
  private ownsSocket = false
  private releaseLease: (() => Promise<void>) | undefined
  private startPromise: Promise<void> | undefined
  private closePromise: Promise<void> | undefined
  private closing = false
  private readonly pendingDispatches = new Set<Promise<void>>()

  private server: RunnerEndpointListener | null = null
  private endpoint: RunnerEndpoint | undefined
  private nextConnId = 1
  private readonly clients = new Map<number, ClientConn>()
  private readonly tasks = new Map<string, PersistedTaskState>()
  private readonly threadToTask = new Map<string, string>()
  private readonly activeThreads = new Set<string>()
  private readonly inflightRequests = new Map<string, Promise<unknown>>()
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private unsubscribeDaemonEvents: (() => void) | null = null
  private unsubscribeDaemonExit: (() => void) | null = null
  private readonly runnerVersion: string
  private readonly idleExitMs: number
  private readonly onIdleExit?: () => void

  constructor(private readonly options: {
    rootDir: string
    accountKey: string
    runnerVersion?: string
    daemon?: RunnerDaemonAdapter
    runnerNamespace?: RunnerV1.RunnerNamespace
    createDaemon?: (env: Record<string, string>) => RunnerDaemonAdapter
    maxActiveTasks?: number
    idleExitMs?: number
    maxTaskLogBytes?: number
    retentionMs?: number
    onIdleExit?: () => void
  }) {
    const opts = this.options
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(opts.accountKey)) {
      throw new Error(`Invalid accountKey: ${opts.accountKey}`)
    }
    this.accountDir = join(opts.rootDir, opts.accountKey)
    this.accountKey = opts.accountKey
    if (process.platform !== 'win32') {
      mkdirSync(this.accountDir, { recursive: true, mode: 0o700 })
      try {
        chmodSync(this.accountDir, 0o700)
      } catch {
        // Ignore chmod on unsupported FS
      }
      this.taskJournal = new TaskJournal(this.accountDir, {
        maxTaskLogBytes: opts.maxTaskLogBytes, retentionMs: opts.retentionMs,
      })
    }
    this.pidPath = join(this.accountDir, 'runner.pid')
    this.runnerVersion = opts.runnerVersion ?? '1.0.0'
    this.idleExitMs = opts.idleExitMs ?? DEFAULT_IDLE_EXIT_MS
    this.onIdleExit = opts.onIdleExit

    this.daemon = opts.daemon ?? new SubprocessDaemonSupervisor()
  }

  private initializeTasks(): void {
    const opts = this.options
    this.journal.pruneExpiredTasks()
    if (opts.runnerNamespace === 'directory-v1') {
      this.directory = new DirectoryRunnerRuntime({
        accountDir: this.accountDir, accountKey: opts.accountKey,
        runnerVersion: this.runnerVersion, journal: this.journal,
        createDaemon: opts.createDaemon, maxActiveTasks: opts.maxActiveTasks,
        broadcast: (taskId, event) => this.broadcastTaskEvent(taskId, event),
        activity: () => this.refreshIdleTimer(),
        daemonCapabilities: () => this.daemon.getCapabilities?.() ?? Promise.resolve([]),
      })
      return
    }
    for (const st of this.journal.listStates(true)) {
      if (st.integrationDelegationPolicy !== undefined) {
        st.integrationDelegationPolicy = undefined
        this.journal.saveState(st)
      }
      if (
        st.state === 'running' ||
        st.state === 'awaiting_approval' ||
        st.state === 'preparing'
      ) {
        st.state = 'failed'
        st.errorMessage = 'Runner restarted while task was in progress'
        st.pendingPermissions = []
        this.journal.saveState(st)
      }
      this.tasks.set(st.taskId, st)
      this.threadToTask.set(st.threadId, st.taskId)
    }
  }

  async start(): Promise<void> {
    if (this.closing) throw new Error('Runner is closing')
    return this.startPromise ??= this.startWithLease()
  }

  private async startWithLease(): Promise<void> {
    await ensurePrivateRunnerDirectory(this.accountDir)
    this.endpoint = await resolveRunnerEndpoint(this.accountDir)
    this.releaseLease = await lock(this.accountDir, {
      retries: 0,
      stale: 30_000,
      update: 10_000,
      onCompromised: (error) => {
        // The path may now belong to another writer. Close our handles without unlinking it.
        this.ownsSocket = false
        process.stderr.write(`[runner] Account lease lost: ${runnerErrorMessage(error)}\n`)
        void this.close().catch((closeError) => {
          process.stderr.write(`[runner] Lease-loss cleanup failed: ${runnerErrorMessage(closeError)}\n`)
        })
      },
    })
    try {
      await ensurePrivateRunnerDirectory(this.accountDir, { recursive: true })
      await this.startOwned()
    } catch (error) {
      await this.releaseLease?.()
      this.releaseLease = undefined
      throw error
    }
  }

  private async startOwned(): Promise<void> {
    if (this.closing) throw new Error('Runner is closing')
    const endpoint = this.endpoint
    if (!endpoint) throw new Error('Runner endpoint has not been initialized')
    if (endpoint.kind === 'unix' && existsSync(this.socketPath)) {
      const alive = await this.probeExistingSocket()
      if (alive) {
        throw new Error(`Runner is already listening on ${this.socketPath}`)
      }
    }
    if (endpoint.kind === 'windows') {
      await requireWindowsRunnerVacant({ accountDir: this.accountDir, userSid: endpoint.userSid,
        inspect: inspectWindowsProcess, assertEndpointAbsent: async () => {
          let stream: Duplex
          try { stream = await connectRunnerEndpoint(endpoint) }
          catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'WIN32_2') return
            throw error
          }
          await new Promise<void>(resolve => { stream.once('close', resolve); stream.destroy() })
          throw new Error('Runner endpoint is still listening; refusing account recovery')
        } })
    } else this.assertNoLivePid()
    const windowsIdentity = endpoint.kind === 'windows' ? await inspectWindowsProcess(process.pid) : null
    if (endpoint.kind === 'windows' && !windowsIdentity) throw new Error('Cannot identify the current Windows Runner process')
    if (endpoint.kind === 'unix') rmSync(this.socketPath, { force: true })
    this.taskJournal ??= new TaskJournal(this.accountDir, {
      maxTaskLogBytes: this.options.maxTaskLogBytes, retentionMs: this.options.retentionMs,
    })
    this.initializeTasks()

    if (!this.directory) {
      this.unsubscribeDaemonEvents = this.daemon.onEvent((threadId, event) => {
        this.handleDaemonEvent(threadId, event)
      })
      this.unsubscribeDaemonExit = this.daemon.onExit((error) => {
        this.activeThreads.clear()
        for (const task of this.tasks.values()) {
          if (task.state !== 'running' && task.state !== 'awaiting_approval' && task.state !== 'preparing') continue
          task.state = 'failed'
          task.errorMessage = error.message
          task.pendingPermissions = []
          task.updatedAt = Date.now()
          this.journal.saveState(task)
        }
        this.refreshIdleTimer()
      })
    }

    this.server = await listenRunnerEndpoint(endpoint, socket => this.handleConnection(socket), error => {
      process.stderr.write(`[runner] Endpoint failed: ${runnerErrorMessage(error)}\n`)
      void this.close().catch(closeError => process.stderr.write(`[runner] Endpoint cleanup failed: ${runnerErrorMessage(closeError)}\n`))
    })
    this.ownsSocket = true

    if (windowsIdentity) writeWindowsRunnerOwner(this.accountDir, windowsIdentity)
    else writeFileSync(this.pidPath, `${process.pid}\n`, { mode: 0o600 })
    this.refreshIdleTimer()
  }

  private assertNoLivePid(): void {
    if (!existsSync(this.pidPath)) return
    const value = readFileSync(this.pidPath, 'utf8').trim()
    const pid = Number(value)
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(pid)) {
      throw new Error(`Cannot verify existing Runner PID at ${this.pidPath}`)
    }
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return
      throw new Error(`Cannot verify whether Runner PID ${pid} is still active`)
    }
    throw new Error(`Runner PID ${pid} is still alive; refusing to replace its socket`)
  }

  private probeExistingSocket(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const sock = connect(this.socketPath)
      const timer = setTimeout(() => {
        sock.destroy()
        resolve(false)
      }, 1_000)
      sock.once('connect', () => {
        clearTimeout(timer)
        sock.end()
        resolve(true)
      })
      sock.once('error', () => {
        clearTimeout(timer)
        resolve(false)
      })
    })
  }

  private handleConnection(socket: Duplex): void {
    const connId = this.nextConnId++
    const conn: ClientConn = {
      id: connId,
      socket,
      subscribedTasks: new Set<string>(),
      write: (obj) => {
        if (!socket.destroyed && socket.writable) {
          socket.write(JSON.stringify(obj) + '\n')
        }
      },
    }
    this.clients.set(connId, conn)
    this.refreshIdleTimer()

    const rl = createInterface({ input: socket })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let req: unknown
      try {
        req = JSON.parse(trimmed)
      } catch {
        return
      }
      const dispatch = this.dispatchClientRequest(conn, req)
      this.pendingDispatches.add(dispatch)
      void dispatch.then(() => this.pendingDispatches.delete(dispatch), (error) => {
        this.pendingDispatches.delete(dispatch)
        process.stderr.write(`[runner] Request dispatch failed: ${runnerErrorMessage(error)}\n`)
      })
    })

    const cleanup = () => {
      this.directory?.detach(connId)
      this.clients.delete(connId)
      this.refreshIdleTimer()
    }
    socket.once('close', cleanup)
    socket.once('error', () => socket.destroy())
  }

  private async dispatchClientRequest(
    conn: ClientConn,
    raw: unknown,
  ): Promise<void> {
    const parsedRequest = ClientRequestSchema.safeParse(raw)
    if (!parsedRequest.success) {
      conn.write({ id: null, error: { code: 'invalid_request', message: 'Expected a Runner request object with a method and object params' } })
      return
    }
    const req = parsedRequest.data
    const id = req.id
    const reply = (result: unknown) => {
      if (id !== undefined) conn.write({ id, result })
    }
    const fail = (code: string, message: string) => {
      if (id !== undefined) conn.write({ id, error: { code, message } })
    }

    try {
      if (this.closing) {
        fail('runner_closed', 'Runner is closing')
        return
      }
      if (this.directory) {
        reply(await this.directory.dispatch(conn, req.method, req.params ?? {}))
        this.refreshIdleTimer()
        return
      }
      switch (req.method) {
        case M.hello: {
          const parsed = RunnerV1.RunnerHelloParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid runner.hello')
            return
          }
          const uid = typeof process.getuid === 'function' ? process.getuid() : undefined
          if (parsed.data.accountKey !== this.accountKey) {
            fail('identity_mismatch', 'Runner account does not match the requested account')
            return
          }
          const delegationPolicySupported = await daemonSupportsIntegrationDelegationPolicy(this.daemon).catch(() => false)
          const result: RunnerV1.RunnerHelloResult = {
            protocolVersion: RunnerV1.RUNNER_PROTOCOL_VERSION,
            runnerVersion: this.runnerVersion,
            accountKey: this.accountKey,
            pid: process.pid,
            capabilities: RunnerV1.KNOWN_RUNNER_CAPABILITIES.filter(capability => capability !== 'remote-directory-v1' && capability !== 'auth-interruption-v1'
              && capability !== 'windows-directory-v1'
              && (capability !== INTEGRATION_DELEGATION_POLICY_CAPABILITY || delegationPolicySupported)),
            runnerNamespace: 'legacy',
            uid,
            isRoot: uid === 0,
          }
          reply(result)
          return
        }

        case M.authUpdate: {
          const parsed = RunnerV1.RunnerAuthUpdateParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid auth.update')
            return
          }
          const daemonRes = await this.daemon.request<AppServerV1.AuthUpdateResult>(
            AppServerV1.APP_SERVER_METHODS.authUpdate,
            {
              env: parsed.data.env,
              clear: parsed.data.clear,
            },
            10_000,
          )
          reply(daemonRes)
          return
        }

        case M.workspaceQueryCache: {
          const parsed = RunnerV1.WorkspaceQueryCacheParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid workspace.queryCache')
            return
          }
          const result = await this.git.queryCache(parsed.data)
          reply(result)
          return
        }

        case M.workspacePrepare: {
          const parsed = RunnerV1.WorkspacePrepareParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid workspace.prepare')
            return
          }
          const cached = this.journal.getIdempotentResponse(
            M.workspacePrepare,
            parsed.data.requestId,
            parsed.data.taskId,
          )
          if (cached !== undefined) {
            reply(cached)
            return
          }
          const result = await this.runIdempotent(
            `${M.workspacePrepare}:${parsed.data.taskId}:${parsed.data.requestId}`,
            async () => {
              const res = await this.git.prepareWorkspace(parsed.data)
              this.journal.saveIdempotentResponse(
                M.workspacePrepare,
                parsed.data.requestId,
                res,
                parsed.data.taskId,
              )
              return res
            },
          )
          reply(result)
          return
        }

        case M.taskCreate: {
          const parsed = RunnerV1.LegacyTaskCreateParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.create')
            return
          }
          const p = parsed.data
          const cached = this.journal.getIdempotentResponse(M.taskCreate, p.requestId, p.taskId)
          if (cached !== undefined) {
            reply(cached)
            return
          }
          if (!existsSync(p.worktreePath)) {
            fail('worktree_missing', `Task worktree does not exist: ${p.worktreePath}`)
            return
          }

          const result = await this.runIdempotent(
            `${M.taskCreate}:${p.taskId}:${p.requestId}`,
            async () => {
              const assertNewTask = () => {
                if (this.tasks.has(p.taskId)) throw new DirectoryRunnerError('task_exists', 'Task identifier already exists; attach to the saved task instead of creating it again')
              }
              assertNewTask()
              await requireIntegrationDelegationPolicy(p.integrationSubsessionDelegation, () => daemonSupportsIntegrationDelegationPolicy(this.daemon))
              if (p.env && Object.keys(p.env).length > 0) {
                await this.daemon.request(
                  AppServerV1.APP_SERVER_METHODS.authUpdate,
                  { env: p.env },
                  10_000,
                )
              }
              assertNewTask()
              const threadStartRes = await startDelegationThread(this.daemon,
                {
                  cwd: p.worktreePath,
                  threadId: p.taskId,
                  sessionId: p.sessionId ?? p.taskId,
                  model: p.model,
                  permissionMode: p.permissionMode,
                  initialMessages: p.initialMessages,
                  recoveryFile: resolve(this.journal.taskDir(p.taskId), 'context.json'),
                  maxTurns: p.maxTurns,
                  ...(p.integrationSubsessionDelegation === undefined ? {} : { integrationSubsessionDelegation: p.integrationSubsessionDelegation }),
                },
              )
              // Another request may have published this identity during the daemon await.
              // Never overwrite its journal or stop a thread now owned by that saved task.
              assertNewTask()
              const now = Date.now()
              const state: PersistedTaskState = {
                taskId: p.taskId,
                threadId: threadStartRes.threadId,
                integrationDelegationPolicy: threadStartRes.integrationDelegationPolicy,
                ...(p.integrationSubsessionDelegation === undefined ? {} : { integrationSubsessionDelegation: p.integrationSubsessionDelegation }),
                sessionId: p.sessionId ?? p.taskId,
                state: 'idle',
                permissionMode: p.permissionMode,
                offlineApprovalPolicy: p.offlineApprovalPolicy,
                worktreePath: p.worktreePath,
                repoKey: p.repoKey,
                baseCommit: p.baseCommit,
                model: p.model,
                lastSeq: 0,
                pendingPermissions: [],
                createdAt: now,
                updatedAt: now,
              }
              this.tasks.set(state.taskId, state)
              this.threadToTask.set(state.threadId, state.taskId)
              this.activeThreads.add(state.threadId)
              this.journal.saveState(state)
              const res: RunnerV1.TaskCreateResult = { task: state }
              this.journal.saveIdempotentResponse(M.taskCreate, p.requestId, res, p.taskId)
              return res
            },
          )
          this.refreshIdleTimer()
          reply(result)
          return
        }

        case M.taskAttach: {
          const parsed = RunnerV1.TaskAttachParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.attach')
            return
          }
          const task = this.tasks.get(parsed.data.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${parsed.data.taskId}`)
            return
          }
          // Atomic replay + subscribe in a single synchronous turn (zero gap, zero duplicate)
          const replayed = this.journal.readEventsAfter(task.taskId, parsed.data.afterSeq)
          conn.subscribedTasks.add(task.taskId)
          const attachRes: RunnerV1.TaskAttachResult = {
            task,
            replayedCount: replayed.length,
            lastSeq: task.lastSeq,
          }
          reply(attachRes)
          for (const env of replayed) {
            conn.write({
              method: M.eventNotification,
              params: env,
            })
          }
          return
        }

        case M.taskList: {
          const parsed = RunnerV1.TaskListParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.list')
            return
          }
          const includeArchived = Boolean(parsed.data.includeArchived)
          const tasks = Array.from(this.tasks.values())
            .filter((t) => includeArchived || !t.archived)
            .sort((a, b) => b.createdAt - a.createdAt)
          reply({ tasks } satisfies RunnerV1.TaskListResult)
          return
        }

        case M.taskGet: {
          const parsed = RunnerV1.TaskGetParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.get')
            return
          }
          const task = this.tasks.get(parsed.data.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${parsed.data.taskId}`)
            return
          }
          reply({ task } satisfies RunnerV1.TaskGetResult)
          return
        }

        case M.turnSend: {
          const parsed = RunnerV1.RunnerTurnSendParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid turn.send')
            return
          }
          const p = parsed.data
          const task = this.tasks.get(p.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${p.taskId}`)
            return
          }
          const cached = this.journal.getIdempotentResponse(M.turnSend, p.requestId, p.taskId)
          if (cached !== undefined) {
            reply(cached)
            return
          }

          const result = await this.runIdempotent(
            `${M.turnSend}:${p.taskId}:${p.requestId}`,
            async () => {
              await this.ensureTaskThreadActive(task)
              task.state = 'running'
              task.errorMessage = undefined
              task.updatedAt = Date.now()
              this.journal.saveState(task)
              this.refreshIdleTimer()

              try {
                await this.daemon.request(AppServerV1.APP_SERVER_METHODS.turnSend, {
                  threadId: task.threadId,
                  text: p.text,
                  messageId: p.messageId,
                  images: p.images,
                })
                if (task.state === 'running' || task.state === 'awaiting_approval') {
                  task.state = 'completed'
                  task.updatedAt = Date.now()
                  this.journal.saveState(task)
                }
              } catch (err) {
                task.state = 'failed'
                task.errorMessage = err instanceof Error ? err.message : String(err)
                task.updatedAt = Date.now()
                this.journal.saveState(task)
                throw err
              } finally {
                this.refreshIdleTimer()
              }

              const res: RunnerV1.RunnerTurnSendResult = {
                ok: true,
                lastSeq: task.lastSeq,
              }
              this.journal.saveIdempotentResponse(M.turnSend, p.requestId, res, p.taskId)
              return res
            },
          )
          reply(result)
          return
        }

        case M.turnInterrupt: {
          const parsed = RunnerV1.RunnerTurnInterruptParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid turn.interrupt')
            return
          }
          const task = this.tasks.get(parsed.data.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${parsed.data.taskId}`)
            return
          }
          if (this.activeThreads.has(task.threadId)) {
            await this.daemon.request(
              AppServerV1.APP_SERVER_METHODS.turnInterrupt,
              { threadId: task.threadId },
              5_000,
            )
          }
          reply({ ok: true } satisfies RunnerV1.RunnerTurnInterruptResult)
          return
        }

        case M.permissionRespond: {
          const parsed = RunnerV1.RunnerPermissionRespondParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid permission.respond')
            return
          }
          const p = parsed.data
          const task = this.tasks.get(p.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${p.taskId}`)
            return
          }
          if (!task.pendingPermissions.some((item) => item.requestId === p.requestId)) {
            // Idempotent when already resolved
            reply({ ok: true } satisfies RunnerV1.RunnerPermissionRespondResult)
            return
          }
          await this.runIdempotent(`${M.permissionRespond}:${p.taskId}:${p.requestId}`, async () => {
            await this.daemon.request(
              AppServerV1.APP_SERVER_METHODS.permissionRespond,
              {
                threadId: task.threadId,
                requestId: p.requestId,
                decision: p.decision,
                updatedInput: p.updatedInput,
                updatedPermissions: p.updatedPermissions,
              },
              5_000,
            )
            task.pendingPermissions = task.pendingPermissions.filter(item => item.requestId !== p.requestId)
            if (task.pendingPermissions.length === 0 && task.state === 'awaiting_approval') task.state = 'running'
            task.updatedAt = Date.now()
            this.journal.saveState(task)
          })
          reply({ ok: true } satisfies RunnerV1.RunnerPermissionRespondResult)
          return
        }

        case M.permissionSetMode: {
          const parsed = RunnerV1.RunnerPermissionSetModeParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid permission.setMode')
            return
          }
          const p = parsed.data
          const task = this.tasks.get(p.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${p.taskId}`)
            return
          }
          task.permissionMode = p.mode
          if (p.offlineApprovalPolicy) {
            task.offlineApprovalPolicy = p.offlineApprovalPolicy
          } else if (p.mode === 'bypassPermissions') {
            task.offlineApprovalPolicy = 'bypassPermissions'
          }
          if (this.activeThreads.has(task.threadId)) {
            await this.daemon.request(
              AppServerV1.APP_SERVER_METHODS.threadSetPermissionMode,
              { threadId: task.threadId, mode: p.mode },
              5_000,
            )
          }
          // Flush any pending permissions when switching to bypassPermissions
          if (
            task.permissionMode === 'bypassPermissions' ||
            task.offlineApprovalPolicy === 'bypassPermissions'
          ) {
            const pending = task.pendingPermissions.splice(0)
            if (pending.length > 0 && task.state === 'awaiting_approval') {
              task.state = 'running'
            }
            for (const item of pending) {
              void this.daemon
                .request(
                  AppServerV1.APP_SERVER_METHODS.permissionRespond,
                  {
                    threadId: task.threadId,
                    requestId: item.requestId,
                    decision: 'allow',
                  },
                  5_000,
                )
                .catch(() => {})
            }
          }
          task.updatedAt = Date.now()
          this.journal.saveState(task)
          reply({
            ok: true,
            mode: task.permissionMode,
            offlineApprovalPolicy: task.offlineApprovalPolicy,
          } satisfies RunnerV1.RunnerPermissionSetModeResult)
          return
        }

        case M.taskDiffSummary: {
          const parsed = RunnerV1.TaskDiffSummaryParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.diffSummary')
            return
          }
          const task = this.tasks.get(parsed.data.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${parsed.data.taskId}`)
            return
          }
          if (!task.baseCommit) {
            fail('missing_base_commit', `Task ${task.taskId} has no recorded baseCommit`)
            return
          }
          const result = await this.git.getDiffSummary(
            task.worktreePath,
            task.taskId,
            task.baseCommit,
          )
          reply(result)
          return
        }

        case M.taskCollect: {
          const parsed = RunnerV1.TaskCollectParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.collect')
            return
          }
          const p = parsed.data
          const task = this.tasks.get(p.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${p.taskId}`)
            return
          }
          if (!task.baseCommit) {
            fail('missing_base_commit', `Task ${task.taskId} has no recorded baseCommit`)
            return
          }
          const cached = this.journal.getIdempotentResponse(M.taskCollect, p.requestId, p.taskId)
          if (cached !== undefined) {
            reply(cached)
            return
          }
          const result = await this.runIdempotent(
            `${M.taskCollect}:${p.taskId}:${p.requestId}`,
            async () => {
              const res = await this.git.collectWorkspace(
                this.journal.taskDir(task.taskId),
                task.worktreePath,
                task.taskId,
                task.baseCommit!,
              )
              this.journal.saveIdempotentResponse(M.taskCollect, p.requestId, res, p.taskId)
              return res
            },
          )
          reply(result)
          return
        }

        case M.taskStop: {
          const parsed = RunnerV1.TaskStopParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.stop')
            return
          }
          const task = this.tasks.get(parsed.data.taskId)
          if (!task || task.archived) {
            fail('task_not_found', `Task not found: ${parsed.data.taskId}`)
            return
          }
          if (this.activeThreads.has(task.threadId)) {
            this.activeThreads.delete(task.threadId)
            await this.daemon
              .request(
                AppServerV1.APP_SERVER_METHODS.threadStop,
                { threadId: task.threadId },
                10_000,
              )
              .catch(() => {})
          }
          task.pendingPermissions = []
          task.state = 'stopped'
          task.updatedAt = Date.now()
          this.journal.saveState(task)
          this.refreshIdleTimer()
          reply({ ok: true, state: task.state } satisfies RunnerV1.TaskStopResult)
          return
        }

        case M.taskArchive: {
          const parsed = RunnerV1.TaskArchiveParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            fail('invalid_params', parsed.error.issues[0]?.message ?? 'Invalid task.archive')
            return
          }
          const task = this.tasks.get(parsed.data.taskId)
          if (!task) {
            reply({ ok: true } satisfies RunnerV1.TaskArchiveResult)
            return
          }
          if (this.activeThreads.has(task.threadId)) {
            this.activeThreads.delete(task.threadId)
            await this.daemon
              .request(
                AppServerV1.APP_SERVER_METHODS.threadStop,
                { threadId: task.threadId },
                10_000,
              )
              .catch(() => {})
          }
          await this.git.removeWorktree(task.taskId, task.repoKey).catch(() => {})
          this.tasks.delete(task.taskId)
          this.threadToTask.delete(task.threadId)
          this.journal.deleteTask(task.taskId)
          this.refreshIdleTimer()
          reply({ ok: true } satisfies RunnerV1.TaskArchiveResult)
          return
        }

        default:
          fail('method_not_found', `Unsupported Runner method: ${String(req.method)}`)
      }
    } catch (err) {
      fail(err instanceof DirectoryRunnerError ? err.code : err instanceof ZodError ? 'invalid_params' : 'internal_error', runnerErrorMessage(err))
    }
  }

  private async ensureTaskThreadActive(task: PersistedTaskState): Promise<void> {
    if (this.closing) throw new Error('Runner is closing')
    if (this.activeThreads.has(task.threadId)) return
    const recoveryFile = resolve(this.journal.taskDir(task.taskId), 'context.json')
    if (task.lastSeq > 0 && !existsSync(recoveryFile)) {
      throw new Error(`Saved native context is missing for task ${task.taskId}; refusing to start an empty conversation`)
    }
    const started = await startDelegationThread(this.daemon,
      {
        cwd: task.worktreePath,
        threadId: task.threadId,
        sessionId: task.sessionId ?? task.taskId,
        model: task.model,
        permissionMode: task.permissionMode,
        recoveryFile,
        ...(task.integrationSubsessionDelegation === undefined ? {} : { integrationSubsessionDelegation: task.integrationSubsessionDelegation }),
      },
    )
    task.integrationDelegationPolicy = started.integrationDelegationPolicy
    this.journal.saveState(task)
    this.activeThreads.add(task.threadId)
  }

  private handleDaemonEvent(threadId: string, event: AppServerV1.ServerEvent): void {
    const taskId = this.threadToTask.get(threadId)
    if (!taskId) return
    const task = this.tasks.get(taskId)
    if (!task || task.archived) return

    // Filter out session_changes (not supported by remote runner sessions)
    if (event.type === 'session_changes') {
      return
    }

    if (event.type === 'permission_request') {
      const shouldAutoBypass =
        task.offlineApprovalPolicy === 'bypassPermissions' ||
        task.permissionMode === 'bypassPermissions'
      if (shouldAutoBypass) {
        const envelope = this.journal.appendEvent(task, event)
        this.broadcastTaskEvent(task.taskId, envelope)
        void this.daemon
          .request(
            AppServerV1.APP_SERVER_METHODS.permissionRespond,
            {
              threadId,
              requestId: event.requestId,
              decision: 'allow',
            },
            5_000,
          )
          .catch(() => {})
        return
      }

      if (!task.pendingPermissions.some((p) => p.requestId === event.requestId)) {
        task.pendingPermissions.push({
          requestId: event.requestId,
          toolName: event.toolName,
          toolUseId: event.toolUseId,
          input: event.input,
          createdAt: Date.now(),
        })
      }
      task.state = 'awaiting_approval'
      const envelope = this.journal.appendEvent(task, event)
      this.broadcastTaskEvent(task.taskId, envelope)
      return
    }

    if (event.type === 'permission_cancel') {
      task.pendingPermissions = task.pendingPermissions.filter(
        (p) => p.requestId !== event.requestId,
      )
      if (task.pendingPermissions.length === 0 && task.state === 'awaiting_approval') {
        task.state = 'running'
      }
    } else if (event.type === 'error') {
      task.errorMessage = event.message
    } else if (event.type === 'result') {
      task.pendingPermissions = []
      task.state = event.isError ? 'failed' : 'completed'
    }

    const envelope = this.journal.appendEvent(task, event)
    this.broadcastTaskEvent(task.taskId, envelope)
  }

  private broadcastTaskEvent(taskId: string, envelope: RunnerV1.RunnerEventEnvelope): void {
    for (const conn of this.clients.values()) {
      if (conn.subscribedTasks.has(taskId)) {
        conn.write({
          method: M.eventNotification,
          params: envelope,
        })
      }
    }
  }

  private runIdempotent<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflightRequests.get(key)
    if (existing) return existing as Promise<T>
    const p = fn().finally(() => {
      this.inflightRequests.delete(key)
    })
    this.inflightRequests.set(key, p)
    return p
  }

  private hasActiveTasks(): boolean {
    if (this.directory) return this.directory.hasActiveTasks()
    for (const t of this.tasks.values()) {
      if (
        !t.archived &&
        (t.state === 'preparing' || t.state === 'running' || t.state === 'awaiting_approval')
      ) {
        return true
      }
    }
    return false
  }

  private refreshIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (this.closing) return
    if (this.idleExitMs <= 0) return
    if (this.clients.size > 0 || this.hasActiveTasks()) return
    this.idleTimer = setTimeout(() => {
      void this.close().then(() => {
        this.onIdleExit?.()
      })
    }, this.idleExitMs)
    this.idleTimer.unref?.()
  }

  async close(): Promise<void> {
    this.closing = true
    return this.closePromise ??= this.closeOwned().catch((error) => {
      this.closePromise = undefined
      throw error
    })
  }

  private async closeOwned(): Promise<void> {
    await this.startPromise?.catch(() => {})
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (this.unsubscribeDaemonEvents) {
      this.unsubscribeDaemonEvents()
      this.unsubscribeDaemonEvents = null
    }
    if (this.unsubscribeDaemonExit) {
      this.unsubscribeDaemonExit()
      this.unsubscribeDaemonExit = null
    }
    // Keep the lease and listening socket until all accepted work has stopped writing.
    if (this.directory) await this.directory.close()
    await this.daemon.close()
    await Promise.allSettled([...this.pendingDispatches])
    // Legacy requests accepted before closing may have finished daemon initialization late.
    await this.daemon.close()
    // Stop acceptance before taking the connection snapshot. A Windows Pipe is
    // not released until its native close callback completes.
    const listenerClosed = this.server?.close()
    this.server = null
    const streamsClosed = [...this.clients.values()].map(({ socket }) => new Promise<void>(resolve => {
      if (socket.closed) { resolve(); return }
      socket.once('close', resolve)
      socket.destroy()
    }))
    await Promise.all([listenerClosed, ...streamsClosed])
    this.clients.clear()
    if (this.ownsSocket) {
      if (this.endpoint?.kind === 'unix') rmSync(this.socketPath, { force: true })
      rmSync(this.pidPath, { force: true })
      if (this.endpoint?.kind === 'windows') rmSync(windowsRunnerIdentityPath(this.accountDir), { force: true })
      this.ownsSocket = false
    }
    const release = this.releaseLease
    this.releaseLease = undefined
    await release?.()
  }
}
