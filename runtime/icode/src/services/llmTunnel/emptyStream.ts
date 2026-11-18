/**
 * 「服务端干净收口、却一个内容帧都没给且未明确拒绝」这一失败类的共享标记与判定。
 * content_filter 是可无正文的拒绝终态，由转换器保留 refusal，不进入本失败类或重发预算。
 *
 * 触发形态：RPC 以正常 result resolve（HTTP 200、无异常、无 -32051），但整条流里既没有
 * text / reasoning，也没有任何 tool_call —— 服务端把「上游没产出可用内容」包装成了「模型
 * 正常讲完了」。客户端四处 fail-closed 闸门都会撞上它：流式 stream.finish()、流帧重建
 * acc.build()、无流帧的 completionFromResult、以及**有 body 但 message 无内容**的
 * completionFromResult（后者若放行，openAiCompletionToAnthropicMessage 会合成 content:[]
 * 的空 Message —— 这条出口 2026-08-06 首版漏掉了，见该函数注释）。
 *
 * 为什么必须与看门狗 / 截断 / -32051 同处置（2026-08-06 会话 e840dca1，连续两轮各白等
 * 3.5~4 分钟）：此前它落进 claude.ts 的 fallbackCause='other' → 回落非流式，而非流式必须等
 * **完整生成**才有第一个字节。现场实测每次非流式尝试约 70s 无响应、重试 3 次全灭，用户看到
 * 的最终文案还是 errorUtils 的兜底「Unable to connect to API. Check your internet connection」
 * —— 与网络无关，纯误导。
 *
 * ⚠️ 与另外三类的**关键差异：重发预算按最贵那本给（watchdog），不走 gateway 的 3 次**。
 * gateway error 是「服务端瞬态故障，与本次请求形状无关」，重发命中率高且失败廉价；而本类
 * 已知存在**确定性**成因（服务端过滤掉上游产出，见下），同一份上下文重发必然再失败。现场
 * 两轮相隔 7 分钟、上下文几乎相同（231082 / 231117 B）均失败即为佐证。给一次重发是为了买
 * 「这次到底是不是瞬态」这个判据，代价最坏一个 watchdog 窗口；给三次就是明知确定性还赔三遍。
 *
 * ⚠️ 与 SDK 层「zero events」不是一回事，别再并进 streamGuards 那句「重发买不到东西」：
 * 后者指连 message_start 都没有（网关根本不支持流式 / 建流 404），重发确实无意义；本类是
 * 流已建立、服务端也走完了收尾流程，只是内容为空 —— 成因在服务端/上游侧，重发有意义。
 * 2026-08-06 归错类的根源正是这两者被同一句注释盖住。
 *
 * ## upstream_model 判据（本类诊断的核心，别删）
 *
 * 客户端只在**转换上游 chunk** 时才会拿到 model 字段（stream.ts / chunkAccumulator 的
 * 「首个非空生效」都取自 chunk.model），服务端自己合成的保活帧与收尾帧都不带它。因此
 * `upstream_model=none` 等价于「整条流里没有任何一帧来自上游产物」——这条判据把
 * 「上游真的没吐东西」与「上游吐了但服务端没转发」区分开，前者要找上游，后者要找服务端。
 *
 * 2026-08-06 现场即 upstream_model=none，服务端侧核实（adeworker origin/dev c675d0e0）：
 * 上游给了 200 与 finish_reason 也产出了 chunk，但 `chunk_converter.py:37-47` 在 content 为
 * 块数组时只 join `type=="text"` 的块，推理块 / 思考块被丢弃 → delta 恒为
 * `{"role":"assistant"}` → `llm_call_engine.py:171-180` 的下发闸门（只认 content / tool_calls，
 * 无 else 分支）恒不满足 → 一帧不发，直落 `llm_call_engine.py:202-214` 的合成 final_chunk。
 *
 * ⚠️ **丢弃 reasoning 是服务端的既定决策**（2026-08-06 与服务端确认：下发 reasoning_content
 * 当初评估后认为非必需），不是待修缺陷 —— 别指望客户端将来能收到推理内容，也别把本闸门的
 * 命中当成「服务端漏发了什么」。真正的推论要反过来：既然推理块注定被丢，**任何「模型只输出
 * 推理块就收尾」的轮次都必然产出零内容流**，本失败类会常态复发而非偶发。这也是它只配
 * 一次重发的第二个理由（预算见 streamGuards.DEFAULT_STREAM_EMPTY_MAX_RETRIES）——
 * 重发能不能救回来，取决于模型这次采样出不出 text。
 *
 * ⚠️ **服务端侧不做治本改动**（2026-08-06 决定：非必须）。曾设想的那条（把「零内容」并入
 * 判负，以 -32051 + 独立 reason 收口，让它以错误而非成功收口）**不会发生**，别等它、也别
 * 把本模块当过渡方案 —— 客户端这套就是终态：服务端会继续把零内容包装成「模型正常讲完了」，
 * 本闸门是唯一拦得住它的地方。同理别指望 `final_chunk` 将来会带 model：`upstream_model=none`
 * 这条判据依赖的正是「服务端合成帧不带 model」，它不变，判据才长期有效。
 */

import { matchesTunnelApiError } from './failureClass.js'

/**
 * SSE error 帧的 error.type 值 —— 机器可读标记。
 *
 * 与 TRUNCATED_STREAM_ERROR_TYPE / TUNNEL_GATEWAY_ERROR_TYPE 同款约束：流式路的错误经 SSE
 * error 帧交给 SDK，SDK 抛 APIError 时实例身份已丢、只剩错误体 JSON 折进 message。匹配 type
 * 字段的 JSON 片段稳定，文案（含下面那串诊断）可随时改而不影响判定。
 */
export const EMPTY_STREAM_ERROR_TYPE = 'tunnel_empty_stream'

/**
 * 服务端 / 上游可控取值拼进 message 前的净化：抹掉 timeout 字样。
 *
 * 判定链最脆的一环是 SDK client.js:245 —— 连接类失败只要 `String(e)+String(e.cause)` 命中
 * `/timed? ?out/i`，就被换成不带 cause 也不带原 message 的 APIConnectionTimeoutError，
 * isEmptyStreamApiError 的三条判据同时落空、本失败类静默走回非流式回落。静态文案不含该字样
 * 是我们自己能保证的；而 finish_reason（上游原样透传，`timeout` / `timed_out` 是 OpenAI
 * 兼容网关判超时的常见取值）与 chatcmpl id 不是 —— 不 scrub 就等于把判定权交给上游。
 * 保留原值的可读性：只把匹配段替换成 `tmo`，排查时仍能看出是超时类 finish_reason。
 */
function scrubTimeoutWording(v: string): string {
  return v.replace(/timed? ?out/gi, 'tmo')
}

/** 隧道四处闸门（流式 stream.ts / 非流式 chunkAccumulator.ts 三处）对「零内容」的 fail-closed 出口 */
export class EmptyStreamError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EmptyStreamError'
  }
}

/** 进程内实例判定（tunnelFetch 用：决定 SSE error 帧的 error.type 写哪个值） */
export function isEmptyStreamError(e: unknown): e is EmptyStreamError {
  return e instanceof EmptyStreamError
}

/**
 * SDK 侧回读（claude.ts 用）：三类失败共用同一份实现
 * （failureClass.matchesTunnelApiError，三种包装形态与 SDK 侧脆点的说明都在那里）。
 * ⚠️ 必须保持函数声明形态（不可写成 `export const … = 闭包`），理由见那里的 import 环告诫。
 *
 * ⚠️ 本类特有的前提：那个 `/timed? ?out/i` 脆点对本类不生效，靠的是**静态文案里不含
 * timeout 字样 + 拼进去的服务端可控取值先过 scrubTimeoutWording**（见
 * formatEmptyStreamDiagnostics）。两条缺一不可：诊断串里的 finish_reason 是上游原样透传的，
 * 一个 `finish_reason=timeout` 就足以让本函数三条判据同时落空、静默走回非流式回落。
 */
export function isEmptyStreamApiError(e: unknown): boolean {
  return matchesTunnelApiError(EMPTY_STREAM_ERROR_TYPE, isEmptyStreamError, e)
}

/** 零内容失败的现场快照 —— 字段全部可选，取不到的不出现在文案里（不编造缺省值） */
export interface EmptyStreamDiagnostics {
  /** 上游真实 finish_reason（服务端原样透传，content_filter / length / stop 指向不同根因） */
  finishReason?: string | null
  /** 状态机 / 累积器收到的 chunk 总数 */
  chunks?: number
  /** 其中被判定为「无内容、可跳过」的帧数（保活帧、纯 finish 帧、usage-only 尾帧） */
  skipped?: number
  /** 见过的 chunk.model；空 = 整条流无上游产物（见模块头 upstream_model 判据） */
  upstreamModel?: string
  /** chunk.id（chatcmpl-…）—— 与服务端 / 上游日志对账用 */
  messageId?: string
}

/**
 * 诊断串格式化 —— 四处闸门共用，保证同一形态在日志里长得一样、可直接 grep。
 *
 * 拼进 message 而不是挂实例字段：错误要穿过 SSE error 帧 → SDK APIError 这道边界，实例字段
 * 到不了对面（与 type 标记走 message 是同一个理由）。⚠️ 正因为拼进了 message，所有服务端
 * 可控取值都必须先过 scrubTimeoutWording —— 理由见该函数与 isEmptyStreamApiError 的注释。
 *
 * 三个可空字段的判空规则**一致**：`undefined` = 本调用点没有这个概念，字段整个不出现；
 * 空值（null / 空串）= 见过但为空，报 `none`。别把其中任何一个退回真值判断 —— 那会让
 * 「上游没给」与「本路径证明不了」在输出里变成同一个东西，正是本类诊断要区分的第一件事。
 */
export function formatEmptyStreamDiagnostics(d: EmptyStreamDiagnostics): string {
  const parts: string[] = []
  if (d.finishReason !== undefined) {
    parts.push(`finish_reason=${d.finishReason ? scrubTimeoutWording(d.finishReason) : 'none'}`)
  }
  if (d.chunks !== undefined) parts.push(`chunks=${d.chunks}`)
  if (d.skipped !== undefined) parts.push(`skipped=${d.skipped}`)
  // 空串与 undefined 区分开：前者是「见过 chunk 但都没带 model」= 无上游产物（本类的典型
  // 现场），后者是调用点没有这个概念（无流帧的 result.body 路径）不该报 none 冒充结论。
  if (d.upstreamModel !== undefined) {
    parts.push(`upstream_model=${d.upstreamModel ? scrubTimeoutWording(d.upstreamModel) : 'none'}`)
  }
  if (d.messageId !== undefined) {
    parts.push(`id=${d.messageId ? scrubTimeoutWording(d.messageId) : 'none'}`)
  }
  return parts.length > 0 ? ` [${parts.join(', ')}]` : ''
}
