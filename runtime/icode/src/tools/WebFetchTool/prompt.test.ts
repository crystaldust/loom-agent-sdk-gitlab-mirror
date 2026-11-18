import { describe, expect, it } from 'bun:test'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from '../ExternalCapabilitySearchTool/constants.js'
import { ExternalCapabilitySearchTool } from '../ExternalCapabilitySearchTool/ExternalCapabilitySearchTool.js'
import { WebFetchTool } from './WebFetchTool.js'
import { DESCRIPTION } from './prompt.js'

describe('WebFetch 私有 URL 路由提示', () => {
  it('工具池变化时保持字节稳定，并保留 discovery 与 MCP fallback', async () => {
    const promptWithDiscovery = await WebFetchTool.prompt({
      tools: [ExternalCapabilitySearchTool],
    } as never)
    const promptWithoutDiscovery = await WebFetchTool.prompt({
      tools: [],
    } as never)

    expect(promptWithDiscovery).toBe(promptWithoutDiscovery)
    expect(promptWithDiscovery).toContain('authenticated or private URLs')
    expect(promptWithDiscovery).toContain(
      `call ${EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME} first when it is available`,
    )
    expect(promptWithDiscovery).toContain(
      'otherwise, look for a specialized MCP tool',
    )
    const routingWarning = promptWithDiscovery.slice(0, -DESCRIPTION.length)
    expect(routingWarning).not.toContain('Google Docs')
    expect(routingWarning).not.toContain('Confluence')
    expect(routingWarning).not.toContain('Jira')
    expect(routingWarning).not.toContain('GitHub')
  })
})
