import { z } from 'zod/v4'
import {
  buildTool,
  type Tool,
  type Tools,
  type ToolUseContext,
} from '../../Tool.js'

export function fakeExternalTool(options: {
  name: string
  summary?: string
  description?: string
  source: 'integration' | 'mcp'
  mcpInfo?: { serverName: string; toolName: string }
}): Tool {
  const description = options.description ?? options.summary ?? options.name
  return buildTool({
    name: options.name,
    ...(options.summary !== undefined
      ? { catalogSummary: options.summary, searchHint: options.summary }
      : {}),
    ...(options.source === 'integration'
      ? { isSessionDynamic: true as const }
      : { isMcp: true as const, mcpInfo: options.mcpInfo! }),
    maxResultSizeChars: 1_000,
    isReadOnly: () => true,
    async description() {
      return description
    },
    async prompt() {
      return description
    },
    get inputSchema() {
      return z.strictObject({})
    },
    get outputSchema() {
      return z.strictObject({})
    },
    async call() {
      return { data: {} }
    },
    renderToolUseMessage() {
      return null
    },
    mapToolResultToToolResultBlockParam(_output, toolUseID) {
      return { type: 'tool_result', tool_use_id: toolUseID, content: '{}' }
    },
  })
}

export function contextWithTools(tools: Tools): ToolUseContext {
  return { options: { tools } } as ToolUseContext
}
