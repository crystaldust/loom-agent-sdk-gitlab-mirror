import { afterEach, describe, expect, it } from 'bun:test'
import { IntegrationGatewayRuntime } from '../IntegrationGatewayRuntime.js'
import { ADE_INTEGRATION_CAPABILITIES_KEY } from '../protocol.js'

type Frame = { id?: number; method?: string; params?: Record<string, any> }
type Connection = { frames: Frame[]; sessionId?: string }

function expectChildLifecycle(connection: Connection, sessionId: string): void {
  const [, initialize, prompt, close, remove] = connection.frames
  expect(connection.frames.map(frame => frame.method)).toEqual([
    'session/new',
    'initialize',
    'session/prompt',
    'session/close',
    'session/delete',
  ])
  expect(initialize!.params!._meta).toEqual(expect.objectContaining({ sessionId }))
  expect(prompt!.params!.sessionId).toBe(sessionId)
  expect(close!.params!.sessionId).toBe(sessionId)
  expect(remove!.params!.sessionId).toBe(sessionId)
}

const ENV_KEYS = [
  'LOOM_ACP_SUBSESSION_ENDPOINT',
  'LOOM_SUBSESSION_CREATE_MODE',
  'LOOM_WORKSPACE_ID',
  'ICODE_USER_ID',
  'ICODE_ADE_ID',
  'LOOM_ADE_ROLE',
  'LOOM_PROJECT_ID',
  'LOOM_API_CUSTOM_HEADERS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
] as const

const savedEnv = new Map<string, string | undefined>()

function configureEnv(endpoint: string): void {
  for (const key of ENV_KEYS) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
  }
  process.env.LOOM_ACP_SUBSESSION_ENDPOINT = endpoint
  process.env.LOOM_SUBSESSION_CREATE_MODE = 'acp'
  process.env.LOOM_WORKSPACE_ID = 'workspace-e2e'
  process.env.ICODE_USER_ID = 'user-e2e'
  process.env.ICODE_ADE_ID = 'ade-e2e'
  process.env.LOOM_ADE_ROLE = 'Operator'
  process.env.LOOM_PROJECT_ID = 'project-e2e'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer e2e-token'
  process.env.NO_PROXY = '127.0.0.1,localhost'
  delete process.env.HTTP_PROXY
  delete process.env.HTTPS_PROXY
  delete process.env.ALL_PROXY
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error('condition not reached')
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
})

describe('IntegrationSubsessionLifecycle production WebSocket E2E', () => {
  it('catalog only bootstraps while two calls use independent child sockets and fully teardown', async () => {
    const connections: Connection[] = []
    let activeConnections = 0
    let childNumber = 0
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        const connection: Connection = { frames: [] }
        if (srv.upgrade(req, { data: connection })) return
        return new Response('websocket required', { status: 400 })
      },
      websocket: {
        open(ws) {
          activeConnections += 1
          connections.push(ws.data as Connection)
        },
        close() {
          activeConnections -= 1
        },
        message(ws, raw) {
          const connection = ws.data as Connection
          const frame = JSON.parse(String(raw)) as Frame
          connection.frames.push(frame)
          const reply = (result: unknown) => ws.send(JSON.stringify({
            jsonrpc: '2.0',
            id: frame.id,
            result,
          }))
          if (frame.method === 'session/new') {
            connection.sessionId = connections[0] === connection
              ? 'catalog-1'
              : `child-${++childNumber}`
            reply({ sessionId: connection.sessionId })
          } else if (frame.method === 'initialize') {
            reply({
              protocolVersion: 2,
              agentCapabilities: {
                [ADE_INTEGRATION_CAPABILITIES_KEY]: [{
                  name: 'gitlab-subagent',
                  summary: 'GitLab tasks',
                  description: 'Delegate GitLab tasks to the remote agent',
                }],
              },
            })
          } else if (frame.method === 'session/prompt') {
            ws.send(JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: connection.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  messageId: 'e2e-message',
                  content: { type: 'text', text: `${connection.sessionId}-result` },
                },
              },
            }))
            reply({ stopReason: 'end_turn' })
          } else if (frame.method === 'session/close' || frame.method === 'session/delete') {
            reply({})
          }
        },
      },
    })
    configureEnv(`ws://127.0.0.1:${server.port}/acp/connect`)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)

    try {
      const runtime = await IntegrationGatewayRuntime.create({
        bootstrapTimeoutMs: 1_000,
      })
      const tool = runtime.getIntegrationTools([])[0]!
      const first = await tool.call(
        { task: 'create an issue' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
      )
      const second = await tool.call(
        { task: 'comment on an MR' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
      )
      await runtime.dispose()

      const [catalog, childOne, childTwo] = connections
      expect(connections).toHaveLength(3)
      expect(first).toEqual({
        data: { content: 'child-1-result', stopReason: 'end_turn', truncated: false },
      })
      expect(second).toEqual({
        data: { content: 'child-2-result', stopReason: 'end_turn', truncated: false },
      })
      expect(catalog!.frames.map(frame => frame.method)).toEqual([
        'session/new',
        'initialize',
        'session/close',
      ])
      expect(catalog!.frames.some(frame => frame.method === 'session/prompt')).toBe(false)
      expect(catalog!.frames.some(frame => frame.method === 'session/delete')).toBe(false)
      expect(catalog!.frames[1]!.params!._meta).toEqual(expect.objectContaining({
        sessionId: 'catalog-1',
      }))
      expect(catalog!.frames[2]!.params!.sessionId).toBe('catalog-1')
      expectChildLifecycle(childOne!, 'child-1')
      expectChildLifecycle(childTwo!, 'child-2')
      await waitFor(() => activeConnections === 0)
      expect(activeConnections).toBe(0)
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      server.stop(true)
    }
  })
})
