// MemoryScope 由 webview/memory.ts 的 zod schema 提供（单一来源）；这里 re-export
// 保持向后兼容的 API 形状，避免上层代码同时 import 两处。
export { MemoryScopeSchema as MEMORY_SCOPES_SCHEMA } from "../webview/memory.js"
export type { MemoryScope } from "../webview/memory.js"

/**
 * 写入格式。MVP 启用 'append'；'frontmatter' / 'structured' 留给未来 ai-curated。
 */
export const MEMORY_FORMATS = ["append", "frontmatter", "structured"] as const
export type MemoryFormat = typeof MEMORY_FORMATS[number]

/**
 * 维护者。MVP 启用 'user'；'ai' 留给未来自动归档场景。
 */
export const MEMORY_CURATORS = ["user", "ai"] as const
export type MemoryCurator = typeof MEMORY_CURATORS[number]

import type { MemoryScope } from "../webview/memory.js"

export interface MemoryTarget {
  scope: MemoryScope
  format: MemoryFormat
  /** 解析后的绝对路径 */
  path: string
  curator: MemoryCurator
}

export class MemoryNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MemoryNotFoundError"
  }
}

export class MemoryNotImplementedError extends Error {
  constructor(method: string) {
    super(`MemoryService.${method} not implemented yet (planned in PR2)`)
    this.name = "MemoryNotImplementedError"
  }
}
