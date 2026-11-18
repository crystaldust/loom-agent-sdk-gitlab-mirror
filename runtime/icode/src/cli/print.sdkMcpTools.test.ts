import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Tool } from '../Tool.js'
import { assembleToolPool } from '../tools.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../utils/shell/shellCapabilities.js'
import { createIntegrationTool } from '../tools/IntegrationTool/IntegrationTool.js'
import { handleMcpSetServers } from './print.js'
import { toolBelongsToMcpServer } from '../services/mcp/utils.js'

const schemaContext = {
  mode: 'default' as const,
  additionalWorkingDirectories: new Map(),
  alwaysAllowRules: {},
  alwaysDenyRules: {},
  alwaysAskRules: {},
  isBypassPermissionsModeAvailable: false,
}

function noPrefixSdkTool(serverName: string, name = 'shared-task'): Tool {
  return {
    name,
    isMcp: true,
    mcpInfo: { serverName, toolName: name },
  } as Tool
}

function integrationTool(): Tool {
  return createIntegrationTool({
    source: 'local',
    registration: {
      name: 'shared-task',
      summary: '本地任务',
      description: '本地任务说明',
      async invoke() {
        return { content: 'ok', truncated: false }
      },
    },
    generation: 1,
  })
}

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

describe('print SDK MCP server removal', () => {
  it('mcpInfo server identity 按原始名称精确区分规范化相同的 server', () => {
    const tool = noPrefixSdkTool('a.b', 'shared-task')

    expect(toolBelongsToMcpServer(tool, 'a.b')).toBe(true)
    expect(toolBelongsToMcpServer(tool, 'a b')).toBe(false)
  })

  it('mcp_set_servers 移除无前缀 SDK MCP 后，下一轮恢复同名 IntegrationTool 且不误删其他 server', async () => {
    const removedTool = noPrefixSdkTool('sdk-a')
    const retainedTool = noPrefixSdkTool('sdk-b', 'other-task')
    const result = await handleMcpSetServers(
      {},
      {
        configs: {
          'sdk-a': { type: 'sdk', name: 'sdk-a' },
        },
        clients: [],
        tools: [removedTool, retainedTool],
      },
      { configs: {}, clients: [], tools: [], commands: [], resources: {} },
    )

    expect(result.response.removed).toEqual(['sdk-a'])
    expect(result.newSdkState.tools).toEqual([retainedTool])
    const effective = assembleToolPool(
      schemaContext,
      result.newSdkState.tools,
      [integrationTool()],
    )
    expect(effective.find(tool => tool.name === 'shared-task')?.isSessionDynamic).toBe(true)
  })

  it('mcpInfo 指向其他 server 时不因伪造 legacy 前缀被删除', async () => {
    const lookalike = noPrefixSdkTool('sdk-b', 'mcp__sdk-a__lookalike')
    const result = await handleMcpSetServers(
      {},
      {
        configs: { 'sdk-a': { type: 'sdk', name: 'sdk-a' } },
        clients: [],
        tools: [lookalike],
      },
      { configs: {}, clients: [], tools: [], commands: [], resources: {} },
    )

    expect(result.newSdkState.tools).toEqual([lookalike])
  })

  it('mcpInfo server name 规范化相同但原始名称不同仍保留', async () => {
    const normalized = noPrefixSdkTool('sdk.a', 'shared-task')
    const result = await handleMcpSetServers(
      {},
      {
        configs: { sdk_a: { type: 'sdk', name: 'sdk_a' } },
        clients: [],
        tools: [normalized],
      },
      { configs: {}, clients: [], tools: [], commands: [], resources: {} },
    )

    expect(result.newSdkState.tools).toEqual([normalized])
  })
})
