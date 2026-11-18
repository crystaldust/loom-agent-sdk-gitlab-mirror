import { z } from "zod"
import { TurnRecordSchema } from "../data/timing.js"

export type {
  TurnRecord,
  TurnStatus,
  TurnErrorCategory,
  ToolStatus,
  TokensBreakdown,
  ModelCallRecord,
  ToolCallRecord,
  SubagentRecord,
  TurnUserInput,
} from "../data/timing.js"
export {
  TurnRecordSchema,
  TurnStatusSchema,
  TurnErrorCategorySchema,
  ToolStatusSchema,
  TokensBreakdownSchema,
  ModelCallRecordSchema,
  ToolCallRecordSchema,
  SubagentRecordSchema,
  TurnUserInputSchema,
} from "../data/timing.js"

// ===== Host → Webview =====
export const TimingUpdateSchema = z.object({
  type: z.literal("timing:update"),
  payload: TurnRecordSchema,
  tabId: z.string(),
})
export type TimingUpdate = z.infer<typeof TimingUpdateSchema>

// ===== 域级 union =====
// timing 域目前只有 host → webview 一个方向（采集结果增量推）
export const TimingFromWebviewSchema = z.never()
export type TimingFromWebview = z.infer<typeof TimingFromWebviewSchema>

export const TimingFromExtensionSchema = z.discriminatedUnion("type", [TimingUpdateSchema])
export type TimingFromExtension = z.infer<typeof TimingFromExtensionSchema>
