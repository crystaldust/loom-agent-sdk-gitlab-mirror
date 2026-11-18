import { z } from "zod"
import { MemoryScopeSchema } from "../data/memory.js"
export type { MemoryScope } from "../data/memory.js"
export { MemoryScopeSchema }

// ===== Webview → Host =====
export const MemoryWriteSchema = z.object({
  type: z.literal("memory:write"),
  scope: MemoryScopeSchema,
  content: z.string(),
})

export const MemoryUndoSchema = z.object({
  type: z.literal("memory:undo"),
  undoToken: z.string(),
})

export const MemoryListRecentSchema = z.object({
  type: z.literal("memory:list-recent"),
  limit: z.number().optional(),
})

// ===== Host → Webview =====
// memory:open-dialog 已删除（2026-07-10）：该消息自诞生起从未接线（无任何宿主发送、
// webview 无处理器），MemoryDialog 移除后彻底失去目标消费者。留着会让协议校验通过
// 但 UI 静默无响应。
export const MemoryRecentSchema = z.object({
  type: z.literal("memory:recent"),
  data: z.array(z.object({
    undoToken: z.string(),
    scope: MemoryScopeSchema,
    path: z.string(),
    contentPreview: z.string(),
    writtenAt: z.number(),
    expired: z.boolean(),
  })),
})

export const MemoryOpenRecentSidebarSchema = z.object({
  type: z.literal("memory:open-recent-sidebar"),
})

// ===== 域级 union =====
export const MemoryFromWebviewSchema = z.discriminatedUnion("type", [
  MemoryWriteSchema,
  MemoryUndoSchema,
  MemoryListRecentSchema,
])
export type MemoryFromWebview = z.infer<typeof MemoryFromWebviewSchema>

export const MemoryFromExtensionSchema = z.discriminatedUnion("type", [
  MemoryRecentSchema,
  MemoryOpenRecentSidebarSchema,
])
export type MemoryFromExtension = z.infer<typeof MemoryFromExtensionSchema>
