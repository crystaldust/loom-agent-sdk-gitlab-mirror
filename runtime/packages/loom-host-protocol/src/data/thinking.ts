import { z } from "zod"

/**
 * 思考预算档位。
 *  - off:    禁用 thinking（MAX_THINKING_TOKENS=0）
 *  - normal: CLI 默认（不注入 env，按 settings.alwaysThinkingEnabled 走）
 *  - high:   MAX_THINKING_TOKENS=32000，鼓励深度思考
 *  - max:    MAX_THINKING_TOKENS=64000，接近 ultrathink 体验
 *
 * 切换通常在下次启动 session 时生效（env 不能热改）。
 */
export const ThinkingLevelSchema = z.enum(["off", "normal", "high", "max"])
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>

/**
 * ThinkingLevel → MAX_THINKING_TOKENS env 值。
 * normal 不注入 env（由 CLI 走自身默认）。
 */
export const THINKING_BUDGET_TOKENS: Record<ThinkingLevel, number | undefined> = {
  off: 0,
  normal: undefined,
  high: 32000,
  max: 64000,
}
