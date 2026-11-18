import { z } from "zod"

/**
 * 通用 toast tone。host UI（loomx / loom-vscode webview）共享，避免双轨维护。
 *
 * 加新 tone 时务必更新两端的 toast 渲染组件（颜色 / 图标），否则会出现"tone 未渲染"的 fallback 路径。
 */
export const ToastToneSchema = z.enum(["success", "error", "info"])
export type ToastTone = z.infer<typeof ToastToneSchema>
