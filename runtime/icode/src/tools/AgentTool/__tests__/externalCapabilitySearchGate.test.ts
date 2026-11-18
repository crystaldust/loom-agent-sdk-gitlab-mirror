import '../AgentTool.js'
import { describe, expect, it } from 'bun:test'
import { filterToolsForAgent } from '../agentToolUtils.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from '../../ExternalCapabilitySearchTool/constants.js'

describe('external_capability_search 对所有 Agent 路径不可见', () => {
  const externalCapabilitySearch = {
    name: EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME,
  } as never
  const read = { name: 'Read' } as never
  const names = (tools: readonly { name: string }[]) => tools.map(tool => tool.name)

  it('异步内置 Agent', () => {
    expect(
      names(
        filterToolsForAgent({
          tools: [externalCapabilitySearch, read],
          isBuiltIn: true,
          isAsync: true,
        }),
      ),
    ).toEqual(['Read'])
  })

  it('同步内置 Agent', () => {
    expect(
      names(
        filterToolsForAgent({
          tools: [externalCapabilitySearch, read],
          isBuiltIn: true,
          isAsync: false,
        }),
      ),
    ).toEqual(['Read'])
  })

  it('同步自定义 Agent', () => {
    expect(
      names(
        filterToolsForAgent({
          tools: [externalCapabilitySearch, read],
          isBuiltIn: false,
          isAsync: false,
        }),
      ),
    ).toEqual(['Read'])
  })

  it('plan Agent', () => {
    expect(
      names(
        filterToolsForAgent({
          tools: [externalCapabilitySearch, read],
          isBuiltIn: true,
          isAsync: false,
          permissionMode: 'plan',
        }),
      ),
    ).toEqual(['Read'])
  })
})
