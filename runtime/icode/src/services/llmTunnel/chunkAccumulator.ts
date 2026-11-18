import { EmptyStreamError, formatEmptyStreamDiagnostics } from './emptyStream.js'
import { assertValidPrimaryDelta, coerceToolArgumentsFragment } from './inbound.js'
import { ContentFilterError, isContentFilterFinishReason } from './contentFilter.js'
import { isSkippableKeepaliveChunk } from './keepalive.js'
import { TruncatedStreamError } from './truncation.js'
import type { OpenAiChunk, OpenAiUsage } from './types.js'

/**
 * OpenAI chunk 序列 → 完整 chat.completion（非流式重建，alignment spec T2）。
 * acp_ade 服务端对 stream=false 同样以 chunk 方言逐帧下发（reasoning / text / tool_calls /
 * final 含 finish_reason + usage），收尾 result 仅 {stopReason} 不含完整 completion ——
 * 客户端从流帧自行重建后走既有 openAiCompletionToAnthropicMessage。
 *
 * 聚合规则：id / model 取首个非空；text 拼接 delta.content；tool_calls 按 index 聚合
 * （id / name 首见生效，arguments 拼接）；finish_reason 取最后非空；usage 取最后出现；
 * reasoning_content 拼接进 message.reasoning_content（B8 入向承载，inbound 合成 thinking 块；
 * 非字符串忽略、无 reasoning 时字段不出现——默认路径字节稳定）。已知坍缩（codex R1 P2 文档化
 * 接受）：交错 reasoning/text 折叠为前置单 reasoning——OpenAI 非流式 completion 表示只有单一
 * reasoning_content 字符串，上游自身的非流式响应同样坍缩，属方言固有上限；真实推理上游
 * reasoning 恒先行，不受影响（equivalence.golden 有显式钉死）。
 * 纯累积器：不做 IO，同输入序列输出字节稳定。
 */
export class OpenAiChunkAccumulator {
  /** 携带实际内容（content / reasoning / tool_calls delta）的帧数——非拒绝的零内容帧收尾必须抛错
   *  （icode-kernel 规则：禁止合成空 Message 洗掉根因）。usage-only 尾帧（include_usage，
   *  choices 空）与纯 finish 帧不计数：否则「上游丢输出但服务端仍转发收尾帧」会击穿该闸，
   *  洗出 content:[] 的静默空回复。 */
  contentFrames = 0
  /** feed() 收到的帧总数 / 其中「无内容、可跳过」的帧数 —— 只喂零内容失败的诊断串，
   *  不参与任何判定。
   *  ⚠️ skipped 必须与流式 stream.ts 的 chunksSkipped **同口径**，否则同一条帧序列在两路
   *  报出不同的数，而模块注释又让排查者「grep 对比两路现场」，比出来的差直接把人引偏。
   *  故这里用 isSkippableKeepaliveChunk —— 它正是 stream.push() 三处 early return 的合取
   *  （无 choices / index!==0 / 保活帧三种它都返回 true）。此处只观测不 early return：
   *  累积器本来就没有跳过语义，纯 finish 帧照样要吸收 finish_reason。
   *  别退回 `framesSeen - contentFrames`：那把纯 finish 帧也算成「可跳过」，且在闸门命中时
   *  （contentFrames 恒 0）恒等于 framesSeen，差值判据整个失效。 */
  private framesSeen = 0
  private framesSkipped = 0
  private id = ''
  private model = ''
  private text = ''
  private reasoning = ''
  private readonly toolCalls = new Map<number, { id: string; name: string; args: string }>()
  private finishReason: string | null = null
  private usage: OpenAiUsage | null = null
  /** 逃生口，语义与用意同流式 stream.ts（构造期注入不读 env，保「同输入输出字节稳定」） */
  private readonly allowMissingFinishReason: boolean
  /** 逃生口生效且本次确实缺终结标记 —— 调用方据此落观测日志 */
  degradedMissingFinishReason = false

  constructor(opts: { allowMissingFinishReason?: boolean } = {}) {
    this.allowMissingFinishReason = opts.allowMissingFinishReason === true
  }

  feed(chunk: OpenAiChunk): void {
    this.framesSeen++
    if (isSkippableKeepaliveChunk(chunk)) this.framesSkipped++
    if (!this.id && chunk.id) this.id = chunk.id
    if (!this.model && chunk.model) this.model = chunk.model
    if (chunk.usage) this.usage = chunk.usage
    const choice = chunk.choices?.[0]
    if (!choice) return
    // n>1 方言防内容串拼：出向不发 n 故当前不可达，但对任意 OpenAI 方言上游补此守卫
    // （choices[0] 按位置取不校验 index，否则 choice 1 的内容会当 choice 0 消费）。
    if (typeof choice.index === 'number' && choice.index !== 0) return
    assertValidPrimaryDelta(choice.delta)
    if (choice.finish_reason) this.finishReason = choice.finish_reason
    const delta = choice.delta ?? {}
    const toolCalls = delta.tool_calls
    const hasText = typeof delta.content === 'string' && delta.content.length > 0
    const hasReasoning = typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0
    if (hasText || hasReasoning || (toolCalls?.length ?? 0) > 0) this.contentFrames++
    if (hasText) this.text += delta.content as string
    if (hasReasoning) this.reasoning += delta.reasoning_content as string
    for (const tc of toolCalls ?? []) {
      // index 缺失 fail-closed：undefined 会让所有 tool_call 落进同一 Map key（undefined），
      // 多个工具的 arguments 拼进同一块产出坏 JSON——与流式 stream.ts 同一守卫、同一错误语义。
      if (typeof tc.index !== 'number') {
        throw new Error('[llmTunnel] tool_call delta missing index (cannot pair argument fragments)')
      }
      let entry = this.toolCalls.get(tc.index)
      if (!entry) {
        entry = { id: '', name: '', args: '' }
        this.toolCalls.set(tc.index, entry)
      }
      if (tc.id && !entry.id) entry.id = tc.id
      if (tc.function?.name && !entry.name) entry.name = tc.function.name
      // 与流式 stream.ts 逐字对位：对象形态的 arguments 就地序列化，非 string/object 抛错。
      // 两路对同一帧序列必须同判（本文件 build() 的 unnamed 守卫注释同款约束）。
      if (tc.function?.arguments) {
        entry.args += coerceToolArgumentsFragment(tc.function.arguments, `tool_call index ${tc.index}`)
      }
    }
  }

  /**
   * 本累积器见到的零内容现场 —— build() 自用，且**必须**能给 completionFromResult 用。
   *
   * ⚠️ 存在的理由就是后者：tunnelFetch 只按 `contentFrames > 0` 分流，零内容走的是
   * completionFromResult，而那条路自己一帧都没见过。不把这里的计数交出去，它就只能报
   * `chunks=0` —— 按 emptyStream.ts 模块头的判据，那指向「服务端一帧都没转发」这个**另一个**
   * 根因，而真实现场是「收到过帧但都无内容」；同时 upstream_model / chatcmpl id（本类的核心
   * 判据与对账键）明明已经被吸收，却白白丢掉。
   */
  emptyStreamDiagnostics(): {
    finishReason: string | null
    chunks: number
    skipped: number
    upstreamModel?: string
    messageId?: string
  } {
    return {
      finishReason: this.finishReason,
      chunks: this.framesSeen,
      skipped: this.framesSkipped,
      // 一帧都没见过时**不报** model / id：那不是「见过帧但没带」，报 none 会冒充出一个
      // 本次证明不了的结论（见 formatEmptyStreamDiagnostics 的判空规则）。
      ...(this.framesSeen > 0 && { upstreamModel: this.model, messageId: this.id }),
    }
  }

  /** 非拒绝的零内容帧 → 抛可解释错误；明确过滤允许没有正文。 */
  build(result?: Record<string, unknown> | null): Record<string, unknown> {
    const resultStopReason = result?.stopReason
    if (this.finishReason === null && isContentFilterFinishReason(resultStopReason)) {
      this.finishReason = resultStopReason
    }
    if (this.contentFrames === 0 && !isContentFilterFinishReason(this.finishReason)) {
      // ⚠️ 本闸门在**当前唯一调用点下不可达**：tunnelFetch 仅在有内容或明确过滤时调 build()，
      // 其他零内容会走另一支的 completionFromResult（那里是第三处闸门，同样打
      // EmptyStreamError 标）。保留它是防御性的第二道，也让直接持有累积器的调用方（测试 / 未来
      // 新调用点）拿到同一语义。**改零内容行为时三处一起改** —— 只改这里等于什么都没改。
      // 诊断串与流式 stream.finish() 同格式、同口径（可直接 grep 对比两路现场）。
      throw new EmptyStreamError(
        '[llmTunnel] non-streaming rebuild failed: no stream frames received before completion (upstream returned empty choices or server dropped the stream)' +
          formatEmptyStreamDiagnostics(this.emptyStreamDiagnostics()),
      )
    }
    // 与流式 stream.ts finish() 同一条闸门（acp_ade 对 stream=false 同样以流帧下发，故非流式
    // 重建一样能撞上「有内容、无终结帧」）：此前 finish_reason ?? 'stop' 的兜底会把截断洗成
    // 正常完成。闸门保证下方取值非空，故兜底一并去掉，不留第二处真相。
    if (this.finishReason === null) {
      if (!this.allowMissingFinishReason) {
        throw new TruncatedStreamError('[llmTunnel] non-streaming rebuild truncated: content frames received but stream ended without finish_reason (upstream cut the generation, or server closed the RPC without a terminal chunk)')
      }
      this.degradedMissingFinishReason = true
      this.finishReason = 'stop'
    }
    const message: Record<string, unknown> = {
      role: 'assistant',
      content: this.text.length > 0 ? this.text : null,
    }
    if (this.reasoning.length > 0) message.reasoning_content = this.reasoning
    // name 始终没到的 tool_call fail-closed（与流式 stream.ts finish() 同一守卫、同一语义）：
    // 此前这里会照原样产出 `function.name: ''`，宿主拿一个无名工具调用去执行，只会以更难
    // 解释的形态失败。两路对同一帧序列必须同判——流式宽在「什么时候开块」，不宽在这条。
    const unnamed = [...this.toolCalls.entries()].filter(([, tc]) => tc.name === '')
    if (unnamed.length > 0) {
      const indices = unnamed.map(([idx]) => idx).join(', ')
      throw new Error(`[llmTunnel] non-streaming rebuild failed: tool_call index ${indices} never received function.name (upstream streamed arguments for an unnamed tool call)`)
    }
    if (isContentFilterFinishReason(this.finishReason) && this.toolCalls.size > 0) {
      throw new ContentFilterError(this.usage)
    }
    if (this.toolCalls.size > 0) {
      // id 缺失兜底 tu_<index>（与流式 stream.ts 同格式）：出向以空 id 配对必 400，
      // 此处与非流式 inbound.ts 的兜底同一闸门，防止两路对同一协议边界行为相反。
      message.tool_calls = [...this.toolCalls.entries()]
        .sort(([a], [b]) => a - b)
        .map(([idx, tc]) => ({ id: tc.id || `tu_${idx}`, type: 'function', function: { name: tc.name, arguments: tc.args } }))
    }
    const completion: Record<string, unknown> = {
      id: this.id || 'chatcmpl_tunnel',
      object: 'chat.completion',
      model: this.model,
      // 非空由上方闸门保证：正常路必有终结帧，逃生口路已就地归一成 'stop'（唯一一处兜底）
      choices: [{ index: 0, message, finish_reason: this.finishReason }],
    }
    if (this.usage) completion.usage = this.usage
    return completion
  }
}

/**
 * 兼容母 spec 形状的服务端（非流式无 notification，result.body = 完整 chat.completion）：
 * 无流帧时从收尾 result 提取 completion；提不出、或提出来的 completion 一点内容都没有 →
 * fail-closed 抛可解释错误。
 *
 * `seen` 由调用点传入本次累积器实际见到的帧现场。⚠️ 不是可选的可观测性糖：tunnelFetch 只按
 * `acc.contentFrames > 0` 分流，「收到过帧但都无内容」走的正是本函数，不传等于把 chunks /
 * upstream_model / id 全报错（详见 OpenAiChunkAccumulator.emptyStreamDiagnostics 注释）。
 */
export function completionFromResult(
  result: Record<string, unknown> | null | undefined,
  seen?: { finishReason: string | null; chunks: number; skipped: number; upstreamModel?: string; messageId?: string },
): Record<string, unknown> {
  const body = (result as any)?.body ?? result
  const hasChoices =
    body !== null && typeof body === 'object' && Array.isArray((body as any).choices) && (body as any).choices.length > 0
  if (hasChoices) {
    const m = (body as any).choices[0]?.message
    // 第四处零内容出口（2026-08-06 首版漏掉的那条）：choices 存在**不等于**有内容。
    // 判据与 inbound.openAiCompletionToAnthropicMessage 的三个 push 条件逐条对位 —— 三者
    // 全不满足时那边合成的就是 content:[] 的空 Message，正是本失败类要禁的「合成空 Message
    // 洗掉根因」。放行它等于给非流式路留一条静默空回复的隐身通道：无 EmptyStreamError、
    // 无诊断串、claude.ts 的 fallbackCause 也不会是 'empty'。
    const hasText = typeof m?.content === 'string' && m.content.length > 0
    const hasReasoning = typeof m?.reasoning_content === 'string' && m.reasoning_content.length > 0
    const hasToolCalls = Array.isArray(m?.tool_calls) && m.tool_calls.length > 0
    const isRefusal = isContentFilterFinishReason((body as any).choices[0]?.finish_reason)
      && m !== null && typeof m === 'object' && !Array.isArray(m)
      && (m.content === null || m.content === undefined || typeof m.content === 'string')
      && (m.reasoning_content == null || typeof m.reasoning_content === 'string')
      && (m.tool_calls == null || Array.isArray(m.tool_calls))
    if (hasText || hasReasoning || hasToolCalls || isRefusal) {
      return body as Record<string, unknown>
    }
    // 本路径的现场取自 completion 自身（它就是服务端交付的全部），比流帧计数更贴近根因
    const finishReason = (body as any).choices[0]?.finish_reason
    throw new EmptyStreamError(
      '[llmTunnel] non-streaming response missing content: result carries a chat.completion body whose message has no text, reasoning or tool_calls (server wrapped an empty upstream turn as success)' +
        formatEmptyStreamDiagnostics({
          finishReason: typeof finishReason === 'string' ? finishReason : null,
          chunks: seen?.chunks ?? 0,
          ...(seen && { skipped: seen.skipped }),
          upstreamModel: typeof (body as any).model === 'string' ? (body as any).model : '',
          messageId: typeof (body as any).id === 'string' ? (body as any).id : '',
        }),
    )
  }
  // 第三处零内容出口（前两处：流式 stream.finish()、流帧重建 acc.build()）——同一失败类必须
  // 同一标记，否则「本路径没打标」等于给非流式回落留了条走回 fallbackCause='other' 的隐身通道。
  // stopReason 是服务端透传的上游真实 finish_reason；只有在 completion body 提不出 finish_reason
  // 时它才是唯一能被记录下来的地方，故优先用 seen 里累积器见到的真实 finish_reason。
  const stopReason = (result as { stopReason?: unknown } | null | undefined)?.stopReason
  const finishReason = seen?.finishReason ?? (typeof stopReason === 'string' ? stopReason : null)
  // 没有 completion body 的明确拒绝可以无正文；不把畸形 body 洗成合法结果。
  if (isContentFilterFinishReason(finishReason) && !('body' in (result ?? {})) && !('choices' in (result ?? {}))) {
    return {
      id: seen?.messageId || 'chatcmpl_tunnel',
      object: 'chat.completion',
      model: seen?.upstreamModel ?? '',
      choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: finishReason }],
    }
  }
  throw new EmptyStreamError(
    '[llmTunnel] non-streaming response missing content: no stream frames and result carries no chat.completion body (server sent bare stopReason)' +
      formatEmptyStreamDiagnostics({
        finishReason,
        chunks: seen?.chunks ?? 0,
        ...(seen && { skipped: seen.skipped, upstreamModel: seen.upstreamModel, messageId: seen.messageId }),
      }),
  )
}
