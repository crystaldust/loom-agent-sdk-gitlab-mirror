import { dirname, join } from 'node:path'
import { RunnerV1 } from '@loom/host-protocol'
import { SubprocessDaemonSupervisor, type RunnerDaemonAdapter } from './daemonSupervisor.js'
import { DirectoryRunnerError } from './directoryErrors.js'
import { DirectoryRequests } from './directoryRequests.js'
import { DirectoryTask } from './directoryTask.js'
import { TaskJournal, type PersistedTaskState } from './taskJournal.js'
import { inspectDirectory, validateDirectory } from './workspaceDirectory.js'
import { INTEGRATION_DELEGATION_POLICY_CAPABILITY, requireIntegrationDelegationPolicy } from './delegationPolicy.js'

const M = RunnerV1.RUNNER_METHODS

function parseDirectoryParams<T>(schema: {
  safeParse(input: unknown): { success: true; data: T }
    | { success: false; error: { issues: Array<{ path: Array<string | number>; message: string }> } }
}, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (parsed.success) return parsed.data
  const first = parsed.error.issues[0]
  const field = first?.path.length ? `${first.path.join('.')}: ` : ''
  throw new DirectoryRunnerError('invalid_params', `${field}${first?.message ?? 'Invalid Runner request parameters'}`)
}

export interface DirectoryRunnerPeer {
  id: number
  subscribedTasks: Set<string>
  write(value: Record<string, unknown>): void
}

/** Owns directory-mode task state. Legacy Git tasks stay in the legacy namespace. */
export class DirectoryRunnerRuntime {
  private readonly tasks = new Map<string, DirectoryTask>()
  private readonly authenticatedPeers = new Set<number>()
  private auth: RunnerV1.RunnerAccountAuthEnv | undefined
  private readonly requests: DirectoryRequests
  private readonly archives = new Map<string, Promise<void>>()
  private allocation: Promise<void> = Promise.resolve()
  private closed = false
  private readonly managedRoot: string

  constructor(private readonly options: {
    accountDir: string
    accountKey: string
    runnerVersion: string
    journal: TaskJournal
    maxActiveTasks?: number
    createDaemon?: (env: Record<string, string>) => RunnerDaemonAdapter
    broadcast: (taskId: string, event: RunnerV1.RunnerEventEnvelope) => void
    activity: () => void
    daemonCapabilities?: () => Promise<readonly string[]>
  }) {
    this.managedRoot = dirname(dirname(options.accountDir))
    this.requests = new DirectoryRequests(join(options.accountDir, 'tasks'))
    for (const raw of options.journal.listStates(true)) {
      const parsed = RunnerV1.RunnerTaskSnapshotSchema.safeParse(raw)
      if (!parsed.success || parsed.data.runnerNamespace !== 'directory-v1' || parsed.data.workspace?.kind !== 'remote-directory' || !parsed.data.executionContext) continue
      const state = parsed.data
      // A restored task has not yet been acknowledged by this execution kernel.
      if (state.integrationDelegationPolicy !== undefined) {
        state.integrationDelegationPolicy = undefined
        options.journal.saveState(state)
      }
      if (state.state === 'running' || state.state === 'awaiting_approval' || state.state === 'preparing') {
        state.state = 'failed'
        state.errorMessage = 'Runner restarted; interrupted requests will not be executed again'
        state.pendingPermissions = []
        options.journal.saveState(state)
      }
      this.tasks.set(state.taskId, this.wrap(state))
    }
  }

  private wrap(state: PersistedTaskState): DirectoryTask {
    return new DirectoryTask(state, {
      journal: this.options.journal, managedRoot: this.managedRoot,
      auth: () => this.auth,
      createDaemon: this.options.createDaemon ?? ((env) => new SubprocessDaemonSupervisor({ initialEnv: env })),
      broadcast: (event) => this.options.broadcast(state.taskId, event),
      activity: this.options.activity,
      isClosing: () => this.closed || this.archives.has(state.taskId),
      supportsDelegationPolicy: () => this.supportsDelegationPolicy(),
    })
  }

  private task(taskId: string): DirectoryTask {
    if (this.archives.has(taskId)) throw new DirectoryRunnerError('task_archiving', 'Task is being archived')
    const task = this.tasks.get(taskId)
    if (!task) throw new DirectoryRunnerError('task_not_found', `Task not found or expired: ${taskId}`)
    return task
  }

  private ensureActive(task: DirectoryTask): Promise<void> {
    const operation = this.allocation.then(async () => {
      if (this.closed) throw new DirectoryRunnerError('runner_closed', 'Runner is closing')
      if (task.active) { await task.activate(); return }
      const limit = Math.max(1, this.options.maxActiveTasks ?? 2)
      const active = [...this.tasks.values()].filter((entry) => entry.active)
      if (active.length >= limit) {
        const idle = active.find((entry) => entry.canRelease)
        if (!idle) throw new DirectoryRunnerError('runner_busy', 'Runner has reached its active task limit; retry when a task finishes')
        await idle.release()
      }
      await task.activate()
    })
    this.allocation = operation.catch(() => {})
    return operation
  }

  hasActiveTasks(): boolean { return [...this.tasks.values()].some((task) => task.busy) }
  private async supportsDelegationPolicy(): Promise<boolean> {
    return (await this.options.daemonCapabilities?.() ?? []).includes(INTEGRATION_DELEGATION_POLICY_CAPABILITY)
  }
  detach(peerId: number): void { this.authenticatedPeers.delete(peerId) }

  async dispatch(peer: DirectoryRunnerPeer, method: string | undefined, params: unknown): Promise<unknown> {
    if (method === M.hello) {
      const input = parseDirectoryParams(RunnerV1.RunnerHelloParamsSchema, params)
      if (input.accountKey !== this.options.accountKey || input.protocolVersion !== RunnerV1.RUNNER_PROTOCOL_VERSION) {
        throw new DirectoryRunnerError('identity_mismatch', 'Runner account or protocol does not match the requested environment')
      }
      const identity = process.platform === 'win32'
        ? { platform: 'win32' as const, sid: (await import('./windowsNamedPipe.js')).currentWindowsUserSid(), isRoot: false }
        : { uid: process.getuid?.(), isRoot: process.getuid?.() === 0 }
      const delegationPolicySupported = await this.supportsDelegationPolicy().catch(() => false)
      this.authenticatedPeers.add(peer.id)
      return {
        protocolVersion: RunnerV1.RUNNER_PROTOCOL_VERSION,
        runnerVersion: this.options.runnerVersion,
        runnerNamespace: 'directory-v1', accountKey: this.options.accountKey,
        pid: process.pid, ...identity,
        capabilities: RunnerV1.KNOWN_RUNNER_CAPABILITIES.filter((entry) => entry !== 'git-bundle-v1'
          && (entry !== 'windows-directory-v1' || process.platform === 'win32')
          && (entry !== INTEGRATION_DELEGATION_POLICY_CAPABILITY || delegationPolicySupported)),
      } satisfies RunnerV1.RunnerHelloResult
    }
    if (!this.authenticatedPeers.has(peer.id)) throw new DirectoryRunnerError('handshake_required', 'Complete runner.hello before using this connection')
    if (this.closed) throw new DirectoryRunnerError('runner_closed', 'Runner is closing')
    switch (method) {
      case M.authUpdate: {
        const input = parseDirectoryParams(RunnerV1.RunnerAuthUpdateParamsSchema, params)
        const parsed = input.clear ? undefined : parseDirectoryParams(RunnerV1.RunnerAccountAuthEnvSchema, input.env)
        const next = parsed && {
          LOOM_API_CUSTOM_HEADERS: '', LOOM_API_AUTH_TOKEN: '', LOOM_OAUTH_TOKEN: '',
          ...parsed, LOOM_INTERNAL_AUTH_BINDING: '' as const, LOOM_INTERNAL_AUTH_SCOPE: '' as const,
        }
        this.auth = next
        const updates = await Promise.allSettled([...this.tasks.values()].map((task) => task.updateAuth(next, input.revocation)))
        if (updates.some((result) => result.status === 'rejected')) throw new DirectoryRunnerError('auth_update_failed', 'An unavailable task was stopped because its credentials could not be updated')
        return { ok: true, updatedKeys: Object.keys(next ?? {}) } satisfies RunnerV1.RunnerAuthUpdateResult
      }
      case M.workspaceInspectDirectory: {
        const input = parseDirectoryParams(RunnerV1.WorkspaceInspectDirectoryParamsSchema, params)
        const result = await inspectDirectory(input.remoteCwd, { managedRoot: this.managedRoot })
        result.activeTasks = [...this.tasks.values()]
          .filter((task) => task.state.worktreePath === result.remoteCwd && task.busy)
          .map((task) => ({ taskId: task.state.taskId, state: task.state.state }))
        return result
      }
      case M.taskCreate: {
        const input = parseDirectoryParams(RunnerV1.DirectoryTaskCreateParamsSchema, params)
        await requireIntegrationDelegationPolicy(input.executionContext.integrationSubsessionDelegation, () => this.supportsDelegationPolicy())
        if (this.archives.has(input.taskId)) throw new DirectoryRunnerError('task_archiving', 'Task is being archived')
        return this.requests.execute(input.taskId, M.taskCreate, input.requestId, input, async () => {
          if (this.closed || this.archives.has(input.taskId)) throw new DirectoryRunnerError('execution_unavailable', 'Task is closing or being archived')
          if (this.tasks.has(input.taskId)) throw new DirectoryRunnerError('task_exists', 'Task identifier already exists')
          const directory = await validateDirectory(input.workspace.remoteCwd, { managedRoot: this.managedRoot })
          if (this.closed || this.archives.has(input.taskId)) throw new DirectoryRunnerError('execution_unavailable', 'Task is closing or being archived')
          if (this.tasks.has(input.taskId)) throw new DirectoryRunnerError('task_exists', 'Task identifier already exists')
          const now = Date.now()
          const state: PersistedTaskState = {
            taskId: input.taskId, threadId: input.taskId, sessionId: input.sessionId ?? input.taskId,
            state: 'idle', runnerNamespace: 'directory-v1',
            workspace: { kind: 'remote-directory', remoteCwd: directory.remoteCwd },
            executionContext: input.executionContext, worktreePath: directory.remoteCwd,
            model: input.model ?? input.executionContext.model,
            initialMessages: input.initialMessages,
            maxTurns: input.maxTurns,
            permissionMode: input.permissionMode, offlineApprovalPolicy: input.offlineApprovalPolicy,
            lastSeq: 0, pendingPermissions: [], createdAt: now, updatedAt: now,
          }
          this.options.journal.saveState(state)
          this.tasks.set(state.taskId, this.wrap(state))
          return { task: state } satisfies RunnerV1.TaskCreateResult
        })
      }
      case M.taskConfigure: {
        const input = parseDirectoryParams(RunnerV1.TaskConfigureParamsSchema, params)
        const task = this.task(input.taskId)
        return this.requests.execute(input.taskId, M.taskConfigure, input.requestId, input, () => task.configure(input))
      }
      case M.taskAttach: {
        const input = parseDirectoryParams(RunnerV1.TaskAttachParamsSchema, params)
        const state = this.task(input.taskId).state
        if (input.afterSeq > state.lastSeq) throw new DirectoryRunnerError('cursor_invalid', 'Replay cursor is ahead of this task')
        const throughSeq = state.lastSeq
        const events = this.options.journal.readEventsAfter(state.taskId, 0)
        const replayed = events.filter((event) => event.seq > input.afterSeq && event.seq <= throughSeq)
        // No await between replay barrier, subscription and queueing the response.
        peer.subscribedTasks.add(state.taskId)
        for (const event of replayed) peer.write({ method: M.eventNotification, params: event })
        return {
          task: { ...state, pendingPermissions: [...state.pendingPermissions] },
          replayedCount: replayed.length, lastSeq: throughSeq, throughSeq,
          earliestRetainedSeq: events[0]?.seq ?? throughSeq,
          progressCompacted: state.progressCompacted ?? false, logTruncated: state.logTruncated ?? false,
        } satisfies RunnerV1.TaskAttachResult
      }
      case M.taskList:
        parseDirectoryParams(RunnerV1.TaskListParamsSchema, params)
        return { tasks: [...this.tasks.values()].map((task) => task.state).sort((a, b) => b.createdAt - a.createdAt) } satisfies RunnerV1.TaskListResult
      case M.taskGet:
        return { task: this.task(parseDirectoryParams(RunnerV1.TaskGetParamsSchema, params).taskId).state } satisfies RunnerV1.TaskGetResult
      case M.turnSend: {
        const input = parseDirectoryParams(RunnerV1.RunnerTurnSendParamsSchema, params)
        const task = this.task(input.taskId)
        return this.requests.execute(input.taskId, M.turnSend, input.requestId, input,
          () => task.send(input, () => this.ensureActive(task)))
      }
      case M.turnInterrupt:
        await this.task(parseDirectoryParams(RunnerV1.RunnerTurnInterruptParamsSchema, params).taskId).interrupt()
        return { ok: true }
      case M.permissionRespond: {
        const input = parseDirectoryParams(RunnerV1.RunnerPermissionRespondParamsSchema, params)
        const task = this.task(input.taskId)
        await this.requests.execute(input.taskId, M.permissionRespond, input.requestId, input, async () => {
          await task.respond(input)
          return { ok: true }
        })
        return { ok: true }
      }
      case M.permissionSetMode: {
        const input = parseDirectoryParams(RunnerV1.RunnerPermissionSetModeParamsSchema, params)
        return this.task(input.taskId).setMode(input)
      }
      case M.taskStop: {
        const task = this.task(parseDirectoryParams(RunnerV1.TaskStopParamsSchema, params).taskId)
        await task.stop()
        return { ok: true, state: task.state.state } satisfies RunnerV1.TaskStopResult
      }
      case M.taskArchive: {
        const input = parseDirectoryParams(RunnerV1.TaskArchiveParamsSchema, params)
        const pending = this.archives.get(input.taskId)
        if (pending) { await pending; return { ok: true } }
        const archive = Promise.resolve().then(async () => {
          const initial = this.tasks.get(input.taskId)
          await initial?.stop()
          await this.requests.settleTask(input.taskId)
          const settled = this.tasks.get(input.taskId)
          if (settled && settled !== initial) await settled.stop()
          this.tasks.delete(input.taskId)
          this.options.journal.deleteTask(input.taskId)
        }).finally(() => { this.archives.delete(input.taskId) })
        this.archives.set(input.taskId, archive)
        await archive
        return { ok: true }
      }
      case M.taskDiffSummary: {
        const input = parseDirectoryParams(RunnerV1.TaskDiffSummaryParamsSchema, params)
        const directory = await inspectDirectory(this.task(input.taskId).state.worktreePath, { managedRoot: this.managedRoot })
        if (directory.git.kind === 'repository') return { kind: 'repository', taskId: input.taskId, git: directory.git }
        return { kind: 'unavailable', taskId: input.taskId, reason: directory.git.kind }
      }
      default:
        throw new DirectoryRunnerError('method_not_found', `Unsupported directory Runner method: ${String(method)}`)
    }
  }

  async close(): Promise<void> {
    this.closed = true
    this.auth = undefined
    await Promise.all([...this.tasks.values()].map((task) => task.release()))
    await this.allocation
    await Promise.all([...this.tasks.values()].map((task) => task.release()))
    await this.requests.settleAll()
    await Promise.allSettled(this.archives.values())
  }
}
