import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { AppServerV1, RunnerV1 } from '@loom/host-protocol'
import {
  RunnerServer,
  SubprocessDaemonSupervisor,
  TaskJournal,
  WorkspaceGitManager,
  computeFileSha256,
  type RunnerDaemonAdapter,
  type RunnerDaemonEventListener,
} from '../index.js'

class MockDaemonAdapter implements RunnerDaemonAdapter {
  readonly listeners = new Set<RunnerDaemonEventListener>()
  readonly requests: Array<{ method: string; params: Record<string, unknown> }> = []
  turnSendHook?: (params: Record<string, unknown>, emit: (threadId: string, event: AppServerV1.ServerEvent) => void) => Promise<void>
  permissionRespondHook?: () => Promise<void>

  async ensureStarted(): Promise<void> {}

  onExit(): () => void { return () => {} }

  onEvent(listener: RunnerDaemonEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(threadId: string, event: AppServerV1.ServerEvent): void {
    for (const l of this.listeners) {
      l(threadId, event)
    }
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    this.requests.push({ method, params })
    if (method === AppServerV1.APP_SERVER_METHODS.authUpdate) {
      return { ok: true, updatedKeys: Object.keys((params.env as object) ?? {}) } as T
    }
    if (method === AppServerV1.APP_SERVER_METHODS.threadStart) {
      return { threadId: String(params.threadId ?? 'thread-1') } as T
    }
    if (method === AppServerV1.APP_SERVER_METHODS.turnSend) {
      if (this.turnSendHook) {
        await this.turnSendHook(params, (tid, ev) => this.emit(tid, ev))
      }
      return { ok: true } as T
    }
    if (method === AppServerV1.APP_SERVER_METHODS.permissionRespond) {
      await this.permissionRespondHook?.()
    }
    return { ok: true } as T
  }

  async close(): Promise<void> {}
}

class TestRunnerClient {
  private sock!: Socket
  private nextId = 1
  private readonly pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void }
  >()
  readonly events: RunnerV1.RunnerEventEnvelope[] = []

  async connect(socketPath: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const s = connect(socketPath)
      this.sock = s
      s.once('connect', () => resolve())
      s.once('error', reject)
      const rl = createInterface({ input: s })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (typeof msg.id === 'number') {
          const p = this.pending.get(msg.id)
          if (!p) return
          this.pending.delete(msg.id)
          if (msg.error) {
            p.reject(new Error(`${msg.error.code}: ${msg.error.message}`))
          } else {
            p.resolve(msg.result)
          }
        } else if (msg.method === RunnerV1.RUNNER_METHODS.eventNotification) {
          this.events.push(msg.params as RunnerV1.RunnerEventEnvelope)
        }
      })
    })
  }

  call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.sock.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }

  close(): void {
    this.sock.destroy()
  }
}

describe('Runner (Slice U3)', () => {
  it('joins concurrent creates with the same request ID and refuses a different request for the saved task', async () => {
    const daemon = new MockDaemonAdapter()
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'create-once', daemon })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    const params = { requestId: 'same-create', taskId: 'one-task', worktreePath: tmpRoot }
    try {
      const results = await Promise.all([
        client.call<RunnerV1.TaskCreateResult>(RunnerV1.RUNNER_METHODS.taskCreate, params),
        client.call<RunnerV1.TaskCreateResult>(RunnerV1.RUNNER_METHODS.taskCreate, params),
      ])
      expect(results[0]).toEqual(results[1])
      await expect(client.call(RunnerV1.RUNNER_METHODS.taskCreate, { ...params, requestId: 'different-create' })).rejects.toThrow('task_exists')
      expect(daemon.requests.filter(request => request.method === AppServerV1.APP_SERVER_METHODS.threadStart)).toHaveLength(1)
      expect(daemon.requests.filter(request => request.method === AppServerV1.APP_SERVER_METHODS.threadStop)).toHaveLength(0)
    } finally { client.close(); await server.close() }
  })

  it('cannot overwrite a task published by another create while awaiting the daemon', async () => {
    // This adapter deliberately accepts duplicate IDs, proving the Runner guard independently of daemon thread_exists.
    const daemon = new MockDaemonAdapter()
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'create-race', daemon })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    try {
      const results = await Promise.allSettled(['first', 'second'].map(model => client.call<RunnerV1.TaskCreateResult>(
        RunnerV1.RUNNER_METHODS.taskCreate, { requestId: `create-${model}`, taskId: 'racing-task', worktreePath: tmpRoot, model },
      )))
      const accepted = results.find(result => result.status === 'fulfilled')
      if (!accepted || accepted.status !== 'fulfilled') throw new Error('No task creation was accepted')
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.find(result => result.status === 'rejected')
      expect(rejected?.status === 'rejected' ? String(rejected.reason) : '').toContain('task_exists')
      expect((await client.call<RunnerV1.TaskGetResult>(RunnerV1.RUNNER_METHODS.taskGet, { taskId: 'racing-task' })).task.model).toBe(accepted.value.task.model)
      expect(daemon.requests.filter(request => request.method === AppServerV1.APP_SERVER_METHODS.threadStop)).toHaveLength(0)
    } finally { client.close(); await server.close() }
  })

  it('rejects a new create request for a saved task after restart without overwriting its state or sequence, and reuses its original request', async () => {
    const daemon = new MockDaemonAdapter()
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'create-identity', daemon })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    const create = { requestId: 'original-create', taskId: 'preserved-task', worktreePath: tmpRoot, model: 'original-model' }
    const original = await client.call<RunnerV1.TaskCreateResult>(RunnerV1.RUNNER_METHODS.taskCreate, create)
    daemon.emit(create.taskId, { type: 'assistant_text', messageId: 'original-message', text: 'preserved history' })
    const saved = await client.call<RunnerV1.TaskGetResult>(RunnerV1.RUNNER_METHODS.taskGet, { taskId: create.taskId })
    expect(saved.task.lastSeq).toBeGreaterThan(0)
    client.close()
    await server.close()
    const nextDaemon = new MockDaemonAdapter()
    const restarted = new RunnerServer({ rootDir: tmpRoot, accountKey: 'create-identity', daemon: nextDaemon })
    await restarted.start()
    const nextClient = new TestRunnerClient()
    await nextClient.connect(restarted.socketPath)
    try {
      await expect(nextClient.call(RunnerV1.RUNNER_METHODS.taskCreate, { ...create, requestId: 'different-create', model: 'must-not-replace' })).rejects.toThrow('task_exists')
      const retained = await nextClient.call<RunnerV1.TaskGetResult>(RunnerV1.RUNNER_METHODS.taskGet, { taskId: create.taskId })
      expect(retained.task).toEqual(saved.task)
      expect(await nextClient.call(RunnerV1.RUNNER_METHODS.taskCreate, create)).toEqual(original)
      expect(nextDaemon.requests.filter(request => request.method === AppServerV1.APP_SERVER_METHODS.threadStart)).toEqual([])
    } finally { nextClient.close(); await restarted.close() }
  })

  let tmpRoot: string

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'loom-runner-test-'))
  })

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('TaskJournal coalesces tool_progress events per toolUseId while keeping monotonic seq', () => {
    const journal = new TaskJournal(join(tmpRoot, 'acc-1'))
    const state = {
      taskId: 'task-1',
      threadId: 'task-1',
      state: 'running' as const,
      permissionMode: 'bypassPermissions' as const,
      offlineApprovalPolicy: 'bypassPermissions' as const,
      worktreePath: '/tmp/wt',
      lastSeq: 0,
      pendingPermissions: [],
      createdAt: 1000,
      updatedAt: 1000,
    }
    journal.saveState(state)

    journal.appendEvent(state, {
      type: 'tool_use',
      toolUseId: 'tu-1',
      name: 'Bash',
      input: { command: 'sleep 5' },
    })
    journal.appendEvent(state, {
      type: 'tool_progress',
      toolUseId: 'tu-1',
      toolName: 'Bash',
      chunk: '',
      elapsedTimeSeconds: 1,
    })
    journal.appendEvent(state, {
      type: 'tool_progress',
      toolUseId: 'tu-1',
      toolName: 'Bash',
      chunk: '',
      elapsedTimeSeconds: 2,
    })
    journal.appendEvent(state, {
      type: 'tool_result',
      toolUseId: 'tu-1',
      result: 'done',
      isError: false,
    })

    expect(state.lastSeq).toBe(4)
    const replayed = journal.readEventsAfter('task-1', 0)
    // Only the latest tool_progress for tu-1 is retained on disk
    expect(replayed.map((e) => [e.seq, e.event.type])).toEqual([
      [1, 'tool_use'],
      [3, 'tool_progress'],
      [4, 'tool_result'],
    ])
  })

  it('RunnerServer handles disconnect mid-turn, replays events gaplessly, and deduplicates turn.send', async () => {
    const worktreeDir = join(tmpRoot, 'wt-1')
    mkdtempSync(join(tmpRoot, 'dummy-'))
    execFileSync('mkdir', ['-p', worktreeDir])

    const daemon = new MockDaemonAdapter()
    let finishTurn!: () => void
    const turnGate = new Promise<void>((r) => {
      finishTurn = r
    })

    daemon.turnSendHook = async (params, emit) => {
      const tid = String(params.threadId)
      emit(tid, {
        type: 'assistant_text',
        messageId: 'msg-1',
        text: 'Step 1 before disconnect',
      })
      await turnGate
      emit(tid, {
        type: 'assistant_text',
        messageId: 'msg-1',
        text: 'Step 2 while offline',
      })
      emit(tid, {
        type: 'result',
        subtype: 'success',
        isError: false,
        durationMs: 120,
        numTurns: 1,
      })
    }

    const server = new RunnerServer({
      rootDir: tmpRoot,
      accountKey: 'acc-test',
      daemon,
    })
    await server.start()

    try {
      const client1 = new TestRunnerClient()
      await client1.connect(server.socketPath)

      const hello = await client1.call<RunnerV1.RunnerHelloResult>(
        RunnerV1.RUNNER_METHODS.hello,
        {
          protocolVersion: 'v1',
          accountKey: 'acc-test',
          clientName: 'loomx-test',
          clientVersion: '1.0.0',
        },
      )
      expect(hello.protocolVersion).toBe('v1')

      const created = await client1.call<RunnerV1.TaskCreateResult>(
        RunnerV1.RUNNER_METHODS.taskCreate,
        {
          requestId: 'req-create-1',
          taskId: 'task-offline-1',
          worktreePath: worktreeDir,
          permissionMode: 'bypassPermissions',
          offlineApprovalPolicy: 'bypassPermissions',
        },
      )
      expect(created.task.taskId).toBe('task-offline-1')

      await client1.call(RunnerV1.RUNNER_METHODS.taskAttach, {
        taskId: 'task-offline-1',
        afterSeq: 0,
      })

      // Fire turn.send without awaiting yet, wait for event 1, then disconnect client1
      void client1
        .call(RunnerV1.RUNNER_METHODS.turnSend, {
          requestId: 'req-turn-1',
          taskId: 'task-offline-1',
          text: 'Run long job',
        })
        .catch(() => {})

      const deadline = Date.now() + 2000
      while (client1.events.length < 1 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      expect(client1.events.length).toBe(1)
      expect(client1.events[0]!.seq).toBe(1)

      // Abruptly disconnect client1 while turn is still running
      client1.close()

      // Allow turn to finish while offline
      finishTurn()
      await new Promise((r) => setTimeout(r, 50))

      // Reconnect with client2 and attach from afterSeq=1
      const client2 = new TestRunnerClient()
      await client2.connect(server.socketPath)
      const attachRes = await client2.call<RunnerV1.TaskAttachResult>(
        RunnerV1.RUNNER_METHODS.taskAttach,
        {
          taskId: 'task-offline-1',
          afterSeq: 1,
        },
      )
      expect(attachRes.task.state).toBe('completed')
      expect(attachRes.replayedCount).toBe(2)

      await new Promise((r) => setTimeout(r, 20))
      expect(client2.events.map((e) => [e.seq, e.event.type])).toEqual([
        [2, 'assistant_text'],
        [3, 'result'],
      ])

      // Retrying turn.send with the same requestId returns the persisted response without running another turn
      const retryTurn = await client2.call<RunnerV1.RunnerTurnSendResult>(
        RunnerV1.RUNNER_METHODS.turnSend,
        {
          requestId: 'req-turn-1',
          taskId: 'task-offline-1',
          text: 'Run long job',
        },
      )
      expect(retryTurn).toEqual({ ok: true, lastSeq: 3 })
      expect(
        daemon.requests.filter((r) => r.method === AppServerV1.APP_SERVER_METHODS.turnSend)
          .length,
      ).toBe(1)

      client2.close()
    } finally {
      await server.close()
    }
  })

  it('auto-approves permission_request in bypassPermissions mode and waits in waitForApproval mode', async () => {
    const worktreeDir = join(tmpRoot, 'wt-perm')
    execFileSync('mkdir', ['-p', worktreeDir])

    const daemon = new MockDaemonAdapter()
    const server = new RunnerServer({
      rootDir: tmpRoot,
      accountKey: 'acc-perm',
      daemon,
    })
    await server.start()

    try {
      const client = new TestRunnerClient()
      await client.connect(server.socketPath)

      // 1. Task with bypassPermissions auto-approves permission_request
      await client.call(RunnerV1.RUNNER_METHODS.taskCreate, {
        requestId: 'req-c1',
        taskId: 'task-bypass',
        worktreePath: worktreeDir,
        permissionMode: 'bypassPermissions',
        offlineApprovalPolicy: 'bypassPermissions',
      })
      daemon.emit('task-bypass', {
        type: 'permission_request',
        requestId: 'perm-1',
        toolUseId: 'tool-use-perm-1',
        toolName: 'Bash',
        input: { command: 'rm -rf build' },
      })
      await new Promise((r) => setTimeout(r, 20))

      const respondCalls = daemon.requests.filter(
        (r) => r.method === AppServerV1.APP_SERVER_METHODS.permissionRespond,
      )
      expect(respondCalls.length).toBe(1)
      expect(respondCalls[0]!.params).toEqual({
        threadId: 'task-bypass',
        requestId: 'perm-1',
        decision: 'allow',
      })

      // 2. Task with waitForApproval suspends in awaiting_approval until permission.respond
      await client.call(RunnerV1.RUNNER_METHODS.taskCreate, {
        requestId: 'req-c2',
        taskId: 'task-wait',
        worktreePath: worktreeDir,
        permissionMode: 'default',
        offlineApprovalPolicy: 'waitForApproval',
      })
      daemon.emit('task-wait', {
        type: 'permission_request',
        requestId: 'perm-2',
        toolUseId: 'tool-use-perm-2',
        toolName: 'Bash',
        input: { command: 'git push' },
      })
      await new Promise((r) => setTimeout(r, 20))

      const gotWait = await client.call<RunnerV1.TaskGetResult>(
        RunnerV1.RUNNER_METHODS.taskGet,
        { taskId: 'task-wait' },
      )
      expect(gotWait.task.state).toBe('awaiting_approval')
      expect(gotWait.task.pendingPermissions.length).toBe(1)
      expect(gotWait.task.pendingPermissions[0]!.requestId).toBe('perm-2')

      await client.call(RunnerV1.RUNNER_METHODS.permissionRespond, {
        taskId: 'task-wait',
        requestId: 'perm-2',
        decision: 'allow',
      })
      const afterRespond = await client.call<RunnerV1.TaskGetResult>(
        RunnerV1.RUNNER_METHODS.taskGet,
        { taskId: 'task-wait' },
      )
      expect(afterRespond.task.state).toBe('running')
      expect(afterRespond.task.pendingPermissions.length).toBe(0)

      client.close()
    } finally {
      await server.close()
    }
  })

  it('recreates both running and idle task threads after the daemon exits', async () => {
    const executable = join(tmpRoot, 'daemon-fixture')
    writeFileSync(executable, `#!${process.execPath}
import { createInterface } from 'node:readline'
const threads = new Set()
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params = {} } = JSON.parse(line)
  const reply = result => process.stdout.write(JSON.stringify({ id, result }) + '\\n')
  if (method === 'initialize') return reply({ protocolVersion: 'v1', capabilities: ['thread-api'] })
  if (method === 'thread/start') { threads.add(params.threadId); return reply({ threadId: params.threadId }) }
  if (method === 'turn/send') {
    if (params.text === 'crash') return process.exit(42)
    if (!threads.has(params.threadId)) {
      process.stdout.write(JSON.stringify({ id, error: { code: 'unknown_thread', message: 'thread not found: ' + params.threadId } }) + '\\n')
      return
    }
    return reply({ ok: true })
  }
  reply({ ok: true })
})
`)
    chmodSync(executable, 0o700)
    const daemon = new SubprocessDaemonSupervisor({ binaryPath: executable })
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'acc-recovery', daemon })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    try {
      for (const taskId of ['crashed-task', 'idle-task']) {
        await client.call(RunnerV1.RUNNER_METHODS.taskCreate, {
          requestId: `create-${taskId}`,
          taskId,
          worktreePath: tmpRoot,
          permissionMode: 'default',
          offlineApprovalPolicy: 'waitForApproval',
        })
      }
      await expect(client.call(RunnerV1.RUNNER_METHODS.turnSend, {
        requestId: 'turn-crash', taskId: 'crashed-task', text: 'crash',
      })).rejects.toThrow('exited unexpectedly')
      for (const taskId of ['crashed-task', 'idle-task']) {
        const response = await client.call<RunnerV1.RunnerTurnSendResult>(RunnerV1.RUNNER_METHODS.turnSend, {
          requestId: `retry-${taskId}`, taskId, text: 'retry after daemon restart',
        })
        expect(response.ok).toBe(true)
      }
    } finally {
      client.close()
      await server.close()
    }
  })

  it('retains an unconfirmed permission so a failed response can be retried', async () => {
    const daemon = new MockDaemonAdapter()
    let attempts = 0
    daemon.permissionRespondHook = async () => {
      if (++attempts === 1) throw new Error('permission RPC failed before acknowledgement')
    }
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'acc-retry', daemon })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    try {
      await client.call(RunnerV1.RUNNER_METHODS.taskCreate, {
        requestId: 'create', taskId: 'task-retry', worktreePath: tmpRoot,
        permissionMode: 'default', offlineApprovalPolicy: 'waitForApproval',
      })
      daemon.emit('task-retry', { type: 'permission_request', requestId: 'approval', toolUseId: 'tool-use-approval', toolName: 'Bash', input: { command: 'echo test' } })
      const params: RunnerV1.RunnerPermissionRespondParams = { taskId: 'task-retry', requestId: 'approval', decision: 'allow' }
      await expect(client.call<RunnerV1.RunnerPermissionRespondResult>(RunnerV1.RUNNER_METHODS.permissionRespond, params)).rejects.toThrow('permission RPC failed')
      const pending = await client.call<RunnerV1.TaskGetResult>(RunnerV1.RUNNER_METHODS.taskGet, { taskId: 'task-retry' })
      expect(pending.task.state).toBe('awaiting_approval')
      expect(pending.task.pendingPermissions.map(p => p.requestId)).toEqual(['approval'])
      expect(await client.call<RunnerV1.RunnerPermissionRespondResult>(RunnerV1.RUNNER_METHODS.permissionRespond, params)).toEqual({ ok: true })
      expect(attempts).toBe(2)
      const resolved = await client.call<RunnerV1.TaskGetResult>(RunnerV1.RUNNER_METHODS.taskGet, { taskId: 'task-retry' })
      expect(resolved.task.state).toBe('running')
      expect(resolved.task.pendingPermissions).toEqual([])
    } finally { client.close(); await server.close() }
  })

  it('does not list or attach tasks deleted by retention during startup', async () => {
    const journal = new TaskJournal(join(tmpRoot, 'acc-retention'))
    journal.saveState({
      taskId: 'expired', threadId: 'expired', state: 'completed', permissionMode: 'default',
      offlineApprovalPolicy: 'waitForApproval', worktreePath: tmpRoot, lastSeq: 1,
      pendingPermissions: [], createdAt: 1, updatedAt: 1,
    })
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'acc-retention', retentionMs: 1_000, daemon: new MockDaemonAdapter() })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    try {
      expect(await client.call<RunnerV1.TaskListResult>(RunnerV1.RUNNER_METHODS.taskList)).toEqual({ tasks: [] })
      await expect(client.call(RunnerV1.RUNNER_METHODS.taskAttach, { taskId: 'expired' })).rejects.toThrow('task_not_found')
      expect(existsSync(journal.taskDir('expired'))).toBe(false)
    } finally { client.close(); await server.close() }
  })

  it('refuses to replace an existing conversation with an empty thread when its checkpoint is missing', async () => {
    const journal = new TaskJournal(join(tmpRoot, 'acc-missing'))
    journal.saveState({
      taskId: 'missing', threadId: 'missing', state: 'completed', permissionMode: 'default',
      offlineApprovalPolicy: 'waitForApproval', worktreePath: tmpRoot, lastSeq: 1,
      pendingPermissions: [], createdAt: Date.now(), updatedAt: Date.now(),
    })
    const daemon = new MockDaemonAdapter()
    const server = new RunnerServer({ rootDir: tmpRoot, accountKey: 'acc-missing', daemon })
    await server.start()
    const client = new TestRunnerClient()
    await client.connect(server.socketPath)
    try {
      await expect(client.call(RunnerV1.RUNNER_METHODS.turnSend, {
        requestId: 'continue', taskId: 'missing', text: 'continue the previous conversation',
      })).rejects.toThrow('Saved native context is missing')
      expect(daemon.requests).toEqual([])
    } finally { client.close(); await server.close() }
  })

  it('WorkspaceGitManager prepares worktree from bundle + binary diff + tar and collects results', async () => {
    const srcRepo = join(tmpRoot, 'src-repo')
    execFileSync('mkdir', ['-p', srcRepo])
    execFileSync('git', ['init', '-b', 'main'], { cwd: srcRepo })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: srcRepo })
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: srcRepo })
    writeFileSync(join(srcRepo, 'hello.txt'), 'line 1\n')
    execFileSync('git', ['add', 'hello.txt'], { cwd: srcRepo })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: srcRepo })
    const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: srcRepo,
      encoding: 'utf8',
    }).trim()

    // Dirty tracked modification + untracked file
    writeFileSync(join(srcRepo, 'hello.txt'), 'line 1\nline 2 dirty\n')
    const accountDir = join(tmpRoot, 'acc-git')
    const stagingDir = join(accountDir, 'staging', 'task-git-1')
    mkdirSync(stagingDir, { recursive: true })
    const bundlePath = join(stagingDir, 'repo.bundle')
    execFileSync('git', ['bundle', 'create', bundlePath, '--all'], { cwd: srcRepo })
    const patchPath = join(stagingDir, 'working.patch')
    const patchBuf = execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: srcRepo })
    writeFileSync(patchPath, patchBuf)

    const tarBuildDir = join(tmpRoot, 'tar-src')
    execFileSync('mkdir', ['-p', tarBuildDir])
    writeFileSync(join(tarBuildDir, 'untracked.txt'), 'untracked content\n')
    const tarPath = join(stagingDir, 'untracked.tar')
    execFileSync('tar', ['-cf', tarPath, '-C', tarBuildDir, 'untracked.txt'])

    const gitMgr = new WorkspaceGitManager(accountDir)
    const prep = await gitMgr.prepareWorkspace({
      requestId: 'req-prep-1',
      taskId: 'task-git-1',
      repoKey: 'repo-1',
      baseCommit,
      bundlePath,
      bundleSha256: computeFileSha256(bundlePath),
      patchPath,
      patchSha256: computeFileSha256(patchPath),
      untrackedTarPath: tarPath,
      untrackedTarSha256: computeFileSha256(tarPath),
    })

    expect(existsSync(bundlePath)).toBe(false)
    expect(existsSync(patchPath)).toBe(false)
    expect(existsSync(tarPath)).toBe(false)
    expect(existsSync(stagingDir)).toBe(false)
    expect(existsSync(prep.worktreePath)).toBe(true)
    expect(readFileSync(join(prep.worktreePath, 'hello.txt'), 'utf8')).toBe(
      'line 1\nline 2 dirty\n',
    )
    expect(readFileSync(join(prep.worktreePath, 'untracked.txt'), 'utf8')).toBe(
      'untracked content\n',
    )

    // Simulate remote agent making a commit AND leaving a dirty file
    execFileSync('git', ['config', 'user.email', 'agent@example.com'], {
      cwd: prep.worktreePath,
    })
    execFileSync('git', ['config', 'user.name', 'Agent'], { cwd: prep.worktreePath })
    execFileSync('git', ['add', 'hello.txt', 'untracked.txt'], { cwd: prep.worktreePath })
    execFileSync('git', ['commit', '-m', 'agent commit'], { cwd: prep.worktreePath })
    writeFileSync(join(prep.worktreePath, 'hello.txt'), 'line 1\nline 2 dirty\nline 3 dirty\n')

    const collectRes = await gitMgr.collectWorkspace(
      join(tmpRoot, 'collect-out'),
      prep.worktreePath,
      'task-git-1',
      baseCommit,
    )
    expect(collectRes.hasNewCommits).toBe(true)
    expect(collectRes.bundlePath).toBeDefined()
    expect(collectRes.hasDirtyChanges).toBe(true)
    expect(collectRes.patchPath).toBeDefined()
  })
})
