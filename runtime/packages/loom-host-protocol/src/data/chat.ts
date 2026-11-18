import { z } from "zod"
import { ImageContextDataSchema } from "./imageContext.js"

export const ImageMediaTypeSchema = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"])

export const ImageBlockDataSchema = z.object({
  base64: z.string(),
  mediaType: ImageMediaTypeSchema,
  width: z.number().optional(),
  height: z.number().optional(),
  fileName: z.string().optional(),
})
export type ImageBlockData = z.infer<typeof ImageBlockDataSchema>

/**
 * 会话**持久化**里的图片形态：只存内容寻址的 ref，像素在 `~/.loom/image-store`
 * （spec 2026-08-05 §5.3）。
 *
 * ⚠️ 刻意与 ImageBlockData 分成两个 schema，别合并：ImageBlockData 同时服务 webview IPC，
 * 而 webview 沙箱里没有文件系统 —— 它发出来的必然是 base64，那个形状不能动。
 */
export const PersistedImageRefSchema = z.object({
  ref: z.string().min(1),
  mediaType: ImageMediaTypeSchema,
  /**
   * 解码后的字节数。**只写不读** —— sweep 的总量预算按 statSync 的真实文件大小算，这个字段
   * 纯属排查时肉眼看的。故刻意 optional：缺了它不该让一条本来有效的 ref 被判成畸形、
   * 进而把用户的图换成"本地缓存已失效"占位。
   */
  byteLength: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  fileName: z.string().optional(),
})
export type PersistedImageRef = z.infer<typeof PersistedImageRefSchema>

/**
 * 盘上可能读到的两种形态：新写的是 ref，存量会话是内联 base64。
 *
 * 只加不删的向后兼容演进：不做迁移脚本、不做批量转换 —— 存量会话下次被 save 时自然转成 ref。
 */
export const PersistedImageSchema = z.union([PersistedImageRefSchema, ImageBlockDataSchema])
export type PersistedImage = z.infer<typeof PersistedImageSchema>

/**
 * 盘上这条图片记录属于哪一档（**三宿主 SSOT**，见 cross-host-ssots.md #21 不变式四）。
 *
 * ⚠️ 必须是三档而不是「是 ref / 不是 ref」两档。此前的判别式只判 `typeof img.ref === "string"`，
 * 于是任何**畸形**条目（`{"ref":123}`、被截断的写入、手工改坏的 JSON）都落进 else 分支被当成
 * legacy 内联图原样透传 —— 而它没有 base64，webview 拿到的是 `data:image/png;base64,undefined`，
 * 内核 initialMessages 那边则整份 schema 校验失败、**整个会话恢复不了**。畸形必须显式成为一档。
 *
 * 两档的严格度**刻意不同**，别"顺手统一"：
 * - `ref` 走完整 schema —— 这个形状是我们自己写的，宽进只会让坏数据活得更久。
 * - `legacy` 只要求"真的拿得出像素"（base64 非空 + mediaType 是字符串），**不**校验
 *   mediaType 枚举：那是存量数据，可能来自更早的写入口径，为一个我们只做透传的字段把用户的
 *   图判成畸形、换成占位，是拿数据丢失换整洁。
 *
 * Kotlin `LoomIntelliJSessionStore.classifyPersistedImage` / C# `ClassifyPersistedImage` 必须
 * 逐条对位这三档与两档严格度。
 */
export type PersistedImageKind = "ref" | "legacy" | "malformed"
export function classifyPersistedImage(img: unknown): PersistedImageKind {
  if (PersistedImageRefSchema.safeParse(img).success) return "ref"
  const legacy = img as { base64?: unknown; mediaType?: unknown } | null
  if (typeof legacy?.base64 === "string" && legacy.base64 !== "" && typeof legacy.mediaType === "string") {
    return "legacy"
  }
  return "malformed"
}

export const ChatMessageDataSchema = z.object({
  id: z.string(),
  role: z.enum(["assistant", "user", "system"]),
  content: z.string(),
  timestamp: z.number(),
  isStreaming: z.boolean().optional(),
  images: z.array(ImageBlockDataSchema).optional(),
  imageContext: ImageContextDataSchema.optional(),
})
export type ChatMessageData = z.infer<typeof ChatMessageDataSchema>

export const ToolCardDataSchema = z.object({
  toolUseId: z.string(),
  toolName: z.string(),
  input: z.record(z.unknown()),
  status: z.enum(["running", "completed", "error", "cancelled"]),
  result: z.string().optional(),
  isError: z.boolean().optional(),
  // 后台任务（命令转后台后跑完）的输出文件路径。由 task_notification 回填，
  // 供卡片渲染"查看输出"入口。普通前台命令不带。
  backgroundOutputFile: z.string().optional(),
  // ACP 富展示透传（title/kind/locations/diff，opaque record；无 ACP 会话不带）。
  // webview 有则优先用、缺省回落现状渲染（spec docs/specs/2026-07-02-acp-dialect-codec-design.md §4 b2）
  presentation: z.record(z.unknown()).optional(),
  timestamp: z.number(),
  imageContext: ImageContextDataSchema.optional(),
})
export type ToolCardData = z.infer<typeof ToolCardDataSchema>

// toolCardUpdate 是 ToolCardData 的部分更新（toolUseId 必填）
export const ToolCardUpdateDataSchema = ToolCardDataSchema.partial().extend({
  toolUseId: z.string(),
})
export type ToolCardUpdateData = z.infer<typeof ToolCardUpdateDataSchema>

export const ThinkingDataSchema = z.object({
  id: z.string(),
  content: z.string(),
  isStreaming: z.boolean(),
  timestamp: z.number(),
})
export type ThinkingData = z.infer<typeof ThinkingDataSchema>

export const FileChangeDataSchema = z.object({
  file: z.string(),
  action: z.enum(["edit", "create", "read"]),
  additions: z.number().optional(),
  deletions: z.number().optional(),
})
export type FileChangeData = z.infer<typeof FileChangeDataSchema>

// 不是消息 schema，是 timeline 内部聚合形状（src/history/sessionStore 用）
export const ChangeSummaryDataSchema = z.object({
  files: z.array(FileChangeDataSchema),
  timestamp: z.number(),
  // 与产生该摘要的 toolCard 建立稳定配对；legacy 会话缺失时保守降级为不跨工具卡分组。
  toolUseId: z.string().optional(),
})
export type ChangeSummaryData = z.infer<typeof ChangeSummaryDataSchema>

// Task 列表项（webview UI 用）
export const TaskItemDataSchema = z.object({
  id: z.string(),
  subject: z.string(),
  description: z.string().optional(),
  status: z.enum(["pending", "in_progress", "completed"]),
})
export type TaskItemData = z.infer<typeof TaskItemDataSchema>
