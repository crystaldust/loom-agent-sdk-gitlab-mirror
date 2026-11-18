import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import type { Tool, Tools } from '../Tool.js'
import type {
  AcpSocketEvents,
  AcpSocketFactory,
} from '../tools/AdeSubsessionTool/acpClient.js'
import * as queryEngineModule from '../QueryEngine.js'
import * as modelModule from '../utils/model/model.js'
import { resolveIntegrationDelegationPolicy } from '../services/integrations/delegationPolicy.js'
import { ADE_INTEGRATION_CAPABILITIES_KEY } from '../services/integrations/protocol.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from '../tools/ExternalCapabilitySearchTool/constants.js'
import { ExternalCapabilitySearchTool } from '../tools/ExternalCapabilitySearchTool/ExternalCapabilitySearchTool.js'
import {
  createProductionTurnRunner,
  type DaemonRuntime,
} from './appServerTurnRunner.js'

type Frame = Record<string, any>

class ThreadGatewayServer {
  readonly sent: Frame[] = []
  readonly methodsBySession = new Map<string, string[]>()
  activeSockets = 0
  closeCalls = 0
  private connectionCount = 0
  private childNumber = 0
  supportsDelegation = false

  constructor(
    readonly sessionId: string,
    readonly description: string,
    readonly capabilities?: Array<{ name: string; summary: string; description: string }>,
  ) {}

  connect(events: AcpSocketEvents) {
    this.activeSockets += 1
    this.connectionCount += 1
    let activeSessionId = ''
    return {
      send: (data: string) => {
        const frame = JSON.parse(data) as Frame
        this.sent.push(frame)
        if (frame.method === 'session/new') {
          activeSessionId = this.connectionCount === 1
            ? this.sessionId
            : `${this.sessionId}-child-${++this.childNumber}`
          this.methodsBySession.set(activeSessionId, ['session/new'])
          this.reply(events, frame, { sessionId: activeSessionId })
        } else if (frame.method === 'initialize') {
          this.methodsBySession.get(activeSessionId)?.push(frame.method)
          this.reply(events, frame, {
            protocolVersion: 2,
            agentCapabilities: {
              ...(this.supportsDelegation ? {
                '_aicoda.tech/subagentCapabilities': [{ name: 'gitlab-subagent' }],
                '_aicoda.tech/integrationSubsession': { delegationPolicyVersion: 1 },
              } : {}),
              [ADE_INTEGRATION_CAPABILITIES_KEY]: this.capabilities ?? [
                {
                  name: 'enterprise-task',
                  summary: '处理企业任务',
                  description: this.description,
                },
              ],
            },
          })
        } else if (frame.method === 'session/update') {
          this.reply(events, frame, {})
        } else if (frame.method === 'session/prompt') {
          this.methodsBySession.get(activeSessionId)?.push(frame.method)
          this.reply(events, frame, { stopReason: 'end_turn' })
        } else if (frame.method === 'session/close' || frame.method === 'session/delete') {
          this.methodsBySession.get(activeSessionId)?.push(frame.method)
          this.reply(events, frame, {})
        }
      },
      close: () => {
        this.closeCalls += 1
        this.activeSockets -= 1
        queueMicrotask(() => events.onClose(1000))
      },
    }
  }

  private reply(events: AcpSocketEvents, frame: Frame, result: unknown): void {
    queueMicrotask(() =>
      events.onMessage(
        JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }),
      ),
    )
  }
}

const sharedMcpTool = {
  name: 'mcp__shared__read',
  isMcp: true,
  async prompt() {
    return 'shared MCP read'
  },
} as Tool

function makeRuntime(mcpTools: Tools = [sharedMcpTool]): DaemonRuntime {
  return {
    commands: [] as never,
    baseTools: [
      {
        name: 'core-tool',
        async prompt() {
          return 'core tool'
        },
      } as Tool,
      ExternalCapabilitySearchTool,
    ],
    agents: [] as never,
    toolPermissionContext: {
      mode: 'default',
      alwaysAllowRules: {},
      alwaysDenyRules: {},
      alwaysAskRules: {},
      additionalWorkingDirectories: new Map(),
      isBypassPermissionsModeAvailable: false,
    } as never,
    mcp: { clients: [], tools: mcpTools, commands: [] } as never,
    bootstrapCwd: process.cwd(),
  }
}

const ENV_KEYS = [
  'LOOM_ACP_SUBSESSION_ENDPOINT',
  'LOOM_WORKSPACE_ID',
  'ICODE_USER_ID',
  'ICODE_ADE_ID',
  'LOOM_ADE_ROLE',
  'LOOM_PROJECT_ID',
  'LOOM_SUBSESSION_CREATE_MODE',
  'LOOM_API_CUSTOM_HEADERS',
] as const
const originalEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key])
  process.env.LOOM_ACP_SUBSESSION_ENDPOINT = 'wss://gateway.example/acp/connect'
  process.env.LOOM_WORKSPACE_ID = 'workspace-1'
  process.env.ICODE_USER_ID = 'user-1'
  process.env.ICODE_ADE_ID = 'ade-1'
  process.env.LOOM_ADE_ROLE = 'Operator'
  process.env.LOOM_PROJECT_ID = 'project-1'
  process.env.LOOM_SUBSESSION_CREATE_MODE = 'acp'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer test-token'
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
})

async function drainTurn(
  runner: ReturnType<typeof createProductionTurnRunner>,
  threadId: string,
  text: string,
  abortController = new AbortController(),
): Promise<void> {
  for await (const _event of runner.runTurn({
    threadId,
    text,
    abortController,
  } as never)) {
    // drain
  }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error('condition not reached')
}

describe('app-server per-thread IntegrationGatewayRuntime', () => {
  it('keeps a disabled thread policy out of another thread and forgets it when the thread is disposed', async () => {
    const capabilities = [{ name: 'gitlab-subagent', summary: 'GitLab query', description: 'Query GitLab' }]
    const server = new ThreadGatewayServer('policy-session', 'policy', capabilities)
    server.supportsDelegation = true
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* (options: Record<string, unknown>) {
      const tool = (options.tools as Tools).find(candidate => candidate.name === 'gitlab-subagent')
      if (!tool) throw new Error('Integration tool missing')
      await tool.call({ task: 'Read project metadata' }, { abortController: new AbortController() } as never, undefined as never, undefined as never)
    }) as never)
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockImplementation((() => 'claude-sonnet-5') as never)
    const runner = createProductionTurnRunner(makeRuntime(), () => {}, {
      integrationRuntimeOptions: { socketFactory: async (_url, events) => server.connect(events), bootstrapTimeoutMs: 200 },
    })
    try {
      runner.setIntegrationDelegationPolicy('off-thread', resolveIntegrationDelegationPolicy(undefined, false))
      await runner.seedInitialMessages('off-thread', [])
      await drainTurn(runner, 'off-thread', 'off')
      expect(server.sent.filter(frame => frame.method === 'session/update')).toHaveLength(0)
      runner.setIntegrationDelegationPolicy('other-thread', resolveIntegrationDelegationPolicy(undefined, undefined))
      await runner.seedInitialMessages('other-thread', [])
      await drainTurn(runner, 'other-thread', 'on')
      expect(server.sent.filter(frame => frame.method === 'session/update')).toHaveLength(1)
      expect(() => runner.setIntegrationDelegationPolicy('off-thread', resolveIntegrationDelegationPolicy(undefined, true))).toThrow('before thread initialization')
      await runner.disposeThread('off-thread')
      await runner.seedInitialMessages('off-thread', [])
      await drainTurn(runner, 'off-thread', 'inherited')
      expect(server.sent.filter(frame => frame.method === 'session/update')).toHaveLength(2)
    } finally {
      askSpy.mockRestore()
      modelSpy.mockRestore()
      await runner.disposeThread('off-thread')
      await runner.disposeThread('other-thread')
    }
  })

  it('空 history seed 只启动 integration，不在串行 thread/start 路径等待 bootstrap', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {}, {
      integrationRuntimeOptions: {
        localProvider: {
          listCapabilities: () => new Promise(() => {}),
        },
        bootstrapTimeoutMs: 250,
      },
    })
    const startedAt = Date.now()

    await runner.seedInitialMessages('thread-timeout', [])

    expect(Date.now() - startedAt).toBeLessThan(100)
    await runner.disposeThread('thread-timeout')
  })

  it('首轮等待 integration 时响应 turn abort，不让 thread/stop 等满 bootstrap 预算', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {}, {
      integrationRuntimeOptions: {
        localProvider: {
          listCapabilities: () => new Promise(() => {}),
        },
        bootstrapTimeoutMs: 250,
      },
    })
    const abortController = new AbortController()
    const turn = drainTurn(runner, 'thread-abort-bootstrap', 'wait', abortController)

    abortController.abort()
    const settledWithinControlBudget = await Promise.race([
      turn.then(() => true, () => true),
      new Promise<false>(resolve => setTimeout(() => resolve(false), 100)),
    ])
    await runner.disposeThread('thread-abort-bootstrap')
    await turn.catch(() => {})

    expect(settledWithinControlBudget).toBe(true)
  })

  it('两个 thread 隔离 session/schema/socket/stop，MCP 仍共享', async () => {
    const capabilitiesA = [
      {
        name: 'gitlab-subagent',
        summary: 'GitLab issue query',
        description: 'GitLab issue query for thread A',
      },
    ]
    const capabilitiesB = [
      {
        name: 'gitlab-subagent',
        summary: 'GitLab issue query',
        description: 'GitLab issue query for thread B',
      },
    ]
    const serverA = new ThreadGatewayServer(
      'integration-session-a',
      'thread-a-description',
      capabilitiesA,
    )
    const serverB = new ThreadGatewayServer(
      'integration-session-b',
      'thread-b-description',
      capabilitiesB,
    )
    const servers = [serverA, serverB, serverA, serverB, serverB]
    let connectionIndex = 0
    const socketFactory: AcpSocketFactory = async (_url, events) => {
      const server = servers[connectionIndex++]
      if (!server) throw new Error('unexpected integration socket')
      return server.connect(events)
    }
    const captured = new Map<string, Tools>()
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation(
      (async function* (options: Record<string, unknown>) {
        const prompt = options.prompt as string
        const tools = options.tools as Tools
        captured.set(prompt, tools)
        const integration = tools.find(tool => tool.name === 'gitlab-subagent')
        if (prompt.startsWith('invoke')) {
          await integration!.call(
            { task: prompt },
            { abortController: new AbortController() } as never,
            undefined as never,
            undefined as never,
          )
        }
      }) as never,
    )
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockImplementation(
      (() => 'claude-sonnet-5') as never,
    )
    const runner = createProductionTurnRunner(makeRuntime(), () => {}, {
      integrationRuntimeOptions: {
        socketFactory,
        bootstrapTimeoutMs: 200,
      },
    })

    try {
      // thread/start 即使无 initialMessages，也通过空 seed 建 runtime 并等 ready。
      await runner.seedInitialMessages('thread-a', [])
      await runner.seedInitialMessages('thread-b', [])
      expect(connectionIndex).toBe(2)

      await drainTurn(runner, 'thread-a', 'invoke-a')
      await drainTurn(runner, 'thread-b', 'invoke-b')
      const toolsA = captured.get('invoke-a')!
      const toolsB = captured.get('invoke-b')!
      const integrationA = toolsA.find(tool => tool.name === 'gitlab-subagent')!
      const integrationB = toolsB.find(tool => tool.name === 'gitlab-subagent')!
      expect(await integrationA.prompt({} as never)).toBe(
        'GitLab issue query for thread A',
      )
      expect(await integrationB.prompt({} as never)).toBe(
        'GitLab issue query for thread B',
      )
      expect(integrationA.definitionCacheKey).not.toBe(
        integrationB.definitionCacheKey,
      )
      expect(toolsA.find(tool => tool.name === sharedMcpTool.name)).toBe(
        sharedMcpTool,
      )
      expect(toolsB.find(tool => tool.name === sharedMcpTool.name)).toBe(
        sharedMcpTool,
      )
      const toolNames = toolsA.map(tool => tool.name)
      expect(toolNames).toContain(EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME)
      expect(toolNames).toContain('gitlab-subagent')
      const discovered = await ExternalCapabilitySearchTool.call(
        {
          provider: 'GitLab',
          capability: 'issue read',
          access: 'read',
          authorization: 'required',
        },
        { options: { tools: toolsA } } as never,
        undefined as never,
        undefined as never,
      )
      expect(discovered.data.toolSearchQuery).toBe('select:gitlab-subagent')
      expect(discovered.data.matches).toMatchObject([
        { toolName: 'gitlab-subagent', source: 'integration' },
      ])
      expect(serverA.methodsBySession.get('integration-session-a')).toEqual([
        'session/new',
        'initialize',
      ])
      expect(serverB.methodsBySession.get('integration-session-b')).toEqual([
        'session/new',
        'initialize',
      ])
      expect(serverA.methodsBySession.get('integration-session-a-child-1')).toEqual([
        'session/new',
        'initialize',
        'session/prompt',
        'session/close',
        'session/delete',
      ])
      expect(serverB.methodsBySession.get('integration-session-b-child-1')).toEqual([
        'session/new',
        'initialize',
        'session/prompt',
        'session/close',
        'session/delete',
      ])

      await runner.disposeThread('thread-a')
      await waitFor(() => serverA.activeSockets === 0)
      expect(serverB.activeSockets).toBe(1)

      await drainTurn(runner, 'thread-b', 'invoke-b-again')
      expect(
        serverB.methodsBySession.get('integration-session-b-child-2'),
      ).toEqual([
        'session/new',
        'initialize',
        'session/prompt',
        'session/close',
        'session/delete',
      ])
      expect(serverB.activeSockets).toBe(1)
    } finally {
      await Promise.all([
        runner.disposeThread('thread-a'),
        runner.disposeThread('thread-b'),
      ])
      await waitFor(() => serverB.activeSockets === 0)
      askSpy.mockRestore()
      modelSpy.mockRestore()
    }
  })

  it('无前缀 MCP 冲突时只调用 MCP，远端会话保留给其他 IntegrationTool', async () => {
    const server = new ThreadGatewayServer('integration-session', 'remote collision', [
      { name: 'enterprise-task', summary: '远端冲突能力', description: 'remote collision description' },
      { name: 'other-task', summary: '远端保留能力', description: 'other remote description' },
    ])
    let mcpCalls = 0
    const mcp = {
      name: 'enterprise-task',
      isMcp: true,
      async call() {
        mcpCalls += 1
        return { data: { content: 'mcp result' } }
      },
    } as Tool
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation(
      (async function* (options: Record<string, unknown>) {
        const tools = options.tools as Tools
        if (options.prompt === 'invoke-mcp') {
          await tools.find(tool => tool.name === 'enterprise-task')!.call(
            { task: 'invoke-mcp' },
            { abortController: new AbortController() } as never,
            undefined as never,
            undefined as never,
          )
        }
        if (options.prompt === 'invoke-remote') {
          await tools.find(tool => tool.name === 'other-task')!.call(
            { task: 'invoke-remote' },
            { abortController: new AbortController() } as never,
            undefined as never,
            undefined as never,
          )
        }
      }) as never,
    )
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockImplementation(
      (() => 'claude-sonnet-5') as never,
    )
    const runner = createProductionTurnRunner(makeRuntime([mcp]), () => {}, {
      integrationRuntimeOptions: { socketFactory: async (_url, events) => server.connect(events), bootstrapTimeoutMs: 200 },
    })

    try {
      await runner.seedInitialMessages('thread-mcp-collision', [])
      await drainTurn(runner, 'thread-mcp-collision', 'invoke-mcp')
      expect(mcpCalls).toBe(1)
      expect(server.sent.filter(frame => frame.method === 'session/prompt')).toEqual([])
      expect(server.closeCalls).toBe(0)

      await drainTurn(runner, 'thread-mcp-collision', 'invoke-remote')
      expect(server.sent.filter(frame => frame.method === 'session/prompt')).toHaveLength(1)
      expect(server.sent.find(frame => frame.method === 'session/prompt')?.params._meta['aicoda.tech'].integrationCapability.name).toBe('other-task')
    } finally {
      await runner.disposeThread('thread-mcp-collision')
      await waitFor(() => server.activeSockets === 0)
      askSpy.mockRestore()
      modelSpy.mockRestore()
    }
  })
})
