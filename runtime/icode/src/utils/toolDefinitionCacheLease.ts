const TOOL_DEFINITION_CACHE_LEASE = Symbol('tool-definition-cache-lease')

export type ToolDefinitionCacheLease = {
  active: boolean
}

type ToolWithDefinitionCacheLease = {
  [TOOL_DEFINITION_CACHE_LEASE]?: ToolDefinitionCacheLease
}

export function createToolDefinitionCacheLease(): ToolDefinitionCacheLease {
  return { active: true }
}

export function revokeToolDefinitionCacheLease(
  lease: ToolDefinitionCacheLease | undefined,
): void {
  if (lease) lease.active = false
}

export function attachToolDefinitionCacheLease<T extends object>(
  tool: T,
  lease: ToolDefinitionCacheLease | undefined,
): T {
  if (!lease) return tool
  Object.defineProperty(tool, TOOL_DEFINITION_CACHE_LEASE, {
    value: lease,
    enumerable: true,
    configurable: false,
    writable: false,
  })
  return tool
}

/**
 * 普通静态/MCP Tool 没有 lease，保持既有可缓存语义；session-dynamic Tool 的
 * runtime 撤销 lease 后仍可完成当次 schema/description 生成，但不得写回全局 cache。
 */
export function canCacheToolDefinition(tool: object): boolean {
  return (tool as ToolWithDefinitionCacheLease)[TOOL_DEFINITION_CACHE_LEASE]?.active !== false
}
