import { z } from "zod"

// 注意：MemoryScope 已在 shared/memoryTarget.ts 定义为 TS const enum。
// 这里用 zod 重新定义同样的 enum，保持值一致。
// 如未来 shared/memoryTarget.ts 加了 zod schema 可改为 import。

export const MemoryScopeSchema = z.enum(["user", "project", "project_local", "auto"])
export type MemoryScope = z.infer<typeof MemoryScopeSchema>
