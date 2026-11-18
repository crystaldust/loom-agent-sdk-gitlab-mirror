// ADE 能力快照协议 SSOT（data 层）。
//
// 关系说明（避免与 webview 层混淆）：
// - 本文件是 ade_capabilities 领域对象的载荷 schema + 已知取值常量（KNOWN_MULTIMODAL_SUPPORT）
//   的单一来源；`multimodal` 一律 z.string() 走 forward-compat，已知值只在常量里枚举、不进
//   schema enum，老宿主收到新值不 parse fail（对齐 errorNotice.ts 的 code/severity 处置）。
// - 面向 IPC 的「宿主 → webview」消息 envelope 在 `../webview/capabilities.ts`
//   （AdeCapabilitiesMessageSchema，`type:"adeCapabilities"`）。
// - 内核 → 宿主的 wire 事件在 `../app-server/v1/events.ts`（AdeCapabilitiesEventSchema，
//   `type:"ade_capabilities"`，不含 timestamp——timestamp 由各宿主 translator 在 post 时注入）。
//
// 语义（spec 2026-08-04-multimodal-client-orchestration §5）：
//   supported   = ADE 具备图片理解能力且服务端已实现两阶段解析契约 → 放行附图
//   unsupported = ADE 明确不支持图片 → webview 门控附图入口，已附图片由内核出站守卫剥除
//   unknown     = 旧服务端未广告 / 尚未握手 / env 退路开启 → 按 legacy 放行（初始默认值）
import { z } from "zod"

/** 已知 multimodal 取值（forward-compat：schema 用 z.string()，新值不进 enum）。 */
export const KNOWN_MULTIMODAL_SUPPORT = ["supported", "unsupported", "unknown"] as const
export type KnownMultimodalSupport = (typeof KNOWN_MULTIMODAL_SUPPORT)[number]

/** 宿主 → webview 的能力快照载荷。data 层，无 IPC envelope。 */
export const AdeCapabilitiesDataSchema = z.object({
  multimodal: z.string(), // forward-compat，不用 z.enum
  timestamp: z.number(),
})
export type AdeCapabilitiesData = z.infer<typeof AdeCapabilitiesDataSchema>
