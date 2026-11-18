/** OpenAI Chat Completions 最小类型面（隧道方言，spec §3/§4）：只声明转换器读到的字段，其余字段原样透传不建模 */
export interface OpenAiToolCallDelta {
  index: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}
export interface OpenAiChunkChoice {
  index: number
  /** reasoning_content：推理模型（DeepSeek-R1 / GLM / QwQ 系）thinking 增量，OpenAI 方言扩展字段（B8 入向合成） */
  delta: { content?: string | null; reasoning_content?: unknown; tool_calls?: OpenAiToolCallDelta[]; role?: string }
  finish_reason?: string | null
}
export interface OpenAiUsage {
  prompt_tokens?: number
  completion_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number }
}
export interface OpenAiChunk {
  id?: string
  object?: string
  model?: string
  choices?: OpenAiChunkChoice[]
  usage?: OpenAiUsage | null
}
/** Anthropic 流事件（合成目标）：type 驱动，其余字段按事件类型自由形状 */
export type AnthropicStreamEvent = { type: string } & Record<string, unknown>
