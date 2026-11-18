/**
 * Webview → Host IPC 分发域映射 SSOT。
 *
 * "domain" 决定一个消息类型属于哪个运行时分区：
 *   - "agent":  发到 agentRuntime（所有宿主的主处理器）
 *   - "mcp":    mcp:* 前缀，IntelliJ 单独路由到 LoomIntelliJMcpRuntime，
 *               VS 由 LoomAgentRuntime 统一处理（已知合法架构差异）
 *   - "memory": memory:* 前缀，IntelliJ 单独路由到 LoomIntelliJMemoryRuntime，
 *               VS 由 LoomAgentRuntime 统一处理（已知合法架构差异）
 *   - "plugin": pluginMgr:* 前缀，所有宿主路由到 pluginManagerRuntime
 *
 * 宿主路由实现可以用「前缀匹配」代替逐 type 枚举，只要路由结果与此表一致即可。
 *
 * 覆盖范围：16 个非 agent 前缀 type（plugin: 4, mcp: 9, memory: 3）。
 * agent 域条目由 parity test 从 FromWebviewSchema 动态枚举，无需手动列举。
 */
export type WebviewDispatchDomain = "agent" | "mcp" | "memory" | "plugin"

export interface WebviewDispatchEntry {
  type: string
  domain: WebviewDispatchDomain
}

export const WEBVIEW_DISPATCH_DOMAINS: WebviewDispatchEntry[] = [
  // plugin 域（4 条）—— pluginMgr:* 已进入 FromWebviewSchema；这里仅记录跨宿主路由 domain。
  { type: "pluginMgr:list",                      domain: "plugin" },
  { type: "pluginMgr:op",                        domain: "plugin" },
  { type: "pluginMgr:openEnabledCommandSources",  domain: "plugin" },
  { type: "pluginMgr:listAvailable",             domain: "plugin" },
  // mcp 域（9 条）—— 来自 packages/loom-host-protocol/src/webview/mcp.ts McpFromWebviewSchema
  { type: "mcp:ready",          domain: "mcp" },
  { type: "mcp:reload",         domain: "mcp" },
  { type: "mcp:setDisabled",    domain: "mcp" },
  { type: "mcp:reconnectServer",domain: "mcp" },
  { type: "mcp:openOAuthUrl",   domain: "mcp" },
  { type: "mcp:loadServer",     domain: "mcp" },
  { type: "mcp:saveServer",     domain: "mcp" },
  { type: "mcp:deleteServer",   domain: "mcp" },
  { type: "mcp:setActiveTab",   domain: "mcp" },
  // memory 域（3 条）—— 来自 packages/loom-host-protocol/src/webview/memory.ts MemoryFromWebviewSchema
  { type: "memory:write",       domain: "memory" },
  { type: "memory:undo",        domain: "memory" },
  { type: "memory:list-recent", domain: "memory" },
]
