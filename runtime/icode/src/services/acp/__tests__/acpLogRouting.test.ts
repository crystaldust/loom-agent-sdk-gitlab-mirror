import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearThreadSessionId,
  currentThreadId,
  runInThread,
  setThreadSessionId,
} from '../../../bootstrap/threadContext.js'
import { clearSessionDate, flushSessionLog } from '../../../sessionLogger.js'
import {
  runAcpSubsession,
  type AcpSocketEvents,
  type AcpSocketFactory,
} from '../../../tools/AdeSubsessionTool/acpClient.js'
import { IntegrationGatewaySession } from '../../integrations/IntegrationGatewaySession.js'

const IDENTITY = { user_id: 'u', ade_id: 'a', workspace_id: 'w', ade_role: 'Operator', project_id: 'p' }
const THREAD_A = 'acp-routing-thread-a'
const THREAD_B = 'acp-routing-thread-b'
const HOST_A = 'acp-routing-host-a'
const HOST_B = 'acp-routing-host-b'

let directory: string
let previousEnv: { dir?: string; loom?: string; icode?: string }

beforeEach(() => {
  previousEnv = {
    dir: process.env.LOOM_CONFIG_DIR,
    loom: process.env.LOOM_SESSION_ID,
    icode: process.env.ICODE_SESSION_ID,
  }
  directory = mkdtempSync(join(tmpdir(), 'acp-log-routing-'))
  process.env.LOOM_CONFIG_DIR = directory
  delete process.env.LOOM_SESSION_ID
  delete process.env.ICODE_SESSION_ID
  setThreadSessionId(THREAD_A, HOST_A)
  setThreadSessionId(THREAD_B, HOST_B)
})

afterEach(async () => {
  await flushSessionLog()
  for (const [key, value] of [
    ['LOOM_CONFIG_DIR', previousEnv.dir],
    ['LOOM_SESSION_ID', previousEnv.loom],
    ['ICODE_SESSION_ID', previousEnv.icode],
  ]) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  clearThreadSessionId(THREAD_A)
  clearThreadSessionId(THREAD_B)
  clearSessionDate(HOST_A)
  clearSessionDate(HOST_B)
  rmSync(directory, { recursive: true, force: true })
})

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function readOwnedLog(): Promise<string> {
  await flushSessionLog()
  const root = join(directory, 'logs', 'sessions')
  const files = readdirSync(root, { recursive: true }).filter((entry) => String(entry).endsWith('.jsonl'))
  expect(files).toHaveLength(1)
  expect(String(files[0]).endsWith(`${HOST_A}.jsonl`)).toBe(true)
  const file = join(root, String(files[0]))
  expect(existsSync(file)).toBe(true)
  const text = readFileSync(file, 'utf8')
  for (const line of text.trim().split('\n')) expect(JSON.parse(line).sessionId).toBe(HOST_A)
  return text
}

describe('ACP log routing across socket callbacks and thread teardown', () => {
  test('native Bun WebSocket close retains the host after its thread mapping is removed', async () => {
    let remote: ServerWebSocket<undefined> | undefined
    let callbackThread: string | undefined = 'not-called'
    const disconnected = deferred()
    const server = Bun.serve<undefined>({
      port: 0,
      fetch(request, host) { host.upgrade(request) },
      websocket: {
        open(socket) { remote = socket },
        message(socket, data) {
          const frame = JSON.parse(String(data))
          const result = frame.method === 'session/new'
            ? { sessionId: 'remote-gateway' }
            : { protocolVersion: 2, agentCapabilities: {} }
          socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
        },
      },
    })
    const session = new IntegrationGatewaySession({
      endpoint: `ws://127.0.0.1:${server.port}`,
      identity: IDENTITY,
      heartbeatIntervalMs: 0,
      onDisconnected() {
        callbackThread = currentThreadId()
        disconnected.resolve()
      },
    })
    try {
      await runInThread({ threadId: THREAD_A }, () => session.start())
      clearThreadSessionId(THREAD_A)
      expect(remote).toBeDefined()
      remote?.close(1011, 'upstream failure')
      await disconnected.promise
      expect(callbackThread).toBeUndefined()
      const log = await readOwnedLog()
      expect(log).toContain('integration_gateway_ready')
      expect(log).toContain('integration_gateway_disconnected')
    } finally {
      server.stop(true)
      await session.dispose()
    }
  })

  test.each(['gateway', 'subsession'] as const)('%s RPC errors cannot inherit a different thread after teardown', async (kind) => {
    const sent = deferred()
    let events: AcpSocketEvents | undefined
    let rpcId: number | undefined
    const factory: AcpSocketFactory = async (_url, handlers) => {
      events = handlers
      return {
        send(data) {
          const frame = JSON.parse(data)
          rpcId = frame.id
          sent.resolve()
        },
        close() {},
      }
    }
    const running = runInThread({ threadId: THREAD_A }, () => {
      if (kind === 'gateway') {
        return new IntegrationGatewaySession({
          endpoint: 'wss://gateway.example/acp', identity: IDENTITY,
          socketFactory: factory, heartbeatIntervalMs: 0,
        }).start()
      }
      return runAcpSubsession({
        factory, endpoint: 'wss://gateway.example/acp', identity: IDENTITY,
        prompt: 'test', processMode: 'default', createViaSessionNew: true,
        signal: new AbortController().signal, connectTimeoutMs: 1000,
        idleTimeoutMs: 1000, absoluteTimeoutMs: 2000, heartbeatIntervalMs: 0, budgetChars: 100,
      })
    })
    const completed = running.catch(() => undefined)
    await sent.promise
    clearThreadSessionId(THREAD_A)
    runInThread({ threadId: THREAD_B }, () => events?.onMessage(JSON.stringify({
      jsonrpc: '2.0', id: rpcId, error: { code: -32603, message: 'upstream rejected request' },
    })))
    await completed
    const log = await readOwnedLog()
    expect(log).toContain('acp_rpc_request_end')
    expect(log).toContain('upstream rejected request')
  })

  test('heartbeat failure and disposal retain the start host after thread teardown', async () => {
    const disconnected = deferred()
    let failHeartbeat = false
    const factory: AcpSocketFactory = async (_url, handlers) => ({
      send(data) {
        const frame = JSON.parse(data)
        if (frame.type === 'heartbeat') {
          if (failHeartbeat) throw new Error('heartbeat transport failed')
          return
        }
        const result = frame.method === 'session/new'
          ? { sessionId: 'remote-gateway' }
          : frame.method === 'initialize' ? { protocolVersion: 2, agentCapabilities: {} } : {}
        queueMicrotask(() => handlers.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })))
      },
      close() {},
    })
    const session = new IntegrationGatewaySession({
      endpoint: 'wss://gateway.example/acp', identity: IDENTITY,
      socketFactory: factory, heartbeatIntervalMs: 1, onDisconnected: disconnected.resolve,
    })
    const disposingSession = new IntegrationGatewaySession({
      endpoint: 'wss://gateway.example/acp', identity: IDENTITY,
      socketFactory: factory, heartbeatIntervalMs: 0,
    })
    try {
      await runInThread({ threadId: THREAD_A }, () => Promise.all([session.start(), disposingSession.start()]))
      clearThreadSessionId(THREAD_A)
      failHeartbeat = true
      await runInThread({ threadId: THREAD_B }, () => disposingSession.dispose())
      await disconnected.promise
      const log = await readOwnedLog()
      expect(log).toContain('heartbeat transport failed')
      expect(log).toContain('integration_gateway_disposed')
    } finally {
      await Promise.all([session.dispose(), disposingSession.dispose()])
    }
  })
})
