import { errorMessage } from '../../utils/errors.js'
import type { OpenAiUsage } from './types.js'
import { ContentFilterError, isContentFilterFinishReason } from './contentFilter.js'

export function assertValidPrimaryContent(content: unknown): void {
  if (content != null && typeof content !== 'string') {
    throw new Error('[llmTunnel] invalid content type (expected string or null)')
  }
}

/** 主增量容器与已知正文一起校验；null/缺失和未知扩展字段仍兼容。 */
export function assertValidPrimaryDelta(delta: unknown): void {
  if (delta == null) return
  if (typeof delta !== 'object' || Array.isArray(delta)) {
    throw new Error('[llmTunnel] invalid delta type (expected object or null)')
  }
  assertValidPrimaryContent((delta as Record<string, unknown>).content)
}

/** finish_reason → stop_reason（spec §5 映射基线）；未知值保守归 end_turn */
export function mapFinishReason(fr: string | null | undefined): string {
  if (isContentFilterFinishReason(fr)) return 'refusal'
  switch (fr) {
    case 'tool_calls': return 'tool_use'
    case 'length': return 'max_tokens'
    default: return 'end_turn'
  }
}

export function mapUsage(u: OpenAiUsage | null | undefined): Record<string, number> {
  return {
    input_tokens: u?.prompt_tokens ?? 0,
    output_tokens: u?.completion_tokens ?? 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: u?.prompt_tokens_details?.cached_tokens ?? 0,
  }
}

/**
 * `function.arguments` → JSON 文本片段。**入向四处散点共用这一份**
 * （inbound.toolCallsToBlocks / stream.ts 的缓冲与 input_json_delta / chunkAccumulator.feed）。
 *
 * 为什么需要：同一个函数里 `function.name` 有 `typeof !== 'string'` 的 fail-closed 拦截、
 * `delta.content` / `delta.reasoning_content` 也都有 `typeof === 'string'` 守卫，唯独
 * `arguments` 一直是裸 truthiness。OpenAI 兼容上游若发**对象形态**的 arguments：
 *   - 这里 `JSON.parse(obj)` 先被 String 强转成 "[object Object]" 再解析 → 抛
 *   - 流式路 `args += obj` 拼成 "[object Object]" → 坏 JSON
 *   - `partial_json` 标称 string 实为对象 → SDK 累积器拼出坏 JSON
 * 三种形态都是「每一次工具调用都坏」，且报错点（JSON 解析失败）离根因很远。
 *
 * 取向与 R8 同源：对象形态能无损承载就承载（就地序列化），不一律抛错 —— 抛错等于让整轮
 * 工具调用死掉。抛错只留给既非 string 也非 object 的形态（数字 / 布尔），那种没有合理解释。
 *
 * ⚠️ 调用方保留各自原有的 truthiness 前置判定（`if (tc.function?.arguments)`），所以
 * undefined / null / '' 走不到这里 —— 零回归的边界就在那道判定上，别把它删了「顺手统一」。
 * ⚠️ 流式（stream.ts）与非流式（chunkAccumulator.ts）对同一帧序列必须同判，故两路共用本函数，
 * 别在任一侧另写一份（那正是这批 LOOM PATCH 一直在治的两路分叉）。
 */
export function coerceToolArgumentsFragment(raw: unknown, label: string): string {
  if (typeof raw === 'string') return raw
  if (raw !== null && typeof raw === 'object') {
    try {
      return JSON.stringify(raw) ?? ''
    } catch (e) {
      throw new Error(`[llmTunnel] tool_call arguments for ${label} not serializable: ${errorMessage(e)}`)
    }
  }
  throw new Error(
    `[llmTunnel] tool_call arguments for ${label} has unsupported type ${typeof raw} (expected JSON string or object)`,
  )
}

/** tool_calls → tool_use 块；arguments 非法 JSON 按运行时边界 fail-closed 抛可解释错误（icode-kernel 规则：
 *  别把协议违规洗成空值让根因隐身），SDK 层会把 fetch 抛错当连接错误进入重试。 */
function toolCallsToBlocks(toolCalls: any[]): Array<Record<string, unknown>> {
  return toolCalls.map((tc, index) => {
    if (typeof tc.function?.name !== 'string' || tc.function.name === '') {
      throw new Error('[llmTunnel] tool_calls entry missing function.name')
    }
    let input: unknown
    try {
      input = tc.function?.arguments
        ? JSON.parse(coerceToolArgumentsFragment(tc.function.arguments, String(tc.function?.name)))
        : {}
    } catch (e) {
      throw new Error(`[llmTunnel] invalid tool_calls arguments for ${String(tc.function?.name)}: ${errorMessage(e)}`)
    }
    // id 缺失兜底 tu_<index>（与流式 stream.ts / chunkAccumulator.build() 同格式）：出向以空 id
    // 配对必 400；此路径服务 completionFromResult 直传 completion（未经 chunkAccumulator 聚合）场景。
    const id = typeof tc.id === 'string' && tc.id !== '' ? tc.id : `tu_${index}`
    return { type: 'tool_use', id, name: tc.function?.name, input }
  })
}

/** 完整 chat.completion → 完整 Anthropic Message（spec §5 入向非流式） */
export function openAiCompletionToAnthropicMessage(c: Record<string, unknown>): Record<string, unknown> {
  const choice = (c as any).choices?.[0]
  if (!choice || typeof choice !== 'object') throw new Error('[llmTunnel] completion missing choices[0]')
  // n>1 方言防内容串拼：非流式单发响应按协议只应有一个 choice，choice.index !== 0 说明上游
  // 违反此假设——与流式两处忽略非 0 不同，这里没有其它 choice 可继续消费，fail-closed 抛错
  // 比静默忽略更利于暴露上游异常（流式忽略是为了不中断已在跑的会话，非流式无此顾虑）。
  if (typeof choice.index === 'number' && choice.index !== 0) {
    throw new Error(`[llmTunnel] completion choice.index (${choice.index}) !== 0: multi-choice responses not supported`)
  }
  const m = choice.message
  if (m === null || typeof m !== 'object') throw new Error('[llmTunnel] completion choice missing message')
  assertValidPrimaryContent(m.content)
  const content: Array<Record<string, unknown>> = []
  // reasoning_content → thinking 块先行（B8 非流式；与流式 stream.ts 块序一致）。只下行展示、
  // 永不回传（outbound 丢弃 thinking 块），signature 给空串占位（无签名可给，schema 完整性）。
  if (typeof m.reasoning_content === 'string' && m.reasoning_content.length > 0) {
    content.push({ type: 'thinking', thinking: m.reasoning_content, signature: '' })
  }
  if (typeof m.content === 'string' && m.content.length > 0) content.push({ type: 'text', text: m.content })
  if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) content.push(...toolCallsToBlocks(m.tool_calls))
  if (isContentFilterFinishReason(choice.finish_reason) && content.some(block => block.type === 'tool_use')) {
    throw new ContentFilterError(c.usage)
  }
  return {
    id: (c as any).id ?? 'msg_tunnel',
    type: 'message',
    role: 'assistant',
    model: (c as any).model ?? '',
    content,
    stop_reason: mapFinishReason(choice.finish_reason),
    stop_sequence: null,
    usage: mapUsage((c as any).usage),
  }
}

const STATUS_TO_ERROR_TYPE: Record<number, string> = {
  400: 'invalid_request_error',
  401: 'authentication_error',
  403: 'permission_error',
  404: 'not_found_error',
  429: 'rate_limit_error',
  500: 'api_error',
  529: 'overloaded_error',
}

/** OpenAI 错误体 → Anthropic 错误体形状；type 由 status 驱动（重试决策只看 status，spec §6） */
export function openAiErrorBodyToAnthropic(status: number, body: unknown): { type: 'error'; error: { type: string; message: string } } {
  const message =
    (body as any)?.error?.message ??
    (typeof body === 'string' ? body : JSON.stringify(body ?? {})).slice(0, 500)
  return { type: 'error', error: { type: STATUS_TO_ERROR_TYPE[status] ?? 'api_error', message: String(message) } }
}
