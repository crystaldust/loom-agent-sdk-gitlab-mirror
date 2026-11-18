import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Tool } from '../Tool.js'
import type {
  AcpSocketEvents,
  AcpSocketFactory,
} from '../tools/AdeSubsessionTool/acpClient.js'
import { ToolSearchTool } from '../tools/ToolSearchTool/ToolSearchTool.js'
import { toolToAPISchema } from '../utils/api.js'
import { IntegrationGatewayRuntime } from '../services/integrations/IntegrationGatewayRuntime.js'
import { ADE_INTEGRATION_CAPABILITIES_KEY } from '../services/integrations/protocol.js'
import type { MCPServerConnection } from '../services/mcp/types.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../utils/shell/shellCapabilities.js'
import {
  createHeadlessMcpClientHandlerSync,
  buildHeadlessMcpToolPool,
  disableSdkMcpServerTransition,
  reconnectSdkMcpServerTransition,
  releaseProcessMcpServerTransition,
  reconcileMcpServers,
  replaceMcpServerOwnedTools,
  runHeadlessMcpGenerationTransition,
} from './print.js'

let previousAnthropicApiKey: string | undefined

function tool(serverName: string, name: string, description = name): Tool {
  return {
    name,
    isMcp: true,
    mcpInfo: { serverName, toolName: name },
    definitionCacheKey: `sdk:${serverName}:${name}:${description}`,
    shouldDefer: true,
    inputJSONSchema: { type: 'object', properties: {} },
    async prompt() {
      return description
    },
  } as Tool
}

function connectedClient(name: string, cleanup: () => Promise<void>) {
  return {
    type: 'connected' as const,
    name,
    config: { type: 'sdk' as const, name, scope: 'dynamic' as const },
    capabilities: { tools: {} },
    client: {} as never,
    cleanup,
  }
}

function configureIntegrationGatewayEnv(): () => void {
  const keys = [
    'LOOM_ACP_SUBSESSION_ENDPOINT',
    'LOOM_WORKSPACE_ID',
    'ICODE_USER_ID',
    'ICODE_ADE_ID',
    'LOOM_ADE_ROLE',
    'LOOM_PROJECT_ID',
    'LOOM_SUBSESSION_CREATE_MODE',
    'LOOM_API_CUSTOM_HEADERS',
  ] as const
  const previous = new Map(keys.map(key => [key, process.env[key]]))
  process.env.LOOM_ACP_SUBSESSION_ENDPOINT = 'wss://gateway.example/acp/connect'
  process.env.LOOM_WORKSPACE_ID = 'workspace-1'
  process.env.ICODE_USER_ID = 'user-1'
  process.env.ICODE_ADE_ID = 'ade-1'
  process.env.LOOM_ADE_ROLE = 'Operator'
  process.env.LOOM_PROJECT_ID = 'project-1'
  process.env.LOOM_SUBSESSION_CREATE_MODE = 'acp'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer test-token'
  return () => {
    for (const key of keys) {
      const value = previous.get(key)
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

function integrationGatewayServer(): {
  connections: Array<{ sessionId: string; sent: Array<Record<string, any>> }>
  factory: AcpSocketFactory
  closeCalls: () => number
} {
  const connections: Array<{ sessionId: string; sent: Array<Record<string, any>> }> = []
  let closed = 0
  let childNumber = 0
  const reply = (
    events: AcpSocketEvents,
    frame: Record<string, any>,
    result: unknown,
  ) => {
    queueMicrotask(() =>
      events.onMessage(
        JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }),
      ),
    )
  }
  return {
    factory: async (_url, socketEvents) => {
      const connection = { sessionId: '', sent: [] as Array<Record<string, any>> }
      connections.push(connection)
      return {
        send(data) {
          const frame = JSON.parse(data) as Record<string, any>
          connection.sent.push(frame)
          if (frame.method === 'session/new') {
            connection.sessionId = connections.length === 1
              ? 'catalog-print-session'
              : `child-print-${++childNumber}`
            reply(socketEvents, frame, { sessionId: connection.sessionId })
          } else if (frame.method === 'initialize') {
            reply(socketEvents, frame, {
              protocolVersion: 2,
              agentCapabilities: {
                [ADE_INTEGRATION_CAPABILITIES_KEY]: [
                  {
                    name: 'gitlab-subagent',
                    summary: '操作 GitLab Issue/MR',
                    description: '远端 GitLab 完整说明',
                  },
                ],
              },
            })
          } else if (frame.method === 'session/prompt') {
            reply(socketEvents, frame, { stopReason: 'end_turn' })
          } else if (frame.method === 'session/close' || frame.method === 'session/delete') {
            reply(socketEvents, frame, {})
          }
        },
        close() {
          closed += 1
          queueMicrotask(() => socketEvents.onClose(1000))
        },
      }
    },
    connections,
    closeCalls: () => closed,
  }
}

beforeEach(() => {
  previousAnthropicApiKey = process.env.LOOM_API_API_KEY
  process.env.LOOM_API_API_KEY = 'test-key'
  setShellCapabilitiesForTests({
    platform: 'darwin',
    primary: 'bash',
    inputDefault: { available: true, shell: 'bash', source: 'auto' },
    gitBashOverride: 'unset',
    powershell: { available: false, toolEnabled: false },
    bash: { available: true, path: '/bin/bash', source: 'posix-default' },
  })
})

afterEach(() => {
  resetShellCapabilitiesForTests()
  if (previousAnthropicApiKey === undefined) {
    delete process.env.LOOM_API_API_KEY
  } else {
    process.env.LOOM_API_API_KEY = previousAnthropicApiKey
  }
})

describe('print MCP production transitions', () => {
  it('elicitation 按 client object 代际去重：同名新 client 重绑，同一 client 只绑定一次', () => {
    const events: string[] = []
    const processConnection = (client: object): MCPServerConnection => ({
      type: 'connected',
      name: 'same-raw-name',
      config: {
        type: 'http',
        url: new URL('https://mcp.example.test'),
        scope: 'dynamic',
      },
      capabilities: { tools: {} },
      client: client as never,
      cleanup: async () => {},
    })
    const firstClient = {}
    const secondClient = {}
    const sdkClient = {}
    const generation = new Map<object, number>([
      [firstClient, 1],
      [secondClient, 2],
      [sdkClient, 3],
    ])
    const first = processConnection(firstClient)
    const second = processConnection(secondClient)
    const sdk = {
      ...processConnection(sdkClient),
      config: {
        type: 'sdk' as const,
        name: 'sdk-a',
        scope: 'dynamic' as const,
      },
    } as MCPServerConnection
    const sync = createHeadlessMcpClientHandlerSync({
      registerElicitationHandler: connection => {
        events.push(`elicitation:${String(generation.get(connection.client))}`)
        return true
      },
      reregisterChannelHandlerAfterReconnect: connection =>
        events.push(`channel:${String(generation.get(connection.client))}`),
    })

    sync([first])
    sync([first])
    sync([second])
    sync([sdk])

    expect(events.filter(event => event.startsWith('elicitation:'))).toEqual([
      'elicitation:1',
      'elicitation:2',
    ])
    expect(events.filter(event => event.startsWith('channel:'))).toEqual([
      'channel:1',
      'channel:1',
      'channel:2',
      'channel:3',
    ])
  })

  it.each([
    'mcp_set_servers replacement',
    'configured/plugin refresh replacement',
    'OAuth reconnect replacement',
    'clear-auth reconnect replacement',
  ])('%s 在 owner commit 后立即同步新 client，不等待下一轮 prompt', async label => {
    const events: string[] = []
    let effectiveClients: MCPServerConnection[] = []
    const replacement = {
      type: 'connected' as const,
      name: 'process-a',
      config: {
        type: 'http' as const,
        url: new URL('https://mcp.example.test'),
        scope: 'dynamic' as const,
      },
      capabilities: { tools: {} },
      client: {},
      cleanup: async () => {},
    }

    const result = await runHeadlessMcpGenerationTransition(
      async () => {
        events.push(`commit:${label}`)
        effectiveClients = [replacement as MCPServerConnection]
        return label
      },
      () => effectiveClients,
      clients => events.push(`sync:${clients[0]?.name}`),
      () => events.push('status'),
    )

    expect(result).toBe(label)
    expect(events).toEqual([`commit:${label}`, 'sync:process-a', 'status'])
  })

  it('headless runtime 保留 catalog 控制面，并为每次远端调用建立独立 child', async () => {
    const restoreEnv = configureIntegrationGatewayEnv()
    const server = integrationGatewayServer()
    try {
      const runtime = await IntegrationGatewayRuntime.create({
        socketFactory: server.factory,
        bootstrapTimeoutMs: 200,
      })
      const tools = buildHeadlessMcpToolPool({
        coreTools: [],
        mcpTools: [],
        appState: {
          toolPermissionContext: {
            mode: 'default',
            additionalWorkingDirectories: new Map(),
            alwaysAllowRules: {},
            alwaysDenyRules: {},
            alwaysAskRules: {},
            isBypassPermissionsModeAvailable: false,
          },
        } as never,
        integrationTools: runtime.getIntegrationTools([]),
      })
      const gitlab = tools.find(tool => tool.name === 'gitlab-subagent')!

      expect(
        await gitlab.call(
          { task: '创建一个 Issue' },
          { abortController: new AbortController() } as never,
          undefined as never,
          undefined as never,
        ),
      ).toEqual({
        data: { content: '', stopReason: 'end_turn', truncated: false },
      })
      await gitlab.call(
        { task: '再创建一个 Issue' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
      )
      const [catalog, childOne, childTwo] = server.connections
      expect(catalog!.sent.map(frame => frame.method)).toEqual([
        'session/new',
        'initialize',
      ])
      expect(childOne!.sent.map(frame => frame.method)).toEqual([
        'session/new',
        'initialize',
        'session/prompt',
        'session/close',
        'session/delete',
      ])
      expect(childTwo!.sent.map(frame => frame.method)).toEqual([
        'session/new',
        'initialize',
        'session/prompt',
        'session/close',
        'session/delete',
      ])
      const prompt = childOne!.sent.find(frame => frame.method === 'session/prompt')!
      expect(prompt.params.sessionId).toBe('child-print-1')
      expect(
        prompt.params._meta['aicoda.tech'].integrationCapability.name,
      ).toBe('gitlab-subagent')

      await runtime.dispose()
      expect(
        catalog!.sent.filter(frame => frame.method === 'session/close'),
      ).toHaveLength(1)
      expect(server.closeCalls()).toBe(3)
    } finally {
      restoreEnv()
    }
  })

  it('SDK reconnect 先释放旧 client 和 fetch cache，再以新 client 获取新 schema', async () => {
    const events: string[] = []
    const oldClient = connectedClient('sdk-a', async () => {
      events.push('cleanup-old')
    })
    const oldTool = tool('sdk-a', 'old-task', 'old schema keyword')
    const newTool = tool('sdk-a', 'new-task', 'new schema keyword')
    const newClient = connectedClient('sdk-a', async () => {})

    const result = await reconnectSdkMcpServerTransition({
      serverName: 'sdk-a',
      config: { type: 'sdk', name: 'sdk-a' },
      previousClient: oldClient,
      sendMcpMessage: async () => ({ jsonrpc: '2.0', id: 1, result: {} }),
      deps: {
        dropServerFetchCaches: name => events.push(`drop-fetch:${name}`),
        setupSdkMcpClients: async () => {
          events.push('setup-new')
          return { clients: [newClient], tools: [newTool] }
        },
      },
    })

    expect(events).toEqual(['cleanup-old', 'drop-fetch:sdk-a', 'setup-new'])
    expect(result.client).toBe(newClient)
    expect(result.tools).toEqual([newTool])
    const transitionedTools = replaceMcpServerOwnedTools(
      [oldTool],
      'sdk-a',
      result.tools,
    )
    const built = buildHeadlessMcpToolPool({
      coreTools: [],
      mcpTools: transitionedTools,
      appState: {
        toolPermissionContext: {
          mode: 'default',
          additionalWorkingDirectories: new Map(),
          alwaysAllowRules: {},
          alwaysDenyRules: {},
          alwaysAskRules: {},
          isBypassPermissionsModeAvailable: false,
        },
      } as never,
      integrationTools: [],
    })
    const search = await ToolSearchTool.call(
      { query: 'select:new-task', max_results: 5 },
      { options: { tools: built }, getAppState: () => ({ mcp: { clients: [] } }) } as never,
      undefined as never,
      undefined as never,
    )
    expect(search.data.matches).toEqual(['new-task'])
    const oldSearch = await ToolSearchTool.call(
      { query: 'select:old-task', max_results: 5 },
      { options: { tools: built }, getAppState: () => ({ mcp: { clients: [] } }) } as never,
      undefined as never,
      undefined as never,
    )
    expect(oldSearch.data.matches).toEqual([])
    expect(
      (await toolToAPISchema(newTool, {
        getToolPermissionContext: async () => ({
          mode: 'default' as const,
          additionalWorkingDirectories: new Map(),
          alwaysAllowRules: {},
          alwaysDenyRules: {},
          isBypassPermissionsModeAvailable: false,
        }),
        tools: built,
        agents: [],
      }) as { description: string }).description,
    ).toBe('new schema keyword')
  })

  it('SDK toggle-off 只释放 SDK client/cache，绝不走 process connect/clear', async () => {
    const events: string[] = []
    const oldClient = connectedClient('sdk-a', async () => {
      events.push('cleanup-old')
    })

    await disableSdkMcpServerTransition({
      serverName: 'sdk-a',
      previousClient: oldClient,
      deps: {
        dropServerFetchCaches: name => events.push(`drop-fetch:${name}`),
      },
    })

    expect(events).toEqual(['cleanup-old', 'drop-fetch:sdk-a'])
  })

  it('process reconcile 显式 cleanup 后只丢缓存，不触发额外 connect', async () => {
    const events: string[] = []
    const oldClient = {
      ...connectedClient('process-a', async () => {
        events.push('cleanup-old')
      }),
      config: {
        type: 'stdio' as const,
        command: 'echo',
        args: [],
        scope: 'dynamic' as const,
      },
    }
    const result = await reconcileMcpServers(
      {},
      {
        clients: [oldClient],
        tools: [tool('process-a', 'old-task')],
        configs: { 'process-a': oldClient.config },
        commands: [],
        resources: {},
      },
      {
        loadServerGeneration: async () => {
          events.push('connect')
          return { client: oldClient, tools: [], commands: [] }
        },
        dropServerConnectionCache: name => events.push(`drop-connection:${name}`),
        dropServerFetchCaches: name => events.push(`drop-fetch:${name}`),
      },
    )

    expect(events).toEqual([
      'cleanup-old',
      'drop-connection:process-a',
      'drop-fetch:process-a',
    ])
    expect(result.newState.clients).toEqual([])
    expect(result.newState.tools).toEqual([])
    expect(result.newState.configs).toEqual({})
    expect(result.newState.commands).toEqual([])
    expect(result.newState.resources).toEqual({})
  })

  it('process release 同步 dynamic client/tool/config 所属状态所需的旧 client 释放一次', async () => {
    const events: string[] = []
    const oldClient = connectedClient('process-a', async () => {
      events.push('cleanup-old')
    })

    await releaseProcessMcpServerTransition({
      serverName: 'process-a',
      config: {
        type: 'stdio',
        command: 'echo',
        args: [],
        scope: 'dynamic',
      },
      previousClient: oldClient,
      deps: {
        dropServerConnectionCache: name => events.push(`drop-connection:${name}`),
        dropServerFetchCaches: name => events.push(`drop-fetch:${name}`),
      },
    })

    expect(events).toEqual([
      'cleanup-old',
      'drop-connection:process-a',
      'drop-fetch:process-a',
    ])
  })
})
