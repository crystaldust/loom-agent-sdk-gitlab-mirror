import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Tool, Tools } from '../Tool.js'
import type {
  MCPServerConnection,
  McpSdkServerConfig,
  ScopedMcpServerConfig,
} from '../services/mcp/types.js'
import { assembleToolPool } from '../tools.js'
import { ToolSearchTool } from '../tools/ToolSearchTool/ToolSearchTool.js'
import { createIntegrationTool } from '../tools/IntegrationTool/IntegrationTool.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../utils/shell/shellCapabilities.js'
import { toolToAPISchema } from '../utils/api.js'
import {
  HeadlessMcpControlOwner,
  type HeadlessMcpControlOwnerDeps,
} from './print.js'

let previousAnthropicApiKey: string | undefined

const context = {
  mode: 'default' as const,
  additionalWorkingDirectories: new Map(),
  alwaysAllowRules: {},
  alwaysDenyRules: {},
  alwaysAskRules: {},
  isBypassPermissionsModeAvailable: false,
}

function sdkTool(serverName: string, name: string, description: string): Tool {
  return {
    name,
    isMcp: true,
    shouldDefer: true,
    mcpInfo: { serverName, toolName: name },
    inputJSONSchema: { type: 'object', properties: {} },
    async prompt() {
      return description
    },
  } as Tool
}

function integrationTool(name: string): Tool {
  return createIntegrationTool({
    source: 'local',
    registration: {
      name,
      summary: '本地集成',
      description: '本地集成说明',
      async invoke() {
        return { content: 'ok', truncated: false }
      },
    },
    generation: 1,
  })
}

async function search(query: string, tools: Tools): Promise<string[]> {
  const result = await ToolSearchTool.call(
    { query, max_results: 5 },
    { options: { tools }, getAppState: () => ({ mcp: { clients: [] } }) } as never,
    undefined as never,
    undefined as never,
  )
  return result.data.matches
}

function client(name: string): MCPServerConnection {
  return {
    type: 'connected',
    name,
    config: { type: 'sdk', name, scope: 'dynamic' },
    capabilities: { tools: {} },
    client: {} as never,
    cleanup: async () => {},
  }
}

function ownerHarness() {
  let state = {
    mcp: { clients: [], tools: [], commands: [], resources: {} },
  } as never
  return {
    get: () => state,
    set(update: (previous: typeof state) => typeof state) {
      state = update(state)
    },
  }
}

function ownerDeps(
  setupSdkMcpClients: HeadlessMcpControlOwnerDeps['setupSdkMcpClients'],
): HeadlessMcpControlOwnerDeps {
  return {
    setupSdkMcpClients,
    reconnectMcpServer: async (
      name: string,
      config: ScopedMcpServerConfig,
    ) => ({
      client: { type: 'failed', name, config, error: 'unused' },
      tools: [],
      commands: [],
    }),
    dropServerConnectionCache() {},
    dropServerFetchCaches() {},
  }
}

function sdkConfigs(): Record<string, McpSdkServerConfig> {
  return {
    'sdk-a': { type: 'sdk', name: 'sdk-a' },
    'sdk-b': { type: 'sdk', name: 'sdk-b' },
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

describe('print MCP control tool state', () => {
  it('toggle-off/on SDK server 同步 owner projection，并恢复同名 IntegrationTool', async () => {
    const oldTool = sdkTool('sdk-a', 'enterprise-task', 'old SDK description')
    const otherTool = sdkTool('sdk-b', 'other-task', 'other SDK description')
    const sdkA = client('sdk-a')
    const sdkB = client('sdk-b')
    const harness = ownerHarness()
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: sdkConfigs(),
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps(async configs => ({
        clients: Object.keys(configs).map(name =>
          name === 'sdk-a' ? sdkA : sdkB,
        ),
        tools: Object.keys(configs).flatMap(name =>
          name === 'sdk-a' ? [oldTool] : [otherTool],
        ),
      })),
    })
    await owner.refreshSdk()
    await owner.toggle(
      'sdk-a',
      { type: 'sdk', name: 'sdk-a', scope: 'dynamic' },
      false,
      () => {},
    )

    expect(owner.snapshot().sdk.tools).toEqual([otherTool])
    expect(harness.get().mcp.tools).toEqual([otherTool])
    const recovered = assembleToolPool(context, owner.effectiveTools(), [
      integrationTool('enterprise-task'),
    ])
    expect(recovered.find(tool => tool.name === 'enterprise-task')?.isSessionDynamic).toBe(true)

    await owner.toggle(
      'sdk-a',
      { type: 'sdk', name: 'sdk-a', scope: 'dynamic' },
      true,
      () => {},
    )
    expect(owner.snapshot().sdk.tools).toEqual([otherTool, oldTool])
    expect(harness.get().mcp.tools).toEqual([otherTool, oldTool])
  })

  it('reconnect SDK server 替换旧工具定义，ToolSearch 和 schema 只看到新定义', async () => {
    const oldTool = sdkTool('sdk-a', 'old-task', 'old SDK keyword')
    const newTool = sdkTool('sdk-a', 'new-task', 'new SDK keyword')
    const otherTool = sdkTool('sdk-b', 'other-task', 'other SDK keyword')
    const sdkA = client('sdk-a')
    const sdkB = client('sdk-b')
    const harness = ownerHarness()
    let setupCount = 0
    const owner = new HeadlessMcpControlOwner({
      sdkMcpConfigs: sdkConfigs(),
      getAppState: harness.get,
      setAppState: harness.set,
      sendMcpMessage: async (_name, message) => message,
      deps: ownerDeps(async configs => {
        setupCount++
        return setupCount === 1
          ? { clients: [sdkA, sdkB], tools: [oldTool, otherTool] }
          : { clients: [sdkA], tools: [newTool] }
      }),
    })
    await owner.refreshSdk()
    await owner.reconnect('sdk-a', {
      type: 'sdk',
      name: 'sdk-a',
      scope: 'dynamic',
    })
    const nextTools = owner.effectiveTools()

    expect(nextTools).toEqual([otherTool, newTool])
    expect(harness.get().mcp.tools).toEqual([otherTool, newTool])
    expect(await search('select:old-task', nextTools)).toEqual([])
    expect(await search('select:new-task', nextTools)).toEqual(['new-task'])
    expect(
      (await toolToAPISchema(newTool, { getToolPermissionContext: async () => context, tools: nextTools, agents: [] }) as { description: string }).description,
    ).toBe('new SDK keyword')
  })
})
