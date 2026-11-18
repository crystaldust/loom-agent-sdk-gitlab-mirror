import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { RunnerV1 } from '@loom/host-protocol'
import { RunnerServer } from '../runnerServer.js'
import { TaskJournal, type PersistedTaskState } from '../taskJournal.js'
import type { RunnerDaemonAdapter } from '../daemonSupervisor.js'

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

class ClosingDaemon implements RunnerDaemonAdapter {
  readonly closing = deferred()
  closeGate: Promise<void> = Promise.resolve()
  async ensureStarted(): Promise<void> {}
  async request<T = unknown>(): Promise<T> { throw new Error('Unexpected daemon request') }
  onEvent(): () => void { return () => {} }
  onExit(): () => void { return () => {} }
  async close(): Promise<void> { this.closing.resolve(); await this.closeGate }
}

async function openSocket(path: string): Promise<Socket> {
  const socket = connect(path)
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })
  return socket
}

function nextLine(socket: Socket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: socket })
    const timer = setTimeout(() => { lines.close(); reject(new Error('Runner response timed out')) }, 2_000)
    lines.once('line', (line) => {
      clearTimeout(timer)
      lines.close()
      resolve(JSON.parse(line))
    })
  })
}

describe('Runner account directory lease', () => {
  let root: string
  const servers: RunnerServer[] = []
  const sockets: Socket[] = []

  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'loom-runner-lease-')) })
  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.destroy()
    for (const server of servers.splice(0)) await server.close()
    rmSync(root, { recursive: true, force: true })
  })

  function server(daemon = new ClosingDaemon(), runnerNamespace: RunnerV1.RunnerNamespace = 'legacy'): RunnerServer {
    const instance = new RunnerServer({ rootDir: root, accountKey: 'account', idleExitMs: 0, daemon, runnerNamespace })
    servers.push(instance)
    return instance
  }

  it.each(['legacy', 'directory-v1'] as const)('constructing a second %s runner cannot recover or prune the active writer journal', async (namespace) => {
    const owner = server(new ClosingDaemon(), namespace)
    await owner.start()
    const journal = new TaskJournal(owner.accountDir)
    const running: PersistedTaskState = {
      taskId: 'task-live', threadId: 'task-live', state: 'running', worktreePath: root,
      permissionMode: 'bypassPermissions', offlineApprovalPolicy: 'bypassPermissions',
      lastSeq: 0, pendingPermissions: [], createdAt: 1, updatedAt: 1,
      runnerNamespace: namespace,
      workspace: { kind: 'remote-directory', remoteCwd: root },
      executionContext: { proxyUrl: 'https://example.test', userId: 'user', adeId: 'ade', workspaceId: 'workspace' },
    }
    journal.saveState(running)
    journal.saveState({ ...running, taskId: 'task-old', threadId: 'task-old', state: 'completed' })
    const livePath = join(journal.taskDir('task-live'), 'state.json')
    const before = readFileSync(livePath, 'utf8')
    const contender = server(new ClosingDaemon(), namespace)
    expect(readFileSync(livePath, 'utf8')).toBe(before)
    expect(existsSync(journal.taskDir('task-old'))).toBe(true)
    await expect(contender.start()).rejects.toThrow()
    expect(readFileSync(livePath, 'utf8')).toBe(before)
    expect(existsSync(journal.taskDir('task-old'))).toBe(true)
  })

  it('simultaneous starts elect one writer and closing the loser preserves its socket', async () => {
    const first = server()
    const second = server()
    writeFileSync(first.socketPath, 'stale socket placeholder')
    const results = await Promise.allSettled([first.start(), second.start()])
    expect(results.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((entry) => entry.status === 'rejected')).toMatchObject({ reason: { code: 'ELOCKED' } })
    const winner = results[0]?.status === 'fulfilled' ? first : second
    const loser = winner === first ? second : first
    await loser.close()
    expect(existsSync(winner.socketPath)).toBe(true)
    const socket = await openSocket(winner.socketPath)
    sockets.push(socket)
    const reply = nextLine(socket)
    socket.write(JSON.stringify({ id: 1, method: RunnerV1.RUNNER_METHODS.hello, params: { protocolVersion: 'v1', accountKey: 'account', clientName: 'lease-test', clientVersion: '1' } }) + '\n')
    expect(await reply).toMatchObject({ id: 1, result: { accountKey: 'account' } })
  })

  it('keeps ownership and rejects new requests until daemon cleanup has finished', async () => {
    const daemon = new ClosingDaemon()
    const gate = deferred()
    daemon.closeGate = gate.promise
    const owner = server(daemon)
    await owner.start()
    const closing = owner.close()
    await daemon.closing.promise
    try {
      const socket = await openSocket(owner.socketPath)
      sockets.push(socket)
      const reply = nextLine(socket)
      socket.write(JSON.stringify({ id: 3, method: RunnerV1.RUNNER_METHODS.taskList, params: {} }) + '\n')
      expect(await reply).toMatchObject({ id: 3, error: { code: 'runner_closed' } })
      await expect(server().start()).rejects.toThrow()
      expect(existsSync(owner.socketPath)).toBe(true)
    } finally {
      gate.resolve()
      await closing
    }
    expect(existsSync(owner.socketPath)).toBe(false)
    await server().start()
  })

  it('refuses to take over a live PID even when its socket is missing', async () => {
    const instance = server()
    writeFileSync(instance.pidPath, `${process.pid}\n`)
    await expect(instance.start()).rejects.toThrow(/alive|running|active/i)
    expect(readFileSync(instance.pidPath, 'utf8')).toBe(`${process.pid}\n`)
  })

  it('rejects null and array JSON envelopes while keeping the connection usable', async () => {
    const instance = server()
    await instance.start()
    const socket = await openSocket(instance.socketPath)
    sockets.push(socket)
    for (const value of [null, []]) {
      const reply = nextLine(socket)
      socket.write(JSON.stringify(value) + '\n')
      expect(await reply).toMatchObject({ error: { code: 'invalid_request' } })
    }
    const reply = nextLine(socket)
    socket.write(JSON.stringify({ id: 4, method: RunnerV1.RUNNER_METHODS.hello, params: { protocolVersion: 'v1', accountKey: 'account', clientName: 'lease-test', clientVersion: '1' } }) + '\n')
    expect(await reply).toMatchObject({ id: 4, result: { accountKey: 'account' } })
  })
})
