import { feature } from 'bun:bundle'
import partition from 'lodash-es/partition.js'
import uniqBy from 'lodash-es/uniqBy.js'
import { COORDINATOR_MODE_ALLOWED_TOOLS } from '../constants/tools.js'
import { ASK_KNOWLEDGE_BASE_TOOL_NAME } from '../tools/AskKnowledgeBaseTool/constants.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from '../tools/ExternalCapabilitySearchTool/constants.js'
import { isMcpTool } from '../services/mcp/utils.js'
import type { Tool, ToolPermissionContext, Tools } from '../Tool.js'

// These tools have a stable schema but depend on main-loop-only state: the
// knowledge-base query owns the main loop's retrieval budget, and external
// capability discovery reads the main session's IntegrationTool pool. Keep this
// narrower than ALL_AGENT_DISALLOWED_TOOLS: that set also contains controls
// whose restrictions are specific to Agent/hook execution rather than forks.
const WORKER_MAIN_LOOP_ONLY_TOOLS = new Set([
  ASK_KNOWLEDGE_BASE_TOOL_NAME,
  EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME,
])

// MCP tool name suffixes for PR activity subscription. These are lightweight
// orchestration actions the coordinator calls directly rather than delegating
// to workers. Matched by suffix since the MCP server name prefix may vary.
const PR_ACTIVITY_TOOL_SUFFIXES = [
  'subscribe_pr_activity',
  'unsubscribe_pr_activity',
]

export function isPrActivitySubscriptionTool(name: string): boolean {
  return PR_ACTIVITY_TOOL_SUFFIXES.some(suffix => name.endsWith(suffix))
}

// M1.9 stub: 原 COORDINATOR_MODE 动态 require，src/coordinator/ 已删
const coordinatorModeModule = null;

/**
 * Filters a tool array to the set allowed in coordinator mode.
 * Shared between the REPL path (mergeAndFilterTools) and the headless
 * path (main.tsx) so both stay in sync.
 *
 * PR activity subscription tools are always allowed since subscription
 * management is orchestration.
 */
export function applyCoordinatorToolFilter(tools: Tools): Tools {
  return tools.filter(
    t =>
      COORDINATOR_MODE_ALLOWED_TOOLS.has(t.name) ||
      isPrActivitySubscriptionTool(t.name),
  )
}

/**
 * Workers and subagents may inherit the parent's stable tools for prompt-cache
 * reuse, but session-owned and main-loop-only tools must remain on the parent.
 */
export function filterSessionDynamicToolsForWorker(tools: Tools): Tools {
  return tools.filter(
    tool =>
      tool.isSessionDynamic !== true &&
      !WORKER_MAIN_LOOP_ONLY_TOOLS.has(tool.name),
  )
}

/**
 * Session-dynamic IntegrationTool 只能覆盖同名的本地集成能力；合并后所有
 * 非 session-dynamic 工具的 name 和 aliases 都受保护，比较大小写无关。
 */
export function filterIntegrationToolsAgainstNonIntegrationTools(
  integrationTools: Tools,
  nonIntegrationTools: Tools,
): Tools {
  const reservedNames = new Set(
    nonIntegrationTools
      .flatMap(tool => [tool.name, ...(tool.aliases ?? [])])
      .map(name => name.toLowerCase()),
  )
  return integrationTools.filter(
    tool =>
      ![tool.name, ...(tool.aliases ?? [])].some(name =>
        reservedNames.has(name.toLowerCase()),
      ),
  )
}

/**
 * Pure function that merges tool pools and applies coordinator mode filtering.
 *
 * Lives in a React-free file so print.ts can import it without pulling
 * react/ink into the SDK module graph. The useMergedTools hook delegates
 * to this function inside useMemo.
 *
 * @param initialTools - Extra tools to include (built-in + startup MCP from props).
 * @param assembled - Tools from assembleToolPool (built-in + MCP, deduped).
 * @param mode - The permission context mode.
 * @returns Merged, deduplicated, and coordinator-filtered tool array.
 */
export function mergeAndFilterTools(
  initialTools: Tools,
  assembled: Tools,
  mode: ToolPermissionContext['mode'],
): Tools {
  // Merge initialTools on top - they take precedence in deduplication.
  // initialTools may include built-in tools (from getTools() in REPL.tsx) which
  // overlap with assembled tools. uniqBy handles this deduplication.
  // initialTools 可带尚未同步到 appState.mcp 的 startup MCP。先合并全部
  // 非 session-dynamic 工具再过滤 IntegrationTool，避免大小写/alias 冲突在
  // exact-name uniqBy 之后遗漏；随后保持 built-in、integration、MCP 分区。
  const merged = uniqBy([...initialTools, ...assembled], 'name')
  const [sessionDynamic, nonSessionDynamic] = partition(
    merged,
    tool => tool.isSessionDynamic === true,
  )
  const protectedSessionDynamic = filterIntegrationToolsAgainstNonIntegrationTools(
    sessionDynamic,
    nonSessionDynamic,
  )
  // Partition-sort for prompt-cache stability (same as assembleToolPool):
  // built-ins must stay a contiguous prefix for the server's cache policy.
  const [mcp, builtIn] = partition(nonSessionDynamic, isMcpTool)
  const byName = (a: Tool, b: Tool) => a.name.localeCompare(b.name)
  const tools = [
    ...builtIn.sort(byName),
    ...protectedSessionDynamic.sort(byName),
    ...mcp.sort(byName),
  ]

  if (feature('COORDINATOR_MODE') && coordinatorModeModule) {
    if (coordinatorModeModule.isCoordinatorMode()) {
      return applyCoordinatorToolFilter(tools)
    }
  }

  return tools
}
