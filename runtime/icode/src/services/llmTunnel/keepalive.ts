import type { OpenAiChunk } from './types.js'

/**
 * 保活帧判据（spec docs/specs/2026-07-31-stream-keepalive-deferral-budget-design.md §2.1）。
 *
 * 服务端在 tool_calls 缓冲期下发空 delta 帧维持字节流动（adeworker
 * llm_call_engine._stream_call：`{"choices":[{"index":0,"delta":{},"finish_reason":null}]}`）。
 * 这类帧不承载任何可产出内容的信息，是「传输层活着」而非「生成在推进」的证据。
 *
 * ⚠️ 这里是**两个**谓词，回答的问题不同，合并会让两边各错一处（codex R1 两条 P2 的共同根因）：
 *
 *   isSkippableKeepaliveChunk —— 「能否安全跳过状态机？」（stream.ts 的 early return）
 *     跳过意味着同时跳过 push() 里的 fail-closed 校验（tool_call 缺 index、对已收口块的
 *     迟到增量）。故对 tool_calls **一律保守**：只要该字段存在且不是空数组就不跳过，
 *     非数组形状也交给状态机去 fail-closed，绝不在这里静默吞掉工具调用。
 *
 *   isServerKeepaliveFrame —— 「这帧是服务端保活帧本身吗？」（tunnelFetch 的观测计数）
 *     最窄，只认 `delta: {}` 的字面形状。角色初始化帧 / usage-only 尾帧对前者都「像」保活帧，
 *     但把它们计入心跳数会让没有心跳的正常流也产出观测记录（codex R3 P2）。
 *
 * 宽窄关系：isSkippableKeepaliveChunk ⊃ isServerKeepaliveFrame。各有唯一消费者，不得互相顶替。
 *
 * ⚠️ **这里没有「这帧推进生成了吗」的谓词，是有意的**（codex R6 P2）。顺延预算的
 * lastContentAt 判据曾由一个 `chunkAdvancesContent` 承担，它去**预测**状态机会不会产事件
 * —— 而「有 function.name 会开块」只在首次成立，已开块上重复 name 且无 arguments 的 delta
 * 产零事件却被判为推进，上游持续发这种帧即可绕过顺延预算。同一处判据两次翻车后改为
 * **观测**：tunnelFetch 直接用 `machine.push()` 返回的事件数组是否非空。predicted → observed，
 * 这类漂移面整体归零。**别再加回预测型判据。**
 *
 * ⚠️ 与 chunkAccumulator.contentFrames 也不是同一件事：后者是「零内容流」fail-closed 闸门，
 * 纯 finish 帧与 usage-only 尾帧都不计数（否则「上游丢输出但服务端仍转发收尾帧」会击穿闸门）。
 *
 * 零状态纯函数：同输入恒同输出，不做 IO。
 */

/** choices[0]，附带 n>1 方言守卫（状态机对 index !== 0 的 choice 整帧忽略） */
function primaryChoice(chunk: OpenAiChunk) {
  const choice = chunk.choices?.[0]
  if (!choice) return undefined
  if (typeof choice.index === 'number' && choice.index !== 0) return undefined
  return choice
}

/**
 * 能否安全跳过状态机（stream.ts early return 判据）。
 *
 * 对 tool_calls 保守：字段存在且非空数组 ⇒ 不可跳过（校验在 push() 里）；
 * 非数组形状同样不可跳过 —— 此前它会被 `.length` 判成保活帧而 early return，
 * 把原本 for...of 的 fail-closed 变成「静默丢工具调用后正常收尾」（codex R1 P2）。
 */
export function isSkippableKeepaliveChunk(chunk: OpenAiChunk): boolean {
  const choice = primaryChoice(chunk)
  if (!choice) return true
  if (choice.finish_reason) return false
  const delta = choice.delta ?? {}
  const hasText = typeof delta.content === 'string' && delta.content.length > 0
  const hasReasoning =
    typeof delta.reasoning_content === 'string' &&
    delta.reasoning_content.length > 0
  if (hasText || hasReasoning) return false
  const toolCalls: unknown = delta.tool_calls
  if (toolCalls !== undefined && toolCalls !== null) {
    if (!Array.isArray(toolCalls)) return false
    if (toolCalls.length > 0) return false
  }
  return true
}

/**
 * 是否是**服务端保活帧本身**（观测计数判据，两者中最窄）。
 *
 * 只认服务端保活帧的字面形状：有 choices[0]、index 0、无 finish_reason、delta 为空对象
 * （adeworker 两个 engine 都是 `delta: {}`）。
 *
 * 不能拿 isSkippableKeepaliveChunk 代替（codex 第 3 轮 P2）：后者答的是「能否跳过状态机」，
 * 对 `delta: { role: 'assistant' }` 的角色初始化帧、`choices: []` 的 usage-only 尾帧同样返回
 * true —— 拿它计数会让**没有任何心跳的正常流**也落一条 summary 并报 keepaliveFrames≥1，
 * 排障时误判成「服务端发过心跳」。观测数据的全部价值就是准确，报大等于把人引偏。
 *
 * 当前 adeworker 不发这两种形状，但隧道对接的是任意 OpenAI 方言上游（stream.ts 的
 * n>1 / 缺 index 守卫同一前提），判据按方言通用性取最窄。
 */
export function isServerKeepaliveFrame(chunk: OpenAiChunk): boolean {
  const choice = primaryChoice(chunk)
  if (!choice) return false
  if (choice.finish_reason) return false
  const delta: unknown = choice.delta
  // 「普通对象」三连：null / 非 object（缺字段、字符串、数字）/ 数组一律不是保活帧形状。
  // 数组这条是 codex 第 7 轮 P2：`delta: []` 同样满足 typeof === 'object' 且零可枚举键，
  // 会被字面判据当成 `delta: {}`，让无心跳的正常流写出 summary。
  if (delta === null || typeof delta !== 'object' || Array.isArray(delta)) {
    return false
  }
  return Object.keys(delta).length === 0
}
