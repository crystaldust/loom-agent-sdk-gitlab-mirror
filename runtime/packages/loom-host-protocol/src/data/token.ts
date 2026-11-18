import { z } from "zod"

export const TokenUsageEventSchema = z.object({
  type: z.literal("token_usage"),
  sessionId: z.string(),
  current: z.number(),
  threshold: z.number(),
  warning: z.enum(["approaching", "critical"]).optional(),
  /** pre_call=ModelCall 起点信号；turn_end=turn 末纯 context 快照（不得开启 ModelCall）。缺省按 pre_call（旧 binary 兼容） */
  phase: z.enum(["pre_call", "turn_end"]).optional(),
  byRole: z.object({
    system: z.number(),
    messages: z.number(),
    tools: z.number(),
    output: z.number(),
  }).optional(),
  costUsd: z.number().optional(),
  cacheHitRate: z.number().optional(),
  model: z.string().optional(),
})
export type TokenUsageEvent = z.infer<typeof TokenUsageEventSchema>

export const ApiUsageDataSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheCreationInputTokens: z.number().optional(),
  cacheReadInputTokens: z.number().optional(),
})
export type ApiUsageData = z.infer<typeof ApiUsageDataSchema>

export const ApiUsageEventSchema = z.object({
  type: z.literal("api_usage"),
  usage: ApiUsageDataSchema,
  model: z.string().optional(),
})
export type ApiUsageEvent = z.infer<typeof ApiUsageEventSchema>
