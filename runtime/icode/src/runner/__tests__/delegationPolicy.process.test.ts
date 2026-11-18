import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { RunnerV1 } from '@loom/host-protocol'
import { RunnerServer } from '../runnerServer.js'
import { SubprocessDaemonSupervisor } from '../daemonSupervisor.js'

class RpcClient {
  private socket?: Socket
  private nextId = 1
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  async connect(path: string): Promise<void> {
    const socket = connect(path)
    this.socket = socket
    createInterface({ input: socket }).on('line', line => {
      const value: unknown = JSON.parse(line)
      if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'number') return
      const entry = this.pending.get(value.id)
      if (!entry) return
      this.pending.delete(value.id)
      if ('error' in value) entry.reject(new Error(JSON.stringify(value.error)))
      else if ('result' in value) entry.resolve(value.result)
    })
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  }
  call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket?.write(JSON.stringify({ id, method, params }) + '\n')
    })
  }
  close(): void { this.socket?.destroy() }
}

describe.skipIf(process.platform === 'win32')('Runner policy over real socket and daemon NDJSON', () => {
  let root: string
  let binary: string
  let audit: string
  const servers: RunnerServer[] = []
  const clients: RpcClient[] = []
  beforeEach(() => {
    // macOS sockaddr_un paths are short; its default temporary directory already uses most of the limit.
    root = realpathSync(mkdtempSync('/tmp/loom-policy-'))
    binary = join(root, 'daemon.ts')
    audit = join(root, 'daemon.ndjson')
    const dispatch = fileURLToPath(new URL('../../cli/appServerDaemon.ts', import.meta.url))
    const io = fileURLToPath(new URL('../../cli/appServerDaemonIO.ts', import.meta.url))
    const settings = fileURLToPath(new URL('../../utils/settings/settingsCache.ts', import.meta.url))
    writeFileSync(binary, `#!${process.execPath}
import { appendFileSync, writeFileSync } from 'node:fs'
import { runAppServerDispatch } from ${JSON.stringify(dispatch)}
import { createStdioDaemonIO } from ${JSON.stringify(io)}
import { setSessionSettingsCache } from ${JSON.stringify(settings)}
setSessionSettingsCache({ settings: process.env.FIXTURE_KERNEL_OFF === '1' ? { integrationSubsessionDelegation: false } : {}, errors: [] })
const audit = process.env.FIXTURE_POLICY_AUDIT
const recovery = new Map()
appendFileSync(audit, JSON.stringify({ type: 'pid', pid: process.pid }) + '\\n')
await runAppServerDispatch(createStdioDaemonIO(), async function* ({ threadId }) {
  appendFileSync(audit, JSON.stringify({ type: 'turn', threadId }) + '\\n')
  const file = recovery.get(threadId)
  if (file) writeFileSync(file, JSON.stringify({ threadId, checkpoint: true }))
  yield { type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1 }
}, {
  onSetRecoveryFile: (threadId, file) => { recovery.set(threadId, file); return false },
  onSetIntegrationDelegationPolicy: (threadId, policy) => appendFileSync(audit, JSON.stringify({ type: 'policy', threadId, policy }) + '\\n'),
})
`, { mode: 0o700 })
  })
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close()
    for (const server of servers.splice(0)) await server.close()
    if (existsSync(audit)) {
      for (const line of readFileSync(audit, 'utf8').trim().split('\n')) {
        const item = JSON.parse(line)
        if (item.type === 'pid') expect(() => process.kill(item.pid, 0)).toThrow()
      }
    }
    rmSync(root, { recursive: true, force: true })
  })

  async function start(namespace: 'directory-v1' | 'legacy', kernelOff = false) {
    const env = { FIXTURE_POLICY_AUDIT: audit, FIXTURE_KERNEL_OFF: kernelOff ? '1' : '0' }
    const server = new RunnerServer({
      rootDir: join(root, 'managed', namespace), accountKey: 'policy-account', runnerNamespace: namespace,
      daemon: new SubprocessDaemonSupervisor({ binaryPath: binary, initialEnv: env }),
      createDaemon: taskEnv => new SubprocessDaemonSupervisor({ binaryPath: binary, initialEnv: { ...taskEnv, ...env } }),
    })
    servers.push(server)
    await server.start()
    const client = new RpcClient()
    clients.push(client)
    await client.connect(server.socketPath)
    const hello = RunnerV1.RunnerHelloResultSchema.parse(await client.call('runner.hello', { protocolVersion: 'v1', accountKey: 'policy-account', clientName: 'fixture', clientVersion: '1' }))
    expect(hello.capabilities).toContain('integration-delegation-policy-v1')
    await client.call('auth.update', { env: { LOOM_API_AUTH_TOKEN: 'fixture-only' } })
    return { server, client }
  }

  it('keeps directory requested policy across idle configure/restart and returns actual kernel effective state', async () => {
    const { server, client } = await start('directory-v1')
    const cwd = join(root, 'workspace')
    mkdirSync(cwd)
    const executionContext = { proxyUrl: '', userId: 'fixture-user', adeId: 'fixture-ade', workspaceId: 'fixture-workspace', integrationSubsessionDelegation: false }
    await client.call('task.create', { requestId: 'create', taskId: 'directory-policy', workspace: { kind: 'remote-directory', remoteCwd: cwd }, executionContext })
    await client.call('turn.send', { requestId: 'turn-off', taskId: 'directory-policy', text: 'fixture' })
    const off = RunnerV1.TaskGetResultSchema.parse(await client.call('task.get', { taskId: 'directory-policy' }))
    expect(off.task.integrationDelegationPolicy).toMatchObject({ requested: false, effective: false, policyVersion: 1, source: 'session_policy' })
    expect(JSON.parse(readFileSync(join(server.journal.taskDir('directory-policy'), 'state.json'), 'utf8')).executionContext.integrationSubsessionDelegation).toBe(false)
    const { integrationSubsessionDelegation: _removed, ...inherit } = executionContext
    const configured = RunnerV1.TaskConfigureResultSchema.parse(await client.call('task.configure', { requestId: 'configure', taskId: 'directory-policy', executionContext: inherit }))
    expect(configured.task.integrationDelegationPolicy).toBeUndefined()
    await client.call('turn.send', { requestId: 'turn-inherit', taskId: 'directory-policy', text: 'fixture' })
    const inherited = RunnerV1.TaskGetResultSchema.parse(await client.call('task.get', { taskId: 'directory-policy' }))
    expect(inherited.task.integrationDelegationPolicy).toEqual({ effective: true, policyVersion: 1, source: 'default' })
  }, 20_000)

  it('forwards legacy cloud policy and cannot loosen the real daemon kernel restriction', async () => {
    const { client } = await start('legacy', true)
    const cwd = join(root, 'cloud-worktree')
    mkdirSync(cwd)
    const created = RunnerV1.TaskCreateResultSchema.parse(await client.call('task.create', { requestId: 'create', taskId: 'cloud-policy', worktreePath: cwd, integrationSubsessionDelegation: true }))
    expect(created.task.integrationSubsessionDelegation).toBe(true)
    expect(created.task.integrationDelegationPolicy).toEqual({ policyVersion: 1, requested: true, effective: false, source: 'kernel_setting' })
    await client.call('turn.send', { requestId: 'cloud-turn', taskId: 'cloud-policy', text: 'fixture' })
    const auditText = readFileSync(audit, 'utf8')
    expect(auditText).toContain('"type":"turn","threadId":"cloud-policy"')
  }, 20_000)
})
