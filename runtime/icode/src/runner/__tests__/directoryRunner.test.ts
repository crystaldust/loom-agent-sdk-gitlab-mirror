import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppServerV1, RunnerV1 } from '@loom/host-protocol'
import type { RunnerDaemonAdapter, RunnerDaemonEventListener } from '../daemonSupervisor.js'
import { DirectoryRunnerRuntime, type DirectoryRunnerPeer } from '../directoryRunner.js'
import { DirectoryRequests } from '../directoryRequests.js'
import { TaskJournal } from '../taskJournal.js'
import { resolveIntegrationDelegationPolicy } from '../../services/integrations/delegationPolicy.js'

const M = RunnerV1.RUNNER_METHODS
const D = AppServerV1.APP_SERVER_METHODS

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

class CapturingDaemon implements RunnerDaemonAdapter {
  readonly listeners = new Set<RunnerDaemonEventListener>()
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = []
  readonly started = deferred()
  readonly starting = deferred()
  closed = false
  closeSettled = false
  closeCalls = 0
  startSettled = false
  closeHook?: () => void | Promise<void>
  turnHook?: (params: Record<string, unknown>) => Promise<void>
  startHook?: () => Promise<void>
  authHook?: () => Promise<void>
  permissionHook?: () => void
  capabilities: string[] = []
  policyAck?: AppServerV1.IntegrationDelegationPolicy

  constructor(readonly env: Readonly<Record<string, string>>) {}

  async ensureStarted(): Promise<void> {}
  async getCapabilities(): Promise<readonly string[]> { return this.capabilities }
  onExit(): () => void { return () => {} }
  onEvent(listener: RunnerDaemonEventListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  emit(threadId: string, event: AppServerV1.ServerEvent): void {
    for (const listener of this.listeners) listener(threadId, event)
  }
  async request<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    this.requests.push({ method, params })
    let result: unknown = { ok: true }
    if (method === D.threadStart) {
      this.starting.resolve()
      try {
        await this.startHook?.()
        if (this.closed) throw new Error('daemon closed during thread startup')
      } finally {
        this.startSettled = true
      }
      result = { threadId: String(params.threadId) }
      if (this.capabilities.includes('integration-delegation-policy-v1')) {
        result = { threadId: String(params.threadId), integrationDelegationPolicy: this.policyAck ?? resolveIntegrationDelegationPolicy(undefined, typeof params.integrationSubsessionDelegation === 'boolean' ? params.integrationSubsessionDelegation : undefined) }
      }
    } else if (method === D.turnSend) {
      this.started.resolve()
      await this.turnHook?.(params)
      if (!this.closed) {
        const start = this.requests.find((request) => request.method === D.threadStart)
        if (typeof start?.params.recoveryFile === 'string') {
          writeFileSync(start.params.recoveryFile, JSON.stringify({ savedTask: params.threadId, prompt: params.text }))
        }
      }
    } else if (method === D.permissionRespond) {
      this.permissionHook?.()
    } else if (method === D.authUpdate) {
      await this.authHook?.()
    }
    // The adapter's generic response is the test seam; callers still parse protocol results.
    return result as T
  }
  async close(): Promise<void> {
    this.closeCalls++
    this.closed = true
    await this.closeHook?.()
    this.closeSettled = true
  }
}

describe('directory Runner task isolation and durable state', () => {
  let root: string
  let accountDir: string
  let workA: string
  let workB: string
  let journal: TaskJournal
  let runtimes: DirectoryRunnerRuntime[]

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-directory-runtime-')))
    accountDir = join(root, 'runner', 'directory-v1', 'account-1')
    workA = join(root, '工作目录 a')
    workB = join(root, 'work-b')
    mkdirSync(workA)
    mkdirSync(workB)
    journal = new TaskJournal(accountDir)
    runtimes = []
  })
  afterEach(async () => {
    await Promise.all(runtimes.map((runtime) => runtime.close()))
    rmSync(root, { recursive: true, force: true })
  })

  function fixture(supportsDelegationPolicy = false) {
    const daemons: CapturingDaemon[] = []
    const writes: Array<Record<string, unknown>> = []
    const hooks: Array<(daemon: CapturingDaemon) => void> = []
    const created = [deferred(), deferred()]
    const peer: DirectoryRunnerPeer = { id: 1, subscribedTasks: new Set(), write: (value) => { writes.push(value) } }
    const runtime = new DirectoryRunnerRuntime({
      accountDir, accountKey: 'account-1', runnerVersion: 'test-1', journal,
      daemonCapabilities: async () => supportsDelegationPolicy ? ['integration-delegation-policy-v1'] : [],
      createDaemon: (env) => {
        const daemon = new CapturingDaemon({ ...env })
        if (supportsDelegationPolicy) daemon.capabilities.push('integration-delegation-policy-v1')
        hooks[daemons.length]?.(daemon)
        daemons.push(daemon)
        created[daemons.length - 1]?.resolve()
        return daemon
      },
      broadcast: (taskId, event) => {
        if (peer.subscribedTasks.has(taskId)) peer.write({ method: M.eventNotification, params: event })
      },
      activity: () => {},
    })
    runtimes.push(runtime)
    const call = (method: string, params: unknown) => runtime.dispatch(peer, method, params)
    return { runtime, peer, daemons, writes, hooks, created, call }
  }

  function daemonAt(target: ReturnType<typeof fixture>, index: number): CapturingDaemon {
    const daemon = target.daemons[index]
    if (!daemon) throw new Error(`Expected daemon ${index} to have been created`)
    return daemon
  }

  async function authenticate(target: ReturnType<typeof fixture>) {
    await target.call(M.hello, {
      protocolVersion: RunnerV1.RUNNER_PROTOCOL_VERSION, accountKey: 'account-1', clientName: 'test', clientVersion: 'test-1',
    })
    await target.call(M.authUpdate, { env: { LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer fixture-token', LOOM_API_AUTH_TOKEN: 'fixture-token' } })
  }

  function createInput(taskId: string, remoteCwd = workA, workspaceId = 'workspace-a'): RunnerV1.DirectoryTaskCreateParams {
    return RunnerV1.DirectoryTaskCreateParamsSchema.parse({
      requestId: `create-${taskId}`, taskId, sessionId: `session-${taskId}`,
      workspace: { kind: 'remote-directory', remoteCwd },
      executionContext: { proxyUrl: 'https://loom.example/proxy', userId: 'user-1', adeId: 'ade-1', workspaceId },
    })
  }

  it('does not advertise daemon-unsupported policy and refuses explicit false before task creation', async () => {
    const target = fixture()
    const hello = RunnerV1.RunnerHelloResultSchema.parse(await target.call(M.hello, { protocolVersion: 'v1', accountKey: 'account-1', clientName: 'test', clientVersion: '1' }))
    expect(hello.capabilities).not.toContain('integration-delegation-policy-v1')
    const input = createInput('policy-unsupported')
    input.executionContext.integrationSubsessionDelegation = false
    await expect(target.call(M.taskCreate, input)).rejects.toThrow('upgrade')
    expect(existsSync(journal.taskDir(input.taskId))).toBe(false)
    expect(target.daemons).toHaveLength(0)
  })

  it('persists requested false and only publishes a daemon-confirmed effective value; idle configure removes the override', async () => {
    const target = fixture(true)
    await authenticate(target)
    const input = createInput('policy-off')
    input.executionContext.integrationSubsessionDelegation = false
    const created = RunnerV1.TaskCreateResultSchema.parse(await target.call(M.taskCreate, input))
    expect(created.task.executionContext?.integrationSubsessionDelegation).toBe(false)
    expect(created.task.integrationDelegationPolicy).toBeUndefined()
    await target.call(M.turnSend, { requestId: 'policy-off-turn', taskId: input.taskId, text: 'first' })
    const confirmed = RunnerV1.TaskGetResultSchema.parse(await target.call(M.taskGet, { taskId: input.taskId }))
    expect(confirmed.task.integrationDelegationPolicy).toEqual({ policyVersion: 1, requested: false, effective: false, source: 'session_policy' })
    expect(daemonAt(target, 0).requests.find(request => request.method === D.threadStart)?.params.integrationSubsessionDelegation).toBe(false)
    const recovery = join(journal.taskDir(input.taskId), 'context.json')
    const checkpoint = readFileSync(recovery, 'utf8')
    const { integrationSubsessionDelegation: _removed, ...inherit } = input.executionContext
    const configured = RunnerV1.TaskConfigureResultSchema.parse(await target.call(M.taskConfigure, { requestId: 'policy-inherit', taskId: input.taskId, executionContext: inherit }))
    expect(configured.task.integrationDelegationPolicy).toBeUndefined()
    expect(configured.task.executionContext).not.toHaveProperty('integrationSubsessionDelegation')
    expect(readFileSync(recovery, 'utf8')).toBe(checkpoint)
    await target.call(M.turnSend, { requestId: 'policy-inherited-turn', taskId: input.taskId, text: 'second' })
    const resumed = RunnerV1.TaskGetResultSchema.parse(await target.call(M.taskGet, { taskId: input.taskId }))
    expect(resumed.task.integrationDelegationPolicy).toEqual({ policyVersion: 1, effective: true, source: 'default' })
  })

  it('rechecks the actual daemon and rejects an unconfirmed or contradictory false policy before turn/send', async () => {
    for (const mismatch of ['missing-capability', 'wrong-ack'] as const) {
      const target = fixture(true)
      await authenticate(target)
      target.hooks[0] = daemon => {
        if (mismatch === 'missing-capability') daemon.capabilities = []
        else daemon.policyAck = { policyVersion: 1, requested: false, effective: true, source: 'session_policy' }
      }
      const input = createInput(`policy-${mismatch}`)
      input.executionContext.integrationSubsessionDelegation = false
      await target.call(M.taskCreate, input)
      await expect(target.call(M.turnSend, { requestId: `turn-${mismatch}`, taskId: input.taskId, text: 'must not execute' })).rejects.toThrow(/policy|upgrade/i)
      expect(daemonAt(target, 0).requests.some(request => request.method === D.turnSend)).toBe(false)
      expect(daemonAt(target, 0).closed).toBe(true)
    }
  })

  it('preserves the requested restriction across Runner restart and requires a fresh kernel acknowledgement', async () => {
    const original = fixture(true)
    await authenticate(original)
    const input = createInput('policy-recovered')
    input.executionContext.integrationSubsessionDelegation = false
    await original.call(M.taskCreate, input)
    await original.call(M.turnSend, { requestId: 'before-restart', taskId: input.taskId, text: 'first' })
    await original.runtime.close()
    const recovered = fixture(true)
    await authenticate(recovered)
    const pending = RunnerV1.TaskGetResultSchema.parse(await recovered.call(M.taskGet, { taskId: input.taskId }))
    expect(pending.task.executionContext?.integrationSubsessionDelegation).toBe(false)
    expect(pending.task.integrationDelegationPolicy).toBeUndefined()
    await recovered.call(M.turnSend, { requestId: 'after-restart', taskId: input.taskId, text: 'second' })
    const confirmed = RunnerV1.TaskGetResultSchema.parse(await recovered.call(M.taskGet, { taskId: input.taskId }))
    expect(confirmed.task.integrationDelegationPolicy?.effective).toBe(false)
  })

  it('requires a matching hello and rejects task identity through account auth updates', async () => {
    const target = fixture()
    await expect(target.call(M.taskList, {})).rejects.toThrow('runner.hello')
    await expect(target.call(M.hello, {
      protocolVersion: RunnerV1.RUNNER_PROTOCOL_VERSION, accountKey: 'other-account', clientName: 'test', clientVersion: '1',
    })).rejects.toThrow('account or protocol')
    await expect(target.call(M.taskList, {})).rejects.toThrow('runner.hello')
    await authenticate(target)
    await expect(target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'token', LOOM_WORKSPACE_ID: 'wrong-workspace' } })).rejects.toThrow()
    const hello = RunnerV1.RunnerHelloResultSchema.parse(await target.call(M.hello, {
      protocolVersion: RunnerV1.RUNNER_PROTOCOL_VERSION, accountKey: 'account-1', clientName: 'test', clientVersion: '1',
    }))
    expect(hello.runnerNamespace).toBe('directory-v1')
    expect(hello.capabilities).toContain('remote-directory-v1')
    expect(hello.capabilities).not.toContain('git-bundle-v1')
    target.runtime.detach(target.peer.id)
    await expect(target.call(M.taskList, {})).rejects.toThrow('runner.hello')
  })

  it('creates and runs an ordinary directory when Git is absent, without initializing a repository', async () => {
    const target = fixture()
    await authenticate(target)
    const previousPath = process.env.PATH
    const emptyBin = join(root, 'empty-bin')
    mkdirSync(emptyBin)
    try {
      process.env.PATH = emptyBin
      const inspected = RunnerV1.WorkspaceInspectDirectoryResultSchema.parse(await target.call(M.workspaceInspectDirectory, { remoteCwd: workA }))
      expect(inspected.git.kind).toBe('executable-missing')
      await target.call(M.taskCreate, createInput('plain'))
      await target.call(M.turnSend, { requestId: 'turn-plain', taskId: 'plain', text: 'Read this directory' })
    } finally {
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
    }
    expect(target.daemons[0]?.requests.find((request) => request.method === D.threadStart)?.params.cwd).toBe(workA)
    expect(existsSync(join(workA, '.git'))).toBe(false)
    expect(readdirSync(workA)).toEqual([])
  })

  it('keeps two concurrent task environments and stop lifecycles separate', async () => {
    const target = fixture()
    const gateA = deferred()
    const gateB = deferred()
    target.hooks.push(
      (daemon) => { daemon.turnHook = () => gateA.promise; daemon.closeHook = gateA.resolve },
      (daemon) => { daemon.turnHook = () => gateB.promise; daemon.closeHook = gateB.resolve },
    )
    await authenticate(target)
    await target.call(M.taskCreate, createInput('task-a'))
    await target.call(M.taskCreate, createInput('task-b', workB, 'workspace-b'))
    const first = target.call(M.turnSend, { requestId: 'turn-a', taskId: 'task-a', text: 'first' })
    await target.created[0].promise
    await daemonAt(target, 0).started.promise
    const second = target.call(M.turnSend, { requestId: 'turn-b', taskId: 'task-b', text: 'second' })
    await target.created[1].promise
    await daemonAt(target, 1).started.promise
    expect(target.daemons.map((daemon) => daemon.env.LOOM_WORKSPACE_ID)).toEqual(['workspace-a', 'workspace-b'])
    expect(target.daemons.map((daemon) => daemon.requests.find((request) => request.method === D.threadStart)?.params.cwd)).toEqual([workA, workB])
    expect(target.daemons[0]?.requests.filter((request) => request.method === D.authUpdate)).toHaveLength(0)
    await target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'updated-token' } })
    for (const daemon of target.daemons) {
      expect(daemon.requests.find((request) => request.method === D.authUpdate)?.params).toEqual({ env: {
        LOOM_API_AUTH_TOKEN: 'updated-token', LOOM_API_CUSTOM_HEADERS: '', LOOM_OAUTH_TOKEN: '',
        LOOM_INTERNAL_AUTH_BINDING: '', LOOM_INTERNAL_AUTH_SCOPE: '',
      } })
    }
    await target.call(M.taskStop, { taskId: 'task-a' })
    expect(target.daemons[0]?.closed).toBe(true)
    expect(target.daemons[1]?.closed).toBe(false)
    expect(target.runtime.hasActiveTasks()).toBe(true)
    gateB.resolve()
    await Promise.all([first, second])
    expect(RunnerV1.TaskGetResultSchema.parse(await target.call(M.taskGet, { taskId: 'task-a' })).task.state).toBe('stopped')
    expect(RunnerV1.TaskGetResultSchema.parse(await target.call(M.taskGet, { taskId: 'task-b' })).task.state).toBe('completed')
  })

  it('joins identical requests and refuses a reused identifier with different semantics', async () => {
    const target = fixture()
    const gate = deferred()
    target.hooks.push((daemon) => { daemon.turnHook = () => gate.promise; daemon.closeHook = gate.resolve })
    await authenticate(target)
    const create = createInput('dedup')
    await target.call(M.taskCreate, create)
    await target.call(M.taskCreate, create)
    await expect(target.call(M.taskCreate, { ...create, workspace: { ...create.workspace, remoteCwd: workB } })).rejects.toThrow('different parameters')
    const turn = { requestId: 'turn-dedup', taskId: 'dedup', text: 'do this once' }
    const first = target.call(M.turnSend, turn)
    const second = target.call(M.turnSend, turn)
    await target.created[0].promise
    await daemonAt(target, 0).started.promise
    gate.resolve()
    expect(await first).toEqual(await second)
    expect(await target.call(M.turnSend, turn)).toEqual(await first)
    expect(target.daemons[0]?.requests.filter((request) => request.method === D.turnSend)).toHaveLength(1)
    await expect(target.call(M.turnSend, { ...turn, text: 'different action' })).rejects.toThrow('different parameters')
    const state = readFileSync(join(journal.taskDir('dedup'), 'state.json'), 'utf8')
    expect(state).not.toContain('fixture-token')
  })

  it('allows only one concurrent creation for the same task identity', async () => {
    const target = fixture()
    await authenticate(target)
    const first = createInput('shared-id', workA, 'workspace-a')
    const second = { ...createInput('shared-id', workB, 'workspace-b'), requestId: 'different-create' }
    const results = await Promise.allSettled([target.call(M.taskCreate, first), target.call(M.taskCreate, second)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const persisted = journal.loadState('shared-id')
    const winner = results[0]?.status === 'fulfilled' ? first : second
    expect(persisted?.worktreePath).toBe(winner.workspace.remoteCwd)
    expect(persisted?.executionContext?.workspaceId).toBe(winner.executionContext.workspaceId)
  })

  it('refuses to follow a replacement symlink at a saved canonical directory', async () => {
    const target = fixture()
    await authenticate(target)
    await target.call(M.taskCreate, createInput('replaced-directory'))
    renameSync(workA, `${workA}-original`)
    symlinkSync(workB, workA)
    await expect(target.call(M.turnSend, { requestId: 'redirected-turn', taskId: 'replaced-directory', text: 'do not follow' })).rejects.toThrow('different location')
    expect(target.daemons).toHaveLength(0)
    expect(readdirSync(workB)).toEqual([])
  })

  it('does not replace a failed result with a completed task state', async () => {
    const target = fixture()
    target.hooks.push((daemon) => { daemon.turnHook = async () => {
      daemon.emit('failed-result', { type: 'result', subtype: 'success', isError: true, durationMs: 1 })
    } })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('failed-result'))
    await target.call(M.turnSend, { requestId: 'failed-result-turn', taskId: 'failed-result', text: 'fail upstream' })
    expect(journal.loadState('failed-result')?.state).toBe('failed')
  })

  it('revokes active daemon credentials and rebuilds task identity on a later authenticated turn', async () => {
    const target = fixture()
    const gate = deferred()
    target.hooks.push((daemon) => { daemon.turnHook = () => gate.promise; daemon.closeHook = gate.resolve })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('revoke'))
    const turn = target.call(M.turnSend, { requestId: 'before-revoke', taskId: 'revoke', text: 'active operation' })
    await target.created[0].promise
    await daemonAt(target, 0).started.promise
    const revocation = { reason: 'authentication_unavailable', message: 'Shared authentication helper disconnected', clientId: 'loomx-dev:test', occurredAt: 1234 } satisfies RunnerV1.RunnerAuthRevocation
    await target.call(M.authUpdate, { clear: true, revocation })
    await turn
    expect(daemonAt(target, 0).closed).toBe(true)
    expect(journal.loadState('revoke')?.state).toBe('failed')
    expect(journal.loadState('revoke')?.authInterruption).toEqual({ revocation, previousState: 'running' })
    await expect(target.call(M.turnSend, { requestId: 'without-auth', taskId: 'revoke', text: 'blocked' })).rejects.toThrow('credentials')
    await target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'new-token' } })
    expect(journal.loadState('revoke')?.state).toBe('idle')
    expect(journal.loadState('revoke')?.authInterruption?.recoveredAt).toBeNumber()
    expect(target.daemons).toHaveLength(1)
    await target.call(M.turnSend, { requestId: 'after-auth', taskId: 'revoke', text: 'fresh turn' })
    expect(daemonAt(target, 1).env.LOOM_WORKSPACE_ID).toBe('workspace-a')
    expect(daemonAt(target, 1).env.LOOM_API_AUTH_TOKEN).toBe('new-token')
    expect(daemonAt(target, 1).env.LOOM_API_CUSTOM_HEADERS).toBe('')
    expect(journal.loadState('revoke')?.authInterruption).toBeUndefined()
  })

  it('keeps idle and completed tasks healthy when authentication is revoked and restored', async () => {
    const target = fixture()
    await authenticate(target)
    await target.call(M.taskCreate, createInput('auth-idle'))
    await target.call(M.taskCreate, { ...createInput('auth-completed'), permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval' })
    await target.call(M.turnSend, { requestId: 'auth-completed-turn', taskId: 'auth-completed', text: 'finished operation' })
    const checkpoint = join(journal.taskDir('auth-completed'), 'context.json')
    const saved = readFileSync(checkpoint, 'utf8')
    const revocation = { reason: 'logout', message: 'Account signed out', clientId: 'loomx-dev:test', occurredAt: 5678 } satisfies RunnerV1.RunnerAuthRevocation
    await target.call(M.authUpdate, { clear: true, revocation })
    expect(journal.loadState('auth-idle')).toMatchObject({ state: 'idle', authInterruption: { revocation, previousState: 'idle' } })
    expect(journal.loadState('auth-completed')).toMatchObject({ state: 'completed', authInterruption: { revocation, previousState: 'completed' } })
    expect(daemonAt(target, 0).closed).toBe(true)
    await target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'restored-token' } })
    expect(journal.loadState('auth-completed')).toMatchObject({ state: 'completed', worktreePath: workA, permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval' })
    expect(journal.loadState('auth-completed')?.authInterruption?.recoveredAt).toBeNumber()
    expect(readFileSync(checkpoint, 'utf8')).toBe(saved)
    expect(target.daemons).toHaveLength(1)
  })

  it('retains real execution failures and stopped tasks across authentication recovery', async () => {
    const target = fixture()
    target.hooks.push((daemon) => { daemon.turnHook = async () => {
      daemon.emit('auth-real-failure', { type: 'error', code: 'fixture_failure', fatal: true, message: 'The original execution failed' })
      daemon.emit('auth-real-failure', { type: 'result', subtype: 'error_during_execution', isError: true, durationMs: 1 })
    } })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('auth-real-failure'))
    await target.call(M.taskCreate, createInput('auth-stopped'))
    await target.call(M.turnSend, { requestId: 'auth-real-failure-turn', taskId: 'auth-real-failure', text: 'fail' })
    await target.call(M.taskStop, { taskId: 'auth-stopped' })
    await target.call(M.authUpdate, { clear: true })
    await target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'restored-token' } })
    expect(journal.loadState('auth-real-failure')).toMatchObject({ state: 'failed', errorMessage: 'The original execution failed', authInterruption: { previousState: 'failed' } })
    expect(journal.loadState('auth-stopped')).toMatchObject({ state: 'stopped', authInterruption: { previousState: 'stopped' } })
    expect(target.daemons).toHaveLength(1)
  })

  it.each([false, true])('migrates legacy authentication failures with a prior result (isError=%s) without starting a daemon', async (isError) => {
    const first = fixture()
    first.hooks.push((daemon) => { daemon.turnHook = async () => {
      if (isError) daemon.emit('legacy-auth', { type: 'error', code: 'fixture_failure', fatal: true, message: 'Original failure before revocation' })
      daemon.emit('legacy-auth', { type: 'result', subtype: isError ? 'error_during_execution' : 'success', isError, durationMs: 1 })
    } })
    await authenticate(first)
    await first.call(M.taskCreate, { ...createInput('legacy-auth'), permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval' })
    await first.call(M.turnSend, { requestId: 'legacy-auth-turn', taskId: 'legacy-auth', text: 'old operation' })
    if (isError) daemonAt(first, 0).emit('legacy-auth', { type: 'assistant_text', messageId: 'late-failure-tail', text: 'late output from the failed request' })
    await first.runtime.close()
    const legacy = journal.loadState('legacy-auth')
    if (!legacy) throw new Error('Expected legacy state')
    legacy.state = 'failed'
    legacy.errorMessage = 'Account authentication was revoked; execution stopped'
    journal.saveState(legacy)
    const checkpoint = join(journal.taskDir('legacy-auth'), 'context.json')
    const saved = readFileSync(checkpoint, 'utf8')
    const second = fixture()
    const migrated = journal.loadState('legacy-auth')
    expect(migrated?.updatedAt).toBe(legacy.updatedAt)
    expect(migrated?.authInterruption).toEqual({
      revocation: { reason: 'unknown', message: legacy.errorMessage }, previousState: isError ? 'failed' : 'completed',
    })
    await authenticate(second)
    const restored = RunnerV1.TaskAttachResultSchema.parse(await second.call(M.taskAttach, { taskId: 'legacy-auth', afterSeq: legacy.lastSeq }))
    expect(restored.task).toMatchObject({ state: isError ? 'failed' : 'completed', lastSeq: legacy.lastSeq, worktreePath: workA, permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval' })
    expect(restored.task.authInterruption?.recoveredAt).toBeNumber()
    expect(restored.task.authInterruption?.revocation).not.toHaveProperty('occurredAt')
    expect(restored.task.authInterruption?.revocation).not.toHaveProperty('clientId')
    if (isError) expect(restored.task.errorMessage).toBe('Original failure before revocation')
    else expect(restored.task.errorMessage).toBeUndefined()
    expect(second.daemons).toHaveLength(0)
    expect(readFileSync(checkpoint, 'utf8')).toBe(saved)
  })

  it.each([false, true])('records credential update failures without masking a prior execution result (isError=%s)', async (isError) => {
    const target = fixture()
    target.hooks.push((daemon) => {
      daemon.authHook = async () => { throw new Error('credential transport unavailable') }
      daemon.turnHook = async () => {
        if (isError) daemon.emit('auth-update-failure', { type: 'error', code: 'fixture_failure', fatal: true, message: 'Original execution failure' })
        daemon.emit('auth-update-failure', { type: 'result', subtype: isError ? 'error_during_execution' : 'success', isError, durationMs: 1 })
      }
    })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('auth-update-failure'))
    await target.call(M.turnSend, { requestId: 'before-update-failure', taskId: 'auth-update-failure', text: 'completed' })
    await expect(target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'replacement-token' } })).rejects.toThrow('credentials')
    expect(journal.loadState('auth-update-failure')?.authInterruption).toMatchObject({
      previousState: isError ? 'failed' : 'completed', revocation: { reason: 'authentication_unavailable', message: expect.stringContaining('credential transport unavailable') },
    })
    expect(daemonAt(target, 0).closed).toBe(true)
    await target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'retry-token' } })
    expect(journal.loadState('auth-update-failure')?.state).toBe(isError ? 'failed' : 'completed')
    if (isError) expect(journal.loadState('auth-update-failure')?.errorMessage).toBe('Original execution failure')
    expect(journal.loadState('auth-update-failure')?.authInterruption?.recoveredAt).toBeNumber()
    expect(target.daemons).toHaveLength(1)
  })

  it('recovers legacy authentication failures with no result without replaying or replacing missing native history', async () => {
    const first = fixture()
    await authenticate(first)
    await first.call(M.taskCreate, createInput('legacy-no-result'))
    await first.call(M.turnSend, { requestId: 'legacy-no-result-turn', taskId: 'legacy-no-result', text: 'old operation' })
    daemonAt(first, 0).emit('legacy-no-result', { type: 'assistant_text', messageId: 'old-partial', text: 'retained history' })
    await first.runtime.close()
    const legacy = journal.loadState('legacy-no-result')
    if (!legacy) throw new Error('Expected legacy state')
    legacy.state = 'failed'
    legacy.errorMessage = 'Account authentication was revoked; execution stopped'
    journal.saveState(legacy)
    rmSync(join(journal.taskDir('legacy-no-result'), 'context.json'))
    const second = fixture()
    await authenticate(second)
    expect(journal.loadState('legacy-no-result')).toMatchObject({ state: 'idle', lastSeq: legacy.lastSeq, authInterruption: { previousState: 'running' } })
    expect(second.daemons).toHaveLength(0)
    await expect(second.call(M.turnSend, { requestId: 'new-with-missing-history', taskId: legacy.taskId, text: 'explicit new operation' })).rejects.toThrow('Saved native context is missing')
    expect(second.daemons).toHaveLength(0)
    expect(journal.readEventsAfter(legacy.taskId, 0)).toHaveLength(legacy.lastSeq)
    expect(journal.loadState(legacy.taskId)?.authInterruption).toBeUndefined()
    expect(journal.loadState(legacy.taskId)?.errorMessage).toContain('Saved native context is missing')
  })

  it('keeps an explicit revocation reason when an older credential update fails during daemon shutdown', async () => {
    const target = fixture()
    const refresh = deferred()
    const refreshing = deferred()
    target.hooks.push((daemon) => {
      daemon.authHook = async () => { refreshing.resolve(); await refresh.promise; throw new Error('old refresh was interrupted') }
      daemon.closeHook = refresh.resolve
    })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('auth-refresh-race'))
    await target.call(M.turnSend, { requestId: 'auth-refresh-race-turn', taskId: 'auth-refresh-race', text: 'complete' })
    const pending = target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'refresh-token' } })
    await refreshing.promise
    const revocation = { reason: 'logout', message: 'Explicit logout', clientId: 'loomx-dev:race', occurredAt: 9876 } satisfies RunnerV1.RunnerAuthRevocation
    await target.call(M.authUpdate, { clear: true, revocation })
    await pending
    expect(journal.loadState('auth-refresh-race')).toMatchObject({ state: 'completed', authInterruption: { revocation, previousState: 'completed' } })
    expect(journal.loadState('auth-refresh-race')?.authInterruption?.recoveredAt).toBeUndefined()
  })

  it('restores approval interruptions without restoring permissions or replaying the request', async () => {
    const target = fixture()
    const approval = deferred()
    target.hooks.push((daemon) => {
      daemon.closeHook = approval.resolve
      daemon.turnHook = async () => {
        daemon.emit('auth-approval', { type: 'permission_request', requestId: 'auth-permission', toolUseId: 'auth-tool', toolName: 'Bash', input: { command: 'printf fixture' } })
        await approval.promise
        throw new Error('daemon closed after authentication revocation')
      }
    })
    await authenticate(target)
    await target.call(M.taskCreate, { ...createInput('auth-approval'), permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval' })
    const pending = target.call(M.turnSend, { requestId: 'auth-approval-turn', taskId: 'auth-approval', text: 'requires approval' })
    const outcome = pending.catch((error: unknown) => error)
    await target.created[0].promise
    await daemonAt(target, 0).started.promise
    const revocation = { reason: 'store_changed', message: 'Authentication store changed' } satisfies RunnerV1.RunnerAuthRevocation
    await target.call(M.authUpdate, { clear: true, revocation })
    expect(await outcome).toBeInstanceOf(Error)
    expect(journal.loadState('auth-approval')).toMatchObject({ state: 'failed', errorMessage: revocation.message, pendingPermissions: [], authInterruption: { previousState: 'awaiting_approval', revocation } })
    await target.call(M.authUpdate, { env: { LOOM_API_AUTH_TOKEN: 'restored-token' } })
    expect(journal.loadState('auth-approval')).toMatchObject({ state: 'idle', pendingPermissions: [] })
    expect(target.daemons).toHaveLength(1)
    expect(daemonAt(target, 0).requests.filter((request) => request.method === D.turnSend)).toHaveLength(1)
  })

  it('does not allocate a daemon after stop wins the directory-validation await', async () => {
    const target = fixture()
    await authenticate(target)
    await target.call(M.taskCreate, createInput('stop-validation'))
    const turn = target.call(M.turnSend, { requestId: 'turn-stop-validation', taskId: 'stop-validation', text: 'do not run after stop' })
    // Enter the serialized allocator and suspend in its filesystem validation.
    await Promise.resolve()
    await Promise.resolve()
    await target.call(M.taskStop, { taskId: 'stop-validation' })
    await expect(turn).rejects.toThrow(/stopped|unavailable/)
    expect(target.daemons).toHaveLength(0)
    expect(journal.loadState('stop-validation')?.state).toBe('stopped')
  })

  it('settles an in-flight thread startup on stop without running a turn', async () => {
    const target = fixture()
    const starting = deferred()
    target.hooks.push((daemon) => { daemon.startHook = () => starting.promise; daemon.closeHook = starting.resolve })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('stop-starting'))
    const turn = target.call(M.turnSend, { requestId: 'turn-stop-starting', taskId: 'stop-starting', text: 'do not run after stop' })
    await target.created[0].promise
    const daemon = daemonAt(target, 0)
    await daemon.starting.promise
    await target.call(M.taskStop, { taskId: 'stop-starting' })
    expect(daemon.closed).toBe(true)
    expect(daemon.startSettled).toBe(true)
    await expect(turn).rejects.toThrow(/closed|stopped/)
    expect(daemon.requests.some((request) => request.method === D.turnSend)).toBe(false)
    expect(journal.loadState('stop-starting')?.state).toBe('stopped')
  })

  it('queues retained events before its replay barrier and keeps the next live event after it', async () => {
    const target = fixture()
    await authenticate(target)
    await target.call(M.taskCreate, createInput('replay'))
    await target.call(M.turnSend, { requestId: 'turn-replay', taskId: 'replay', text: 'start' })
    const daemon = daemonAt(target, 0)
    daemon.emit('replay', { type: 'assistant_text', messageId: 'm1', text: 'first' })
    daemon.emit('replay', { type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', elapsedTimeSeconds: 1, chunk: '' })
    daemon.emit('replay', { type: 'tool_progress', toolUseId: 'tool-1', toolName: 'Bash', elapsedTimeSeconds: 2, chunk: '' })
    const replay = RunnerV1.TaskAttachResultSchema.parse(await target.call(M.taskAttach, { taskId: 'replay', afterSeq: 0 }))
    target.writes.push({ method: 'attach.response', params: replay })
    daemon.emit('replay', { type: 'assistant_text', messageId: 'm2', text: 'later' })
    expect(target.writes.map((value) => value.method)).toEqual([M.eventNotification, M.eventNotification, 'attach.response', M.eventNotification])
    const events = target.writes.filter((value) => value.method === M.eventNotification).map((value) => RunnerV1.RunnerEventEnvelopeSchema.parse(value.params))
    expect(events.map((event) => event.seq)).toEqual([1, 3, 4])
    expect(replay.throughSeq).toBe(3)
    expect(replay.replayedCount).toBe(2)
    expect(replay.progressCompacted).toBe(true)
    expect(replay.logTruncated).toBe(false)
    await expect(target.call(M.taskAttach, { taskId: 'replay', afterSeq: 99 })).rejects.toThrow('ahead')
  })

  it('archives only managed state and preserves files in the user directory', async () => {
    const target = fixture()
    await authenticate(target)
    writeFileSync(join(workA, 'sentinel.txt'), 'keep this original content')
    await target.call(M.taskCreate, createInput('archive'))
    await target.call(M.turnSend, { requestId: 'turn-archive', taskId: 'archive', text: 'inspect' })
    expect(existsSync(journal.taskDir('archive'))).toBe(true)
    await target.call(M.taskArchive, { taskId: 'archive' })
    await target.call(M.taskArchive, { taskId: 'archive' })
    expect(existsSync(journal.taskDir('archive'))).toBe(false)
    expect(readFileSync(join(workA, 'sentinel.txt'), 'utf8')).toBe('keep this original content')
    expect(existsSync(join(workA, '.git'))).toBe(false)
    expect(target.daemons[0]?.closed).toBe(true)
  })

  it('shares pending process cleanup between stop and archive without recreating deleted state', async () => {
    const target = fixture()
    const closing = deferred()
    const release = deferred()
    target.hooks.push((daemon) => { daemon.closeHook = async () => { closing.resolve(); await release.promise } })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('stop-archive'))
    await target.call(M.turnSend, { requestId: 'turn-stop-archive', taskId: 'stop-archive', text: 'complete' })
    let stopped = false
    let archived = false
    const stop = target.call(M.taskStop, { taskId: 'stop-archive' }).then(() => { stopped = true })
    await closing.promise
    const archive = target.call(M.taskArchive, { taskId: 'stop-archive' }).then(() => { archived = true })
    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(stopped).toBe(false)
      expect(archived).toBe(false)
      expect(existsSync(journal.taskDir('stop-archive'))).toBe(true)
      expect(daemonAt(target, 0).closeCalls).toBe(1)
    } finally { release.resolve() }
    await Promise.all([stop, archive])
    expect(daemonAt(target, 0).closeSettled).toBe(true)
    expect(existsSync(journal.taskDir('stop-archive'))).toBe(false)
  })

  it('retains ownership when process cleanup fails and retries cleanup before archive succeeds', async () => {
    const target = fixture()
    target.hooks.push((daemon) => { daemon.closeHook = async () => { if (daemon.closeCalls === 1) throw new Error('tree cleanup unconfirmed') } })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('cleanup-failure'))
    await target.call(M.turnSend, { requestId: 'turn-cleanup-failure', taskId: 'cleanup-failure', text: 'complete' })
    await expect(target.call(M.taskStop, { taskId: 'cleanup-failure' })).rejects.toThrow('unconfirmed')
    expect(existsSync(journal.taskDir('cleanup-failure'))).toBe(true)
    await target.call(M.taskArchive, { taskId: 'cleanup-failure' })
    expect(daemonAt(target, 0).closeCalls).toBe(2)
    expect(daemonAt(target, 0).closeSettled).toBe(true)
    expect(existsSync(journal.taskDir('cleanup-failure'))).toBe(false)
  })

  it('archives an accepted create that has not registered its task yet', async () => {
    const target = fixture()
    await authenticate(target)
    const creation = target.call(M.taskCreate, createInput('creating')).catch(() => undefined)
    await target.call(M.taskArchive, { taskId: 'creating' })
    await creation
    expect(RunnerV1.TaskListResultSchema.parse(await target.call(M.taskList, {})).tasks).toEqual([])
    expect(existsSync(journal.taskDir('creating'))).toBe(false)
  })

  it('replaces idle execution context after cleanup while preserving native history and permission mode', async () => {
    const target = fixture()
    await authenticate(target)
    const input = { ...createInput('configure'), maxTurns: 4 }
    await target.call(M.taskCreate, input)
    await target.call(M.turnSend, { requestId: 'turn-configure-old', taskId: 'configure', text: 'original history' })
    const recovery = join(journal.taskDir('configure'), 'context.json')
    const checkpoint = readFileSync(recovery, 'utf8')
    const config = { requestId: 'configure-new', taskId: 'configure', executionContext: { ...input.executionContext, model: 'new-model', expertMode: true, adeId: 'new-ade' }, maxTurns: 0 }
    const result = RunnerV1.TaskConfigureResultSchema.parse(await target.call(M.taskConfigure, config))
    expect(result.task).toMatchObject({ maxTurns: 0, model: 'new-model', permissionMode: 'bypassPermissions', executionContext: { expertMode: true, adeId: 'new-ade' } })
    expect(daemonAt(target, 0).closeSettled).toBe(true)
    expect(readFileSync(recovery, 'utf8')).toBe(checkpoint)
    await target.call(M.taskConfigure, config)
    expect(daemonAt(target, 0).closeCalls).toBe(1)
    await expect(target.call(M.taskConfigure, { ...config, model: 'conflict' })).rejects.toThrow('different')
    await target.call(M.turnSend, { requestId: 'turn-configure-new', taskId: 'configure', text: 'continue' })
    expect(daemonAt(target, 1).env).toMatchObject({ ICODE_ADE_ID: 'new-ade', LOOM_EXPERT_MODE: '1', LOOM_API_MODEL: 'new-model', LOOM_WORKSPACE_ID: 'workspace-a' })
    expect(daemonAt(target, 1).requests.find((request) => request.method === D.threadStart)?.params).toMatchObject({ recoveryFile: recovery, maxTurns: 0 })
  })

  it('blocks turns during configuration and lets stop and archive win without a late configuration write', async () => {
    const target = fixture()
    const closing = deferred()
    const release = deferred()
    target.hooks.push((daemon) => { daemon.closeHook = async () => { closing.resolve(); await release.promise } })
    await authenticate(target)
    const input = createInput('configure-archive')
    await target.call(M.taskCreate, input)
    await target.call(M.turnSend, { requestId: 'configure-archive-turn', taskId: input.taskId, text: 'complete' })
    const config = target.call(M.taskConfigure, { requestId: 'configure-pending', taskId: input.taskId, executionContext: { ...input.executionContext, model: 'changed' } }).catch((error: unknown) => error)
    try {
      await Promise.race([closing.promise, config.then((result) => { if (result instanceof Error) throw result })])
      await expect(target.call(M.turnSend, { requestId: 'configure-blocked-turn', taskId: input.taskId, text: 'must not run' })).rejects.toThrow(/configur|busy/)
      const archive = target.call(M.taskArchive, { taskId: input.taskId })
      release.resolve()
      expect(await config).toBeInstanceOf(Error)
      await archive
    } finally { release.resolve() }
    expect(existsSync(journal.taskDir(input.taskId))).toBe(false)
    expect(target.daemons).toHaveLength(1)
  })

  it('configures idle and failed tasks, preserves omitted limits, and rejects busy or stopped tasks', async () => {
    const target = fixture()
    const turnGate = deferred()
    target.hooks.push((daemon) => { daemon.turnHook = async () => {
      await turnGate.promise
      daemon.emit('configure-states', { type: 'result', subtype: 'error_during_execution', isError: true, durationMs: 1 })
    }; daemon.closeHook = turnGate.resolve })
    await authenticate(target)
    const input = { ...createInput('configure-states'), maxTurns: 7 }
    await target.call(M.taskCreate, input)
    const context = { ...input.executionContext, model: 'initial-model' }
    const idle = RunnerV1.TaskConfigureResultSchema.parse(await target.call(M.taskConfigure, { requestId: 'configure-idle', taskId: input.taskId, executionContext: context }))
    expect(idle.task.maxTurns).toBe(7)
    const turn = target.call(M.turnSend, { requestId: 'configure-busy-turn', taskId: input.taskId, text: 'wait' })
    await target.created[0].promise
    await daemonAt(target, 0).started.promise
    await expect(target.call(M.taskConfigure, { requestId: 'configure-busy', taskId: input.taskId, executionContext: context })).rejects.toThrow('busy')
    turnGate.resolve()
    await turn
    await target.call(M.authUpdate, { clear: true })
    const failed = RunnerV1.TaskConfigureResultSchema.parse(await target.call(M.taskConfigure, { requestId: 'configure-failed', taskId: input.taskId, executionContext: { ...input.executionContext, model: 'failed-model' } }))
    expect(failed.task).toMatchObject({ state: 'failed', model: 'failed-model', maxTurns: 7 })
    await target.call(M.taskStop, { taskId: input.taskId })
    await expect(target.call(M.taskConfigure, { requestId: 'configure-stopped', taskId: input.taskId, executionContext: context })).rejects.toThrow('stopped')
  })

  it('keeps the old durable context when configuration cleanup fails and replaces every context field on retry', async () => {
    const target = fixture()
    target.hooks.push((daemon) => { daemon.closeHook = async () => { if (daemon.closeCalls === 1) throw new Error('cleanup failed') } })
    await authenticate(target)
    const input = { ...createInput('configure-failure'), executionContext: { ...createInput('configure-failure').executionContext, model: 'old-model', expertMode: true }, maxTurns: 5 }
    await target.call(M.taskCreate, input)
    await target.call(M.turnSend, { requestId: 'configure-failure-turn', taskId: input.taskId, text: 'complete' })
    const before = readFileSync(join(journal.taskDir(input.taskId), 'state.json'), 'utf8')
    const replacement = { ...createInput(input.taskId).executionContext, model: 'replacement' }
    await expect(target.call(M.taskConfigure, { requestId: 'configure-failed-cleanup', taskId: input.taskId, executionContext: replacement, maxTurns: 0 })).rejects.toThrow('cleanup failed')
    expect(readFileSync(join(journal.taskDir(input.taskId), 'state.json'), 'utf8')).toBe(before)
    const result = RunnerV1.TaskConfigureResultSchema.parse(await target.call(M.taskConfigure, { requestId: 'configure-retry-cleanup', taskId: input.taskId, executionContext: replacement, maxTurns: 0 }))
    expect(result.task.executionContext).toEqual(replacement)
    expect(result.task.executionContext).not.toHaveProperty('expertMode')
    expect(result.task.maxTurns).toBe(0)
    expect(daemonAt(target, 0).closeCalls).toBe(2)
  })

  it('rejects a second configuration and prevents a late configuration commit during Runner close', async () => {
    const target = fixture()
    const entered = deferred()
    const release = deferred()
    target.hooks.push((daemon) => { daemon.closeHook = async () => { entered.resolve(); await release.promise } })
    await authenticate(target)
    const input = createInput('configure-close')
    await target.call(M.taskCreate, input)
    await target.call(M.turnSend, { requestId: 'configure-close-turn', taskId: input.taskId, text: 'complete' })
    const params = { requestId: 'configure-before-close', taskId: input.taskId, executionContext: { ...input.executionContext, model: 'must-not-commit' } }
    const pending = target.call(M.taskConfigure, params).catch((error: unknown) => error)
    try {
      await entered.promise
      await expect(target.call(M.taskConfigure, { ...params, requestId: 'second-configure' })).rejects.toThrow('busy')
      const closing = target.runtime.close()
      release.resolve()
      expect(await pending).toBeInstanceOf(Error)
      await closing
      expect(journal.loadState(input.taskId)?.executionContext).toEqual(input.executionContext)
      await expect(target.call(M.taskConfigure, params)).rejects.toThrow('closing')
      expect(daemonAt(target, 0).closeSettled).toBe(true)
    } finally { release.resolve() }
  })

  it('settles a queued turn and its request record before deleting an archived task', async () => {
    const target = fixture()
    const startup = deferred()
    target.hooks.push((daemon) => { daemon.startHook = () => startup.promise; daemon.closeHook = startup.resolve })
    await authenticate(target)
    await target.call(M.taskCreate, createInput('allocator-a'))
    await target.call(M.taskCreate, createInput('queued-b', workB, 'workspace-b'))
    const first = target.call(M.turnSend, { requestId: 'allocator-turn', taskId: 'allocator-a', text: 'start first' })
    await target.created[0].promise
    await daemonAt(target, 0).starting.promise
    const queued = target.call(M.turnSend, { requestId: 'queued-turn', taskId: 'queued-b', text: 'must never run' })
    const outcome = queued.then(() => undefined, (error: unknown) => error)
    await Promise.resolve()
    const archive = target.call(M.taskArchive, { taskId: 'queued-b' })
    try {
      await Promise.resolve()
      await expect(target.call(M.turnSend, { requestId: 'late-turn', taskId: 'queued-b', text: 'too late' })).rejects.toThrow('archived')
    } finally { startup.resolve() }
    await first
    expect(await outcome).toBeInstanceOf(Error)
    expect(String(await outcome)).toContain('stopped')
    await archive
    expect(target.daemons).toHaveLength(1)
    expect(existsSync(journal.taskDir('queued-b'))).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(existsSync(journal.taskDir('queued-b'))).toBe(false)
  })

  it('persists waiting approvals and resumes only the addressed task after approval', async () => {
    const target = fixture()
    const approved = deferred()
    target.hooks.push((daemon) => {
      daemon.closeHook = approved.resolve
      daemon.permissionHook = approved.resolve
      daemon.turnHook = async () => {
        daemon.emit('approval', { type: 'permission_request', requestId: 'permission-1', toolUseId: 'tool-approval', toolName: 'Bash', input: { command: 'printf test' } })
        await approved.promise
      }
    })
    await authenticate(target)
    await target.call(M.taskCreate, { ...createInput('approval'), permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval' })
    const pending = target.call(M.turnSend, { requestId: 'turn-approval', taskId: 'approval', text: 'perform a command' })
    await target.created[0].promise
    await daemonAt(target, 0).started.promise
    const snapshot = RunnerV1.TaskAttachResultSchema.parse(await target.call(M.taskAttach, { taskId: 'approval', afterSeq: 0 }))
    expect(snapshot.task.state).toBe('awaiting_approval')
    expect(snapshot.task.pendingPermissions.map((item) => item.requestId)).toEqual(['permission-1'])
    await target.call(M.permissionRespond, { taskId: 'approval', requestId: 'permission-1', decision: 'allow' })
    await pending
    expect(journal.loadState('approval')?.pendingPermissions).toEqual([])
    expect(daemonAt(target, 0).requests.find((request) => request.method === D.permissionRespond)?.params).toMatchObject({ threadId: 'approval', requestId: 'permission-1', decision: 'allow' })
  })

  it('restores task context and initial limits without resending a completed request', async () => {
    const first = fixture()
    await authenticate(first)
    const input = { ...createInput('restore'), initialMessages: [{ role: 'user', text: 'initial context' }], maxTurns: 4 }
    await first.call(M.taskCreate, input)
    const completed = { requestId: 'turn-old', taskId: 'restore', text: 'already completed' }
    await first.call(M.turnSend, completed)
    daemonAt(first, 0).emit('restore', { type: 'assistant_text', messageId: 'old', text: 'saved' })
    const recovery = join(journal.taskDir('restore'), 'context.json')
    expect(existsSync(recovery)).toBe(true)
    await first.runtime.close()
    const second = fixture()
    await authenticate(second)
    await second.call(M.turnSend, completed)
    expect(second.daemons).toHaveLength(0)
    await second.call(M.turnSend, { requestId: 'turn-new', taskId: 'restore', text: 'continue now' })
    const started = second.daemons[0]?.requests.find((request) => request.method === D.threadStart)
    expect(started?.params).toMatchObject({ cwd: workA, recoveryFile: recovery, maxTurns: 4 })
    expect(second.daemons[0]?.requests.filter((request) => request.method === D.turnSend).map((request) => request.params.text)).toEqual(['continue now'])
    expect(second.daemons[0]?.env.LOOM_WORKSPACE_ID).toBe('workspace-a')
  })

  it('refuses an accepted request left by a crashed Runner rather than executing it again', async () => {
    const first = fixture()
    await authenticate(first)
    await first.call(M.taskCreate, createInput('interrupted'))
    await first.runtime.close()
    const request = { requestId: 'accepted-before-crash', taskId: 'interrupted', text: 'external operation' }
    const requests = new DirectoryRequests(join(accountDir, 'tasks'))
    let executed = 0
    void requests.execute('interrupted', M.turnSend, request.requestId, request, async () => {
      executed += 1
      return new Promise(() => {})
    })
    await Promise.resolve()
    expect(executed).toBe(1)
    const state = journal.loadState('interrupted')
    if (!state) throw new Error('Expected the persisted interrupted task')
    state.state = 'running'
    journal.saveState(state)
    const restarted = fixture()
    await authenticate(restarted)
    await expect(restarted.call(M.turnSend, request)).rejects.toThrow('interrupted')
    expect(restarted.daemons).toHaveLength(0)
    expect(RunnerV1.TaskGetResultSchema.parse(await restarted.call(M.taskGet, { taskId: 'interrupted' })).task.state).toBe('failed')
  })
})
