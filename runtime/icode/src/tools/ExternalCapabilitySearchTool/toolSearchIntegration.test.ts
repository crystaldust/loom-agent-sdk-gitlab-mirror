import { describe, expect, it } from 'bun:test'
import { findToolByName, type Tools } from '../../Tool.js'
import { ToolSearchTool } from '../ToolSearchTool/ToolSearchTool.js'
import { ExternalCapabilitySearchTool } from './ExternalCapabilitySearchTool.js'
import { contextWithTools, fakeExternalTool } from './testHelpers.js'

describe('external capability search 与 ToolSearch 的两级发现', () => {
  const tools: Tools = [
    ToolSearchTool,
    ExternalCapabilitySearchTool,
    fakeExternalTool({
      name: 'jira-work-items',
      summary: 'Jira issue query',
      source: 'integration',
    }),
  ]

  it('发现只返回普通 JSON 和 select，ToolSearch 才生成唯一 reference', async () => {
    const discovered = await ExternalCapabilitySearchTool.call(
      { provider: 'Jira', capability: 'issue read', access: 'read', authorization: 'required' },
      contextWithTools(tools),
      undefined as never,
      undefined as never,
    )

    expect(discovered.data).toMatchObject({
      matches: [
        {
          toolName: 'jira-work-items',
          source: 'integration',
        },
      ],
      reason: 'dedicated_match',
      toolSearchQuery: 'select:jira-work-items',
    })
    const discoveryBlock =
      ExternalCapabilitySearchTool.mapToolResultToToolResultBlockParam(
        discovered.data,
        'discovery-1',
      )
    expect(typeof discoveryBlock.content).toBe('string')
    expect(JSON.parse(discoveryBlock.content as string)).toEqual(discovered.data)
    expect(JSON.stringify(discoveryBlock)).not.toContain('tool_reference')

    const selected = await ToolSearchTool.call(
      { query: discovered.data.toolSearchQuery!, max_results: 3 },
      contextWithTools(tools),
      undefined as never,
      undefined as never,
    )
    const selectedBlock = ToolSearchTool.mapToolResultToToolResultBlockParam(
      selected.data,
      'search-1',
    )
    expect(selected.data.matches).toEqual(['jira-work-items'])
    expect(selectedBlock.content).toEqual([
      { type: 'tool_reference', tool_name: 'jira-work-items' },
    ])
  })

  it('standard mode 从同一最终工具池按发现名称取得工具，不生成 reference', async () => {
    const discovered = await ExternalCapabilitySearchTool.call(
      { provider: 'Jira', capability: 'issue read', access: 'read', authorization: 'required' },
      contextWithTools(tools),
      undefined as never,
      undefined as never,
    )
    const toolName = discovered.data.matches[0]?.toolName

    expect(toolName).toBe('jira-work-items')
    expect(findToolByName(tools, toolName!)).toBe(tools[2])
    expect(
      JSON.stringify(
        ExternalCapabilitySearchTool.mapToolResultToToolResultBlockParam(
          discovered.data,
          'standard-discovery-1',
        ),
      ),
    ).not.toContain('tool_reference')
  })

  it('bare-name 兼容查询不把下划线 MCP 名称折叠到连字符 IntegrationTool', async () => {
    const hyphenIntegration = {
      ...fakeExternalTool({
        name: 'get-issue',
        summary: 'get issue',
        source: 'integration',
      }),
      shouldDefer: true,
    }
    const underscoreMcp = {
      ...fakeExternalTool({
        name: 'get_issue',
        summary: 'get issue',
        source: 'mcp',
        mcpInfo: { serverName: 'sdk', toolName: 'get_issue' },
      }),
      shouldDefer: true,
    }
    const collisionTools: Tools = [
      ToolSearchTool,
      hyphenIntegration,
      underscoreMcp,
    ]

    const selected = await ToolSearchTool.call(
      { query: 'get_issue', max_results: 5 },
      contextWithTools(collisionTools),
      undefined as never,
      undefined as never,
    )

    expect(selected.data.matches).toEqual(['get_issue'])
  })
})
