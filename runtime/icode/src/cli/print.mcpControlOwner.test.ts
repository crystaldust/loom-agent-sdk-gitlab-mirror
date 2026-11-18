import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { Command } from '../commands.js'
import type { Tool } from '../Tool.js'
import { ListMcpResourcesTool } from '../tools/ListMcpResourcesTool/ListMcpResourcesTool.js'
import { ReadMcpResourceTool } from '../tools/ReadMcpResourceTool/ReadMcpResourceTool.js'
import { setupSdkMcpClients } from '../services/mcp/client.js'
import type {
  MCPServerConnection,
  ScopedMcpServerConfig,
  ServerResource,
} from '../services/mcp/types.js'
import {
  buildHeadlessCommandPool,
  buildHeadlessMcpToolPool,
  HeadlessMcpControlOwner,
  type HeadlessMcpControlOwnerDeps,
} from './print.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../utils/shell/shellCapabilities.js'

beforeEach(() => {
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
})

function tool(serverName: string, name: string): Tool {
  return {
    name,
    isMcp: true,
    mcpInfo: { serverName, toolName: name },
  } as Tool
}

function connectedClient(
  name: string,
  config: ScopedMcpServerConfig,
  cleanup: () => Promise<void>,
): MCPServerConnection {
  return {
    type: 'connected',
    name,
    config,
    capabilities: { tools: {} },
    client: {} as never,
    cleanup,
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

function appStateHarness(
  clients: MCPServerConnection[] = [],
  tools: Tool[] = [],
  commands: Command[] = [],
  resources: Record<string, ServerResource[]> = {},
) {
  let current = {
    mcp: { clients, tools, commands, resources },
  } as never
  return {
    get: () => current,
    set(update: (previous: typeof current) => typeof current) {
      current = update(current)
    },
  }
}

function command(serverName: string, name: string): Command {
  return {
    name: `mcp__${serverName}__${name}`,
    isMcp: true,
    type: 'prompt',
    description: name,
  } as Command
}

function resource(serverName: string, name: string): ServerResource {
  return {
    server: serverName,
    uri: `test://${serverName}/${name}`,
    name,
  }
}

function ownerDeps(
  overrides: Partial<HeadlessMcpControlOwnerDeps>,
): HeadlessMcpControlOwnerDeps {
  const failed = async (name: string, config: ScopedMcpServerConfig) => ({
    type: 'failed' as const,
    name,
    config,
    error: 'not configured by test',
  })
  return {
    setupSdkMcpClients: async () => ({ clients: [], tools: [] }),
    reconnectMcpServer: async (name, config) => ({
      client: await failed(name, config),
      tools: [],
      commands: [],
    }),
    dropServerConnectionCache() {},
    dropServerFetchCaches() {},
    ...overrides,
  }
}

describe('serialized headless MCP control owner', () => {
  it('并发 SDK full refresh/reconnect/toggle 只串行一个 setup generation 且无 losing client 泄漏', async () => {
    const gate = deferred()
    const cleanupCounts = new Map<string, number>()
    let generation = 0
    let activeSetups = 0
    let maxActiveSetups = 0
    const harness = appStateHarness()
    const sdkConfigs = {
      'sdk-a': { type: 'sdk' as const, name: 'sdk-a' },
    }
    const deps = ownerDeps({
      async setupSdkMcpClients(configs) {
        generation++
        activeSetups++
        maxActiveSetups = Math.max(maxActiveSetups, activeSetups)
        if (generation === 1) {
          activeSetups--
          return {
            clients: [
              {
                type: 'failed' as const,
                name: 'sdk-a',
                error: 'generation-1 failed',
                config: { ...configs['sdk-a']!, scope: 'dynamic' as const },
              },
            ],
            tools: [],
          }
        }
        if (generation === 2) await gate.promise
        activeSetups--
        const label = `generation-${generation}`
        const client = connectedClient(
          'sdk-a',
          { ...configs['sdk-a']!, scope: 'dynamic' },
          async () => {
            cleanupCounts.set(label, (cleanupCounts.get(label) ?? 0) + 1)
          },
        )
        return { clients: [client], tools: [tool('sdk-a', label)] }
      },
    })
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: sdkConfigs,
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps,
    })

    const refreshA = owner.refreshSdk()
    const refreshB = owner.refreshSdk()
    const reconnect = owner.reconnect('sdk-a', {
      type: 'sdk',
      name: 'sdk-a',
      scope: 'dynamic',
    })
    const toggleOff = owner.toggle(
      'sdk-a',
      { type: 'sdk', name: 'sdk-a', scope: 'dynamic' },
      false,
      () => {},
    )

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(maxActiveSetups).toBe(1)
    gate.resolve()
    await Promise.all([refreshA, refreshB, reconnect, toggleOff])

    expect(generation).toBe(3)
    expect(cleanupCounts).toEqual(
      new Map([
        ['generation-2', 1],
        ['generation-3', 1],
      ]),
    )
    expect(owner.snapshot().sdk.clients[0]?.type).toBe('disabled')
    expect(owner.snapshot().sdk.tools).toEqual([])
  })

  it('SDK toggle-off 后 full refresh 不复活，toggle-on 只连一次并换成新 schema', async () => {
    let sendCount = 0
    const disabled = await setupSdkMcpClients(
      {
        'sdk-disabled': {
          type: 'sdk',
          name: 'sdk-disabled',
          disabled: true,
        },
      },
      async (_serverName, message: JSONRPCMessage) => {
        sendCount++
        return 'id' in message
          ? {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2025-06-18',
                capabilities: { tools: {} },
                serverInfo: { name: 'test-sdk', version: '1.0.0' },
              },
            }
          : { jsonrpc: '2.0', id: 0, result: {} }
      },
    )
    expect(sendCount).toBe(0)
    expect(disabled.clients[0]?.type).toBe('disabled')
    expect(disabled.tools).toEqual([])

    const harness = appStateHarness()
    let setupCount = 0
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {
        'sdk-disabled': {
          type: 'sdk',
          name: 'sdk-disabled',
          disabled: true,
        },
      },
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        async setupSdkMcpClients(configs) {
          setupCount++
          const client = connectedClient(
            'sdk-disabled',
            { ...configs['sdk-disabled']!, scope: 'dynamic' },
            async () => {},
          )
          return {
            clients: [client],
            tools: [tool('sdk-disabled', 'new-schema')],
          }
        },
      }),
    })
    await owner.refreshSdk()
    await owner.refreshSdk()
    expect(setupCount).toBe(0)
    await owner.toggle(
      'sdk-disabled',
      {
        type: 'sdk',
        name: 'sdk-disabled',
        disabled: true,
        scope: 'dynamic',
      },
      true,
      () => {},
    )
    expect(setupCount).toBe(1)
    expect(owner.snapshot().sdk.tools.map(current => current.name)).toEqual([
      'new-schema',
    ])
  })

  it('SDK config raw-name ownership 在 transport 建立前也屏蔽同名 process generation', async () => {
    const processConfig = {
      type: 'stdio' as const,
      command: 'process-command',
      args: [],
      scope: 'user' as const,
    }
    const processClient = connectedClient(
      'same-name',
      processConfig,
      async () => {},
    )
    const harness = appStateHarness(
      [processClient],
      [tool('same-name', 'process-tool')],
      [command('same-name', 'process-command')],
      { 'same-name': [resource('same-name', 'process-resource')] },
    )
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {
        'same-name': {
          type: 'sdk',
          name: 'same-name',
          disabled: true,
        },
      },
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({}),
    })

    expect(owner.effectiveClients()).toEqual([])
    expect(harness.get().mcp).toMatchObject({
      clients: [],
      tools: [],
      commands: [],
      resources: {},
    })

    await owner.refreshSdk()
    expect(owner.effectiveClients()).toEqual([
      expect.objectContaining({ name: 'same-name', type: 'disabled' }),
    ])
  })

  it('真实 SDK setup handshake 失败保留 error 供 owner terminal status 投影', async () => {
    const globals = globalThis as typeof globalThis & {
      MACRO?: { VERSION?: string }
    }
    const previousMacro = globals.MACRO
    globals.MACRO = { VERSION: 'test' }
    let failed: Awaited<ReturnType<typeof setupSdkMcpClients>>
    try {
      failed = await setupSdkMcpClients(
        { 'sdk-failed': { type: 'sdk', name: 'sdk-failed' } },
        async () => {
          throw new Error('SDK handshake rejected')
        },
      )
    } finally {
      if (previousMacro) globals.MACRO = previousMacro
      else delete globals.MACRO
    }

    expect(failed.clients[0]).toMatchObject({
      name: 'sdk-failed',
      type: 'failed',
      error: 'SDK handshake rejected',
    })
    expect(failed.tools).toEqual([])
  })

  it('static process reconnect 后 set_servers({}) 保留 static，只删除真实 dynamic', async () => {
    const staticConfig = {
      type: 'stdio' as const,
      command: 'static-command',
      args: [],
      scope: 'user' as const,
    }
    const dynamicConfig = {
      type: 'stdio' as const,
      command: 'dynamic-command',
      args: [],
      scope: 'dynamic' as const,
    }
    const staticOld = connectedClient('static-a', staticConfig, async () => {})
    const staticNew = connectedClient('static-a', staticConfig, async () => {})
    const dynamicClient = connectedClient(
      'dynamic-a',
      dynamicConfig,
      async () => {},
    )
    const harness = appStateHarness(
      [staticOld],
      [tool('static-a', 'static-old')],
    )
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async name =>
          name === 'static-a'
            ? {
                client: staticNew,
                tools: [tool('static-a', 'static-new')],
                commands: [],
              }
            : {
                client: dynamicClient,
                tools: [tool('dynamic-a', 'dynamic-tool')],
                commands: [],
              },
      }),
    })

    await owner.reconnect('static-a', staticConfig)
    await owner.refreshConfiguredServers({ 'static-a': staticConfig })
    expect(Object.keys(owner.snapshot().dynamic.configs)).toEqual([])
    await owner.replaceServers({
      'dynamic-a': {
        type: 'stdio',
        command: 'dynamic-command',
        args: [],
      },
    })
    const removal = await owner.replaceServers({})

    expect(removal.response.removed).toEqual(['dynamic-a'])
    expect(Object.keys(owner.snapshot().dynamic.configs)).toEqual([])
    expect(owner.snapshot().configured.clients).toEqual([staticNew])
    expect(owner.effectiveClients()).toEqual([staticNew])
    expect(harness.get().mcp.tools.map(current => current.name)).toEqual([
      'static-new',
    ])
  })

  it('process toggle/clear-auth 同步 dynamic closure，effective pool 只保留最新 raw-name client', async () => {
    const config = {
      type: 'http' as const,
      url: 'https://example.test/mcp',
      scope: 'dynamic' as const,
    }
    const cleanup: string[] = []
    const oldClient = connectedClient('process-a', config, async () => {
      cleanup.push('old')
    })
    const enabledClient = connectedClient('process-a', config, async () => {
      cleanup.push('enabled')
    })
    const clearedClient = connectedClient('process-a', config, async () => {
      cleanup.push('cleared')
    })
    const harness = appStateHarness()
    let reconnectCount = 0
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async () => {
          reconnectCount++
          const client =
            reconnectCount === 1
              ? oldClient
              : reconnectCount === 2
                ? enabledClient
                : clearedClient
          const schema =
            reconnectCount === 1
              ? 'old-tool'
              : reconnectCount === 2
                ? 'enabled-tool'
                : 'cleared-tool'
          return { client, tools: [tool('process-a', schema)], commands: [] }
        },
      }),
    })
    await owner.replaceServers({
      'process-a': { type: 'http', url: config.url },
    })
    await owner.toggle('process-a', config, false, () => {})

    expect(owner.snapshot().dynamic.tools).toEqual([])
    expect(owner.effectiveClients()).toHaveLength(1)
    expect(owner.effectiveClients()[0]?.type).toBe('disabled')

    await owner.toggle('process-a', config, true, () => {})
    let clearedAuth = false
    await owner.reconnect('process-a', config, async () => {
      clearedAuth = true
    })

    expect(clearedAuth).toBe(true)
    expect(reconnectCount).toBe(3)
    expect(cleanup).toEqual(['old', 'enabled'])
    expect(owner.snapshot().dynamic.tools.map(current => current.name)).toEqual([
      'cleared-tool',
    ])
    expect(owner.effectiveClients()).toEqual([clearedClient])
  })

  it('cleanup rejection 仍丢缓存、完成迁移且 queue 后续 transition 继续', async () => {
    const events: string[] = []
    const config = {
      type: 'stdio' as const,
      command: 'process-command',
      args: [],
      scope: 'user' as const,
    }
    const rejectedClient = connectedClient('process-a', config, async () => {
      events.push('cleanup-a')
      throw new Error('cleanup rejected')
    })
    const replacementA = connectedClient('process-a', config, async () => {})
    const replacementB = connectedClient('process-b', config, async () => {})
    const dynamicD = connectedClient(
      'process-d',
      { ...config, scope: 'dynamic' },
      async () => {},
    )
    const harness = appStateHarness([rejectedClient])
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async name => {
          if (name === 'process-c') throw new Error('connect-c failed')
          const client =
            name === 'process-a'
              ? replacementA
              : name === 'process-b'
                ? replacementB
                : dynamicD
          return {
            client,
            tools: [tool(name, `${name}-tool`)],
            commands: [],
          }
        },
        dropServerConnectionCache: name =>
          events.push(`drop-connection:${name}`),
        dropServerFetchCaches: name => events.push(`drop-fetch:${name}`),
      }),
    })

    await owner.reconnect('process-a', config)
    await owner.reconnect('process-b', config)

    expect(events).toEqual([
      'cleanup-a',
      'drop-connection:process-a',
      'drop-fetch:process-a',
      'drop-connection:process-b',
      'drop-fetch:process-b',
    ])
    expect(owner.effectiveClients()).toEqual([replacementA, replacementB])

    const partial = await owner.replaceServers({
      'process-c': {
        type: 'stdio',
        command: 'process-command',
        args: [],
      },
      'process-d': {
        type: 'stdio',
        command: 'process-command',
        args: [],
      },
    })
    expect(partial.response.errors).toEqual({
      'process-c': 'connect-c failed',
    })
    expect(owner.snapshot().dynamic.clients).toEqual([
      expect.objectContaining({ name: 'process-c', type: 'failed' }),
      dynamicD,
    ])

    const subsequent = await owner.replaceServers({})
    expect(subsequent.response.removed).toEqual(['process-c', 'process-d'])
    expect(owner.snapshot().dynamic.clients).toEqual([])
  })

  it('owner reconcile removal cleanup 一次且 connect 零次', async () => {
    let cleanupCount = 0
    let connectCount = 0
    const config = {
      type: 'stdio' as const,
      command: 'process-command',
      args: [],
      scope: 'dynamic' as const,
    }
    const client = connectedClient('process-a', config, async () => {
      cleanupCount++
    })
    const harness = appStateHarness()
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async () => {
          connectCount++
          return {
            client,
            tools: [tool('process-a', 'old-tool')],
            commands: [],
          }
        },
      }),
    })
    await owner.replaceServers({
      'process-a': {
        type: 'stdio',
        command: 'process-command',
        args: [],
      },
    })
    connectCount = 0

    const result = await owner.replaceServers({})

    expect(result.response.removed).toEqual(['process-a'])
    expect(cleanupCount).toBe(1)
    expect(connectCount).toBe(0)
    expect(owner.snapshot().dynamic.clients).toEqual([])
    expect(harness.get().mcp.clients).toEqual([])
  })

  it('seeded configured 同配置首刷不重连，并完整持有五类 artifact', async () => {
    const config = {
      type: 'stdio' as const,
      command: 'configured-command',
      args: [],
      scope: 'user' as const,
    }
    const configuredClient = {
      ...connectedClient('configured-a', config, async () => {}),
      instructions: 'configured instructions',
    }
    const configuredTool = tool('configured-a', 'configured-tool')
    const configuredCommand = command('configured-a', 'configured-command')
    const configuredResource = resource('configured-a', 'configured-resource')
    const harness = appStateHarness(
      [configuredClient],
      [configuredTool],
      [configuredCommand],
      { 'configured-a': [configuredResource] },
    )
    let connectCount = 0
    let cleanupCount = 0
    configuredClient.cleanup = async () => {
      cleanupCount++
    }
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async () => {
          connectCount++
          return {
            client: configuredClient,
            tools: [configuredTool],
            commands: [configuredCommand],
            resources: [configuredResource],
          }
        },
      }),
    })

    await owner.refreshConfiguredServers({ 'configured-a': config })

    const configured = (owner.snapshot() as any).configured
    expect(connectCount).toBe(0)
    expect(cleanupCount).toBe(0)
    expect(configured).toEqual({
      configs: { 'configured-a': config },
      clients: [configuredClient],
      tools: [configuredTool],
      commands: [configuredCommand],
      resources: { 'configured-a': [configuredResource] },
    })
  })

  it('configured removal 释放一次并从 client/tool/command/resource/status/instructions 全部消失', async () => {
    const config = {
      type: 'stdio' as const,
      command: 'configured-command',
      args: [],
      scope: 'user' as const,
    }
    let cleanupCount = 0
    const configuredClient = {
      ...connectedClient('configured-a', config, async () => {
        cleanupCount++
      }),
      instructions: 'retired instructions',
    }
    const harness = appStateHarness(
      [configuredClient],
      [tool('configured-a', 'configured-tool')],
      [command('configured-a', 'configured-command')],
      { 'configured-a': [resource('configured-a', 'configured-resource')] },
    )
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({}),
    })

    await owner.refreshConfiguredServers({})

    expect(cleanupCount).toBe(1)
    expect(owner.effectiveClients()).toEqual([])
    expect(harness.get().mcp).toMatchObject({
      clients: [],
      tools: [],
      commands: [],
      resources: {},
    })
  })

  it('connected server 声明 resources capability 时即使当前 list 为空也派生 helper tools', () => {
    const config = {
      type: 'stdio' as const,
      command: 'configured-command',
      args: [],
      scope: 'user' as const,
    }
    const configuredClient = {
      ...connectedClient('configured-a', config, async () => {}),
      capabilities: { tools: {}, resources: {} },
    }
    const harness = appStateHarness(
      [configuredClient],
      [tool('configured-a', 'configured-tool')],
    )
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({}),
    })

    expect(owner.effectiveTools()).toEqual([
      expect.objectContaining({ name: 'configured-tool' }),
      ListMcpResourcesTool,
      ReadMcpResourceTool,
    ])
  })

  it('最后一个 resource-capable server 移除后 immutable core helper 不得从 final build 复活', async () => {
    const config = {
      type: 'stdio' as const,
      command: 'configured-command',
      args: [],
      scope: 'user' as const,
    }
    const configuredClient = {
      ...connectedClient('configured-a', config, async () => {}),
      capabilities: { tools: {}, resources: {} },
    }
    const harness = appStateHarness([configuredClient])
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({}),
    })

    await owner.refreshConfiguredServers({})
    const built = buildHeadlessMcpToolPool({
      coreTools: [
        { name: 'CoreOnly' } as Tool,
        ListMcpResourcesTool,
        ReadMcpResourceTool,
      ],
      mcpTools: owner.effectiveTools(),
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
    expect(built.map(current => current.name)).not.toContain(
      ListMcpResourcesTool.name,
    )
    expect(built.map(current => current.name)).not.toContain(
      ReadMcpResourceTool.name,
    )
  })

  it('configured replacement 采用 fresh config，并原子替换五类 artifact', async () => {
    const oldConfig = {
      type: 'stdio' as const,
      command: 'old-command',
      args: [],
      scope: 'user' as const,
    }
    const freshConfig = {
      type: 'stdio' as const,
      command: 'fresh-command',
      args: [],
      scope: 'user' as const,
    }
    let cleanupCount = 0
    let connectCount = 0
    const oldClient = connectedClient('configured-a', oldConfig, async () => {
      cleanupCount++
    })
    const freshClient = {
      ...connectedClient('configured-a', freshConfig, async () => {}),
      instructions: 'fresh instructions',
    }
    const oldTool = tool('configured-a', 'old-tool')
    const freshTool = tool('configured-a', 'fresh-tool')
    const oldCommand = command('configured-a', 'old-command')
    const freshCommand = command('configured-a', 'fresh-command')
    const oldResource = resource('configured-a', 'old-resource')
    const freshResource = resource('configured-a', 'fresh-resource')
    const harness = appStateHarness(
      [oldClient],
      [oldTool],
      [oldCommand],
      { 'configured-a': [oldResource] },
    )
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async (_name, config) => {
          connectCount++
          return {
            client:
              config.command === 'fresh-command' ? freshClient : oldClient,
            tools:
              config.command === 'fresh-command' ? [freshTool] : [oldTool],
            commands:
              config.command === 'fresh-command'
                ? [freshCommand]
                : [oldCommand],
            resources:
              config.command === 'fresh-command'
                ? [freshResource]
                : [oldResource],
          }
        },
      }),
    })

    expect(owner.getConfig('configured-a', freshConfig)).toBe(freshConfig)
    await owner.refreshConfiguredServers({ 'configured-a': freshConfig })

    const configured = (owner.snapshot() as any).configured
    expect(cleanupCount).toBe(1)
    expect(connectCount).toBe(1)
    expect(configured).toEqual({
      configs: { 'configured-a': freshConfig },
      clients: [freshClient],
      tools: [freshTool],
      commands: [freshCommand],
      resources: { 'configured-a': [freshResource] },
    })
  })

  it('dynamic 同名覆盖 configured，清空 dynamic 后无重连恢复当前 configured generation', async () => {
    const configuredConfig = {
      type: 'stdio' as const,
      command: 'configured-command',
      args: [],
      scope: 'user' as const,
    }
    const dynamicConfig = {
      type: 'stdio' as const,
      command: 'dynamic-command',
      args: [],
      scope: 'dynamic' as const,
    }
    const configuredClient = {
      ...connectedClient('same-name', configuredConfig, async () => {}),
      capabilities: { tools: {}, resources: {} },
    }
    const dynamicClient = {
      ...connectedClient('same-name', dynamicConfig, async () => {}),
      capabilities: { tools: {}, resources: {} },
    }
    const configuredTool = tool('same-name', 'configured-tool')
    const dynamicTool = tool('same-name', 'dynamic-tool')
    const configuredCommand = command('same-name', 'configured-command')
    const dynamicCommand = command('same-name', 'dynamic-command')
    const configuredResource = resource('same-name', 'configured-resource')
    const dynamicResource = resource('same-name', 'dynamic-resource')
    const harness = appStateHarness(
      [configuredClient],
      [configuredTool],
      [configuredCommand],
      { 'same-name': [configuredResource] },
    )
    let connectCount = 0
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: {},
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        reconnectMcpServer: async () => {
          connectCount++
          return {
            client: dynamicClient,
            tools: [dynamicTool],
            commands: [dynamicCommand],
            resources: [dynamicResource],
          }
        },
      }),
    })

    await owner.replaceServers({
      'same-name': {
        type: 'stdio',
        command: 'dynamic-command',
        args: [],
      },
    })
    expect(harness.get().mcp).toMatchObject({
      clients: [dynamicClient],
      tools: [dynamicTool, ListMcpResourcesTool, ReadMcpResourceTool],
      commands: [dynamicCommand],
      resources: { 'same-name': [dynamicResource] },
    })

    await owner.replaceServers({})

    expect(connectCount).toBe(1)
    expect(harness.get().mcp).toMatchObject({
      clients: [configuredClient],
      tools: [configuredTool, ListMcpResourcesTool, ReadMcpResourceTool],
      commands: [configuredCommand],
      resources: { 'same-name': [configuredResource] },
    })
  })

  it('SDK setup failure 形成 failed owner status，后续 queued transition 仍执行', async () => {
    const harness = appStateHarness()
    let setupCount = 0
    const connected = connectedClient(
      'sdk-a',
      { type: 'sdk', name: 'sdk-a', scope: 'dynamic' },
      async () => {},
    )
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: { 'sdk-a': { type: 'sdk', name: 'sdk-a' } },
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps({
        setupSdkMcpClients: async () => {
          setupCount++
          if (setupCount === 1) throw new Error('SDK setup exploded')
          return { clients: [connected], tools: [tool('sdk-a', 'live-tool')] }
        },
      }),
    })

    const failed = await owner.reconnect('sdk-a', {
      type: 'sdk',
      name: 'sdk-a',
      scope: 'dynamic',
    })
    expect(failed.client).toMatchObject({
      name: 'sdk-a',
      type: 'failed',
      error: 'SDK setup exploded',
    })
    expect(owner.snapshot().sdk.tools).toEqual([])

    await owner.refreshSdk()
    expect(owner.snapshot().sdk.clients).toEqual([connected])
    expect(owner.snapshot().sdk.tools.map(current => current.name)).toEqual([
      'live-tool',
    ])
  })

  it('removed startup MCP tool/command 不得从 immutable core pools 重新进入 turn', () => {
    const startupMcpTool = tool('configured-a', 'startup-tool')
    const startupMcpCommand = command('configured-a', 'startup-command')
    const coreTool = { name: 'Read' } as Tool
    const built = buildHeadlessMcpToolPool({
      coreTools: [coreTool, startupMcpTool],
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
      integrationTools: [],
    })

    expect(built.map(current => current.name)).not.toContain('startup-tool')
    expect(
      buildHeadlessCommandPool(
        [
          { name: 'help', type: 'local' } as Command,
          startupMcpCommand,
        ],
        [],
      ).map(current => current.name),
    ).toEqual(['help'])
  })
})
