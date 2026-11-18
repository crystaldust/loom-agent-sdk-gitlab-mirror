import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import type { Tools } from '../Tool.js'
import type { Message } from '../types/message.js'
import { ADE_SUBSESSION_TOOL_NAME } from '../tools/AdeSubsessionTool/constants.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from '../tools/ExternalCapabilitySearchTool/constants.js'
import { getToolDescription } from '../tools/ToolSearchTool/search.js'

const MAX_EMPTY_DISCOVERY_ROUNDS = 3

export const EXTERNAL_DISCOVERY_STOP_MESSAGE =
  '连续几轮检索都没有找到匹配的外部能力，已停止重复搜索。本次请求尚未完成；请确认目标系统及可用连接，或补充所需操作后继续。'

// Only catalog identity/metadata participates. A newly allocated tools array,
// reordered entries, or a changed search phrase is not a new capability.
async function catalogIdentity(tools: Tools): Promise<string | undefined> {
  try {
    const entries = await Promise.all(tools
      .filter(tool => tool.isSessionDynamic || tool.isMcp || tool.name === ADE_SUBSESSION_TOOL_NAME)
      .map(async tool => {
        let readOnly: boolean | undefined
        try { readOnly = tool.isReadOnly({} as never) === true } catch { /* same unknown-access behavior as routing */ }
        return JSON.stringify([
          tool.name, tool.definitionCacheKey, tool.isSessionDynamic, tool.isMcp,
          tool.catalogSummary, tool.searchHint, tool.mcpInfo?.serverName, tool.mcpInfo?.toolName,
          await getToolDescription(tool, tools), readOnly,
        ])
      }))
    return JSON.stringify(entries.sort())
  } catch {
    // An unreadable catalog cannot establish that capabilities are unchanged.
    return undefined
  }
}

function isEmptyDiscoveryResult(content: unknown): boolean {
  if (typeof content !== 'string') return false
  try {
    const output: unknown = JSON.parse(content)
    return typeof output === 'object' && output !== null &&
      'matches' in output && Array.isArray(output.matches) && output.matches.length === 0 &&
      'reason' in output && (output.reason === 'unsupported_write' || output.reason === 'no_available_capability')
  } catch {
    // Invalid/error results do not prove that capability discovery ran.
    return false
  }
}

/** Request-local budget; compaction must not reconstruct it from history. */
export class ExternalDiscoveryGuard {
  private emptyRounds = 0
  private catalog: string | undefined

  constructor(private tools: Tools) {}

  reset(): void {
    this.emptyRounds = 0
    this.catalog = undefined
  }

  async refreshTools(tools: Tools): Promise<void> {
    this.tools = tools
    if (this.emptyRounds === 0) return
    const next = await catalogIdentity(tools)
    if (next === undefined || next !== this.catalog) this.reset()
    this.catalog = next
  }

  async recordBatch(calls: readonly ToolUseBlock[], messages: readonly Message[]): Promise<void> {
    // Count model rounds, not individual calls: one parallel batch is one try.
    // Mixed work and successful discovery break this narrowly scoped sequence.
    if (calls.length === 0 || calls.some(call => call.name !== EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME)) {
      this.reset()
      return
    }
    const results = messages.flatMap(message => message.type === 'user' && Array.isArray(message.message.content)
      ? message.message.content.filter(block => block.type === 'tool_result') : [])
    const allEmpty = calls.every(call => {
      const matching = results.filter(result => result.tool_use_id === call.id)
      return matching.length === 1 && !matching[0]!.is_error && isEmptyDiscoveryResult(matching[0]!.content)
    })
    if (!allEmpty) {
      this.reset()
      return
    }
    if (this.emptyRounds === 0) {
      this.catalog = await catalogIdentity(this.tools)
      if (this.catalog === undefined) return
    }
    this.emptyRounds++
  }

  get shouldStop(): boolean {
    return this.emptyRounds >= MAX_EMPTY_DISCOVERY_ROUNDS
  }

  get emptyRoundCount(): number {
    return this.emptyRounds
  }
}
