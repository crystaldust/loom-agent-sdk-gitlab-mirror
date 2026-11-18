import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Tool } from '../../../Tool.js'
import { needsToolBasedCacheMarkerForTools } from '../../../services/api/claude.js'
import type {
  AdeTurnResult,
  SubsessionActivity,
} from '../../../services/integrations/types.js'
import { assembleToolPool } from '../../../tools.js'
import { ToolSearchTool } from '../../ToolSearchTool/ToolSearchTool.js'
import { toolToAPISchema } from '../../../utils/api.js'
import {
  clearToolSchemaCache,
  deleteToolSchemaCache,
} from '../../../utils/toolSchemaCache.js'
import { mergeAndFilterTools } from '../../../utils/toolPool.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from '../../../utils/shell/shellCapabilities.js'
import { createIntegrationTool } from '../IntegrationTool.js'

const schemaOptions = {
  getToolPermissionContext: async () => ({
    mode: 'default' as const,
    additionalWorkingDirectories: new Map(),
    alwaysAllowRules: {},
    alwaysDenyRules: {},
    alwaysAskRules: {},
    isBypassPermissionsModeAvailable: false,
  }),
  tools: [] as Tool[],
  agents: [],
}

function integrationTool(
  description: string,
  generation: number,
  name = 'gitlab-subagent',
) {
  return createIntegrationTool({
    source: 'local',
    registration: {
      name,
      summary: '企业协作',
      description,
      async invoke() {
        return { content: 'ok', truncated: false }
      },
    },
    generation,
  })
}

function unprefixedMcpTool(name: string, aliases: string[] = []): Tool {
  return {
    name,
    aliases,
    isMcp: true,
    shouldDefer: true,
    inputJSONSchema: { type: 'object', properties: { mcpOnly: { type: 'string' } } },
    async prompt() {
      return 'MCP winner description'
    },
  } as Tool
}

function activityIntegrationTool(
  source: 'local' | 'remote',
  invoke: (
    onActivity: ((activity: SubsessionActivity) => void) | undefined,
  ) => Promise<AdeTurnResult>,
) {
  const capability = {
    name: 'gitlab-subagent',
    summary: '企业协作',
    description: '处理企业协作任务。',
  }
  return source === 'local'
    ? createIntegrationTool({
        source,
        registration: {
          ...capability,
          async invoke(_requestId, _input, options) {
            return invoke(options.onActivity)
          },
        },
        generation: 1,
      })
    : createIntegrationTool({
        source,
        capability,
        remoteInvoker: {
          async invoke(_capabilityName, _requestId, _input, options) {
            return invoke(options.onActivity)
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

describe('IntegrationTool', () => {
  it.each(['local', 'remote'] as const)(
    '%s invoke 收到 onActivity，并把活动转成 agent_progress',
    async source => {
      let activityOption = false
      const progress: Array<{ data: Record<string, unknown> }> = []
      const tool = activityIntegrationTool(source, async onActivity => {
        activityOption = typeof onActivity === 'function'
        onActivity?.({
          kind: 'tool_use',
          id: 'tool-1',
          name: 'search',
          input: { q: 'loom' },
        })
        return { content: `${source}-done`, truncated: false }
      })

      const result = await tool.call(
        { task: '处理任务' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
        event => progress.push(event),
      )

      expect({ activityOption, progress: progress.length }).toEqual({
        activityOption: true,
        progress: 1,
      })
      expect(progress[0]?.data).toMatchObject({
        type: 'agent_progress',
        message: {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tool-1',
                name: 'search',
                input: { q: 'loom' },
              },
            ],
          },
        },
      })
      expect(result.data.content).toBe(`${source}-done`)
    },
  )

  it.each(['local', 'remote'] as const)(
    '%s progress bridge 抛错不破坏真实调用结果',
    async source => {
      let progressCalls = 0
      const tool = activityIntegrationTool(source, async onActivity => {
        onActivity?.({ kind: 'text', text: '处理中' })
        return { content: `${source}-result`, truncated: false }
      })

      const result = await tool.call(
        { task: '处理任务' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
        () => {
          progressCalls++
          throw new Error('progress observer failed')
        },
      )

      expect(progressCalls).toBe(1)
      expect(result.data).toEqual({
        content: `${source}-result`,
        truncated: false,
      })
    },
  )

  it('默认并发不安全且是延迟加载的 session dynamic 工具', () => {
    const tool = createIntegrationTool({
      source: 'local',
      registration: {
        name: 'gitlab-subagent',
        summary: '操作 GitLab Issue/MR',
        description: '处理 GitLab Issue 和 Merge Request。',
        async invoke() {
          return { content: 'ok', truncated: false }
        },
      },
      generation: 3,
    })

    expect(tool.isConcurrencySafe({ task: 'x' })).toBe(false)
    expect(tool.shouldDefer).toBe(true)
    expect(tool.isSessionDynamic).toBe(true)
    expect(tool.catalogSummary).toBe('操作 GitLab Issue/MR')
    expect(tool.searchHint).toBe('操作 GitLab Issue/MR')
  })

  it('只有显式传 integration 分区的工具池包含 IntegrationTool', async () => {
    const integration = integrationTool('完整说明', 1)
    const mcp = { name: 'mcp-tool', isMcp: true } as Tool

    setShellCapabilitiesForTests({
      platform: 'darwin',
      primary: 'bash',
      inputDefault: { available: true, shell: 'bash', source: 'auto' },
      gitBashOverride: 'unset',
      powershell: { available: false, toolEnabled: false },
      bash: {
        available: true,
        path: '/bin/bash',
        source: 'posix-default',
      },
    })

    try {
      const context = await schemaOptions.getToolPermissionContext()
      const workerTools = assembleToolPool(context, [mcp])
      const sessionTools = assembleToolPool(context, [mcp], [integration])

      expect(workerTools).not.toContain(integration)
      expect(sessionTools).toContain(integration)
      expect(sessionTools.indexOf(integration)).toBeLessThan(
        sessionTools.indexOf(mcp),
      )
    } finally {
      resetShellCapabilitiesForTests()
    }
  })

  it('无前缀 MCP 与同名 IntegrationTool 冲突时，ToolSearch 和 API Schema 只暴露 MCP', async () => {
    const mcp = unprefixedMcpTool('enterprise-task')
    const remote = integrationTool('remote integration description', 1, 'enterprise-task')
    const retained = integrationTool('retained integration description', 1, 'other-task')
    const context = await schemaOptions.getToolPermissionContext()
    const tools = assembleToolPool(context, [mcp], [remote, retained])

    expect(tools.find(tool => tool.name === 'enterprise-task')).toBe(mcp)
    expect(tools).not.toContain(remote)
    expect(tools).toContain(retained)
    expect(
      (
        await ToolSearchTool.call(
          { query: 'MCP winner description', max_results: 5 },
          { options: { tools }, getAppState: () => ({ mcp: { clients: [] } }) } as never,
          undefined as never,
          undefined as never,
        )
      ).data.matches,
    ).toContain('enterprise-task')
    expect(
      (await toolToAPISchema(mcp, schemaOptions) as { description: string }).description,
    ).toBe('MCP winner description')
  })

  it('大小写不同的 MCP 名称也保护 IntegrationTool', async () => {
    const mcp = unprefixedMcpTool('Enterprise-Task')
    const remote = integrationTool('remote integration description', 1, 'enterprise-task')
    const context = await schemaOptions.getToolPermissionContext()

    const tools = assembleToolPool(context, [mcp], [remote])

    expect(tools).toContain(mcp)
    expect(tools).not.toContain(remote)
  })

  it('MCP alias 冲突时不会遗留可调用的 IntegrationTool alias', async () => {
    const mcp = unprefixedMcpTool('mcp-primary', ['enterprise-task'])
    const remote = integrationTool('remote integration description', 1, 'enterprise-task')
    const context = await schemaOptions.getToolPermissionContext()

    const tools = assembleToolPool(context, [mcp], [remote])

    expect(tools).toContain(mcp)
    expect(tools).not.toContain(remote)
  })

  it('REPL startup MCP 尚未同步进 state 时，最终 merge 仍过滤大小写冲突的 IntegrationTool', async () => {
    const startupMcp = unprefixedMcpTool('Enterprise-Task')
    const remote = integrationTool('remote integration description', 1, 'enterprise-task')
    const retained = integrationTool('retained integration description', 1, 'other-task')
    const context = await schemaOptions.getToolPermissionContext()
    const assembled = assembleToolPool(context, [], [remote, retained])

    const effective = mergeAndFilterTools([startupMcp], assembled, 'default')

    expect(effective.find(tool => tool.name === 'Enterprise-Task')).toBe(startupMcp)
    expect(effective).not.toContain(remote)
    expect(effective).toContain(retained)
  })

  it('print late MCP alias 在最终 merge 仍过滤同名 IntegrationTool', async () => {
    const lateMcp = unprefixedMcpTool('late-sdk-tool', ['enterprise-task'])
    const remote = integrationTool('remote integration description', 1, 'enterprise-task')
    const retained = integrationTool('retained integration description', 1, 'other-task')
    const context = await schemaOptions.getToolPermissionContext()
    const assembled = assembleToolPool(context, [], [remote, retained])

    const effective = mergeAndFilterTools([lateMcp], assembled, 'default')

    expect(effective).toContain(lateMcp)
    expect(effective).not.toContain(remote)
    expect(effective).toContain(retained)
  })

  it('definition cache key 隔离 source、definition hash 和 generation', () => {
    const generationOne = integrationTool('第一版定义', 1)
    const generationTwo = integrationTool('第二版定义', 2)

    expect(generationOne.definitionCacheKey).toMatch(
      /^integration:local:gitlab-subagent:[0-9a-f]{64}:1$/,
    )
    expect(generationTwo.definitionCacheKey).toMatch(
      /^integration:local:gitlab-subagent:[0-9a-f]{64}:2$/,
    )
    expect(generationOne.definitionCacheKey).not.toBe(
      generationTwo.definitionCacheKey,
    )
  })

  it('API Schema cache 按 definition key 隔离同名不同定义', async () => {
    clearToolSchemaCache()
    const generationOne = integrationTool('第一版完整说明', 1)
    const generationTwo = integrationTool('第二版完整说明', 2)

    const first = await toolToAPISchema(generationOne, schemaOptions)
    const second = await toolToAPISchema(generationTwo, schemaOptions)

    expect(first.description).toBe('第一版完整说明')
    expect(second.description).toBe('第二版完整说明')
  })

  it('按精确 definition keys 删除 Schema cache，不影响其他 thread', async () => {
    clearToolSchemaCache()
    const oldA = {
      ...integrationTool('thread A old', 1),
      definitionCacheKey: 'thread-a-definition',
    }
    const oldB = {
      ...integrationTool('thread B old', 1),
      definitionCacheKey: 'thread-b-definition',
    }
    await toolToAPISchema(oldA, schemaOptions)
    await toolToAPISchema(oldB, schemaOptions)

    const newA = { ...oldA, prompt: async () => 'thread A new' }
    const newB = { ...oldB, prompt: async () => 'thread B new' }
    deleteToolSchemaCache(['thread-a-definition'])

    const refreshedA = await toolToAPISchema(newA, schemaOptions)
    const preservedB = await toolToAPISchema(newB, schemaOptions)
    expect(refreshedA.description).toBe('thread A new')
    expect(preservedB.description).toBe('thread B old')
  })

  it('工具池稳定排序为 built-in、session-dynamic、MCP 三个分区', () => {
    const builtIn = { name: 'z-built-in' } as Tool
    const sessionDynamic = {
      name: 'a-session-dynamic',
      isSessionDynamic: true,
    } as Tool
    const mcp = { name: 'a-mcp', isMcp: true } as Tool

    expect(
      mergeAndFilterTools(
        [sessionDynamic, mcp, builtIn],
        [],
        'default',
      ).map(tool => tool.name),
    ).toEqual(['z-built-in', 'a-session-dynamic', 'a-mcp'])
  })

  it('实际内联渲染的 session dynamic 与 MCP 都关闭 built-in global prefix', () => {
    const builtIn = { name: 'built-in' } as Tool
    const sessionDynamic = {
      name: 'integration',
      isSessionDynamic: true,
    } as Tool
    const mcp = { name: 'mcp', isMcp: true } as Tool

    expect(needsToolBasedCacheMarkerForTools([builtIn], () => false)).toBe(
      false,
    )
    expect(
      needsToolBasedCacheMarkerForTools([sessionDynamic], () => false),
    ).toBe(true)
    expect(needsToolBasedCacheMarkerForTools([mcp], () => false)).toBe(true)
  })

  it('session dynamic 与 MCP 都 deferred 未渲染时不关闭 global prefix', () => {
    const tools = [
      { name: 'integration', isSessionDynamic: true },
      { name: 'mcp', isMcp: true },
    ] as Tool[]

    expect(needsToolBasedCacheMarkerForTools(tools, () => true)).toBe(false)
  })
})
