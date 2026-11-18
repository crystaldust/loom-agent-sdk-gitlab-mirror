import { z } from "zod"
import { UpdateAvailableSchema } from "../data/update.js"
export type { UpdateAvailable } from "../data/update.js"
export { UpdateAvailableSchema }

// ===== Webview → Host =====
export const TriggerUpdateSchema = z.object({ type: z.literal("triggerUpdate") })
export type TriggerUpdate = z.infer<typeof TriggerUpdateSchema>

export const SkipUpdateSchema = z.object({ type: z.literal("skipUpdate") })
export type SkipUpdate = z.infer<typeof SkipUpdateSchema>

export const ReloadWindowSchema = z.object({ type: z.literal("reloadWindow") })
export type ReloadWindow = z.infer<typeof ReloadWindowSchema>

export const CheckUpdateSchema = z.object({ type: z.literal("checkUpdate") })
export type CheckUpdate = z.infer<typeof CheckUpdateSchema>

// ===== Host → Webview =====
export const UpdateProgressSchema = z.object({
  type: z.literal("updateProgress"),
  percent: z.number(),           // 0-100；-1 表示无 content-length
  receivedBytes: z.number(),
  totalBytes: z.number(),        // 0 表示未知
})
export type UpdateProgress = z.infer<typeof UpdateProgressSchema>

export const UpdateStateSchema = z.object({
  type: z.literal("updateState"),
  state: z.enum(["idle", "downloading", "installing", "ready-to-reload"]),
})
export type UpdateState = z.infer<typeof UpdateStateSchema>

export const UpdateErrorSchema = z.object({
  type: z.literal("updateError"),
  reason: z.string(),
})
export type UpdateError = z.infer<typeof UpdateErrorSchema>

// ===== 域级 union =====
export const UpdateFromWebviewSchema = z.discriminatedUnion("type", [
  TriggerUpdateSchema,
  SkipUpdateSchema,
  ReloadWindowSchema,
  CheckUpdateSchema,
])
export type UpdateFromWebview = z.infer<typeof UpdateFromWebviewSchema>

export const UpdateFromExtensionSchema = z.discriminatedUnion("type", [
  UpdateAvailableSchema,
  UpdateProgressSchema,
  UpdateStateSchema,
  UpdateErrorSchema,
])
export type UpdateFromExtension = z.infer<typeof UpdateFromExtensionSchema>
