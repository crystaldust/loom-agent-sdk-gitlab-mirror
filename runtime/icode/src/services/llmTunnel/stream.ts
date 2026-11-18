import { EmptyStreamError, formatEmptyStreamDiagnostics } from './emptyStream.js'
import { assertValidPrimaryDelta, coerceToolArgumentsFragment, mapFinishReason, mapUsage } from './inbound.js'
import { ContentFilterError, isContentFilterFinishReason } from './contentFilter.js'
import { isSkippableKeepaliveChunk } from './keepalive.js'
import { TruncatedStreamError } from './truncation.js'
import type { AnthropicStreamEvent, OpenAiChunk, OpenAiUsage } from './types.js'

/**
 * OpenAI chunk 流 → Anthropic 流事件序列（spec §5 入向流式，有状态流变换）。
 * 事件合成规则：首个含 choices 的 chunk 合成 message_start；delta.content 开/续 text 块；
 * delta.tool_calls 按 OpenAI tool_call index 各开一个 tool_use 块（arguments 增量 → input_json_delta）；
 * finish_reason 与末尾 usage chunk 只捕获，finish() 时合成 content_block_stop* + message_delta + message_stop。
 * 纯状态机：不做 IO，同输入序列输出字节稳定（golden 可对拍）。
 */
export class OpenAiToAnthropicStream {
  private started = false
  /** 首个非空 chunk.id 生效（与 chunkAccumulator 同语义）；空串时 messageStart() 兜底 msg_tunnel */
  private messageId = ''
  private model = ''
  private nextBlockIndex = 0
  /** 当前打开的 text 块 index（无则 null） */
  private openTextIndex: number | null = null
  /** 当前打开的 thinking 块 index（无则 null）——reasoning_content 合成（B8）：只下行展示、
   *  永不回传（outbound 对 thinking 块维持丢弃），故无 signature 可给也无需给。 */
  private openThinkingIndex: number | null = null
  /** 当前打开的 tool_use 块对应的 OpenAI tool_call index（无则 null）——用于识别"已收口块的迟到增量"；
   *  对应 Anthropic 块 index 经 toolBlockByOpenAiIndex 查得，不另存镜像字段（防双份真相漏同步） */
  private openToolCallIndex: number | null = null
  private toolBlockByOpenAiIndex = new Map<number, number>()
  /** 见过 index 但 function.name 还没到的 tool_call：id / arguments 先缓冲，name 到了再开块补发。
   *  与非流式 chunkAccumulator 的「name 首见生效」对齐；到 finish() 仍有残留即 fail-closed。 */
  private pendingToolCalls = new Map<number, { id: string; args: string }>()
  /** LOOM PATCH（2026-08-04）各 tool_call（OpenAI index）开块时实际发射的 id 及其是否为 tu_N
   *  兜底——迟到 id 比对基准（fallback 位决定迟到 id 是否构成真分叉，见 toolCallIdDrift） */
  private emittedToolCallIds = new Map<number, { id: string; fallback: boolean }>()
  /**
   * LOOM PATCH（2026-08-04）迟到 id 漂移哨兵：**开块时未见过真实 id（发的是 tu_N 兜底）**、
   * 块已开后才到非空 tc.id 的形状。此时非流式累积器的 entry.id 仍为空，会采纳这个迟到 id，
   * 而 content_block_start 已发射无法回填 —— 两路配对键就此分叉，黑名单 verdict 按迟到 id
   * 下发时流式路拦不住。
   * 反之开块时已有真实 id 的场景**不算漂移**：累积器 `if (tc.id && !entry.id)` 一旦非空就
   * 不再覆盖（服务端必修二同为首见生效），三方定格同一 id，置位只会是假警报。
   * 纯状态机不做 IO（golden 对拍不变式），只记录首例，由 tunnelFetch 流终止时汇总上报。
   */
  toolCallIdDrift: { index: number; emittedId: string; lateId: string } | null = null
  private finishReason: string | null | undefined
  private usage: OpenAiUsage | null | undefined
  /** 任意内容块（text / thinking / tool_use）已开块——非拒绝的零内容帧收尾必须抛错，与非流式
   *  chunkAccumulator.build() 同一闸门（icode-kernel 规则：禁止合成空 Message 洗掉根因）。
   *  主循环恒流式，此闸命中面比非流式路径更大：上游丢流但服务端仍正常转发收尾帧时，
   *  没有这道闸会静默合成 content:[] 的空回复。 */
  private contentEmitted = false
  /** push() 收到的 chunk 总数 / 其中走 early return（无内容、可跳过）的帧数。
   *  只喂零内容失败时的诊断串（formatEmptyStreamDiagnostics），不参与任何判定 ——
   *  「这帧推进生成了吗」是观测不是预测，别拿它们回推状态（keepalive.ts 模块头有同款告诫）。
   *  ⚠️ 与 tunnelFetch 的 totalFrames / eventFrames 是**不同的量**，不要合并也不要互相顶替：
   *  那两个统计的是传输层收到的帧（含被 verdict 旁路截走、根本没进本状态机的控制帧）与
   *  「push 产出了事件」；这两个统计的是状态机自己的视角。tunnelFetch 那侧曾把后者叫
   *  contentFrames，于是同一条零内容流在两处日志里一个报 1 一个报 0，已改名消歧。 */
  private chunksSeen = 0
  private chunksSkipped = 0
  /** 逃生口：无终结帧时降级成宽容默认而非抛错。构造期注入而**不**读 env —— 本类的不变式是
   *  「同输入序列输出字节稳定」，读 env 会让 golden 对拍依赖运行环境。 */
  private readonly allowMissingFinishReason: boolean
  /** 逃生口生效且本次确实缺终结标记 —— 调用方据此落观测日志（本类不做 IO，日志在 tunnelFetch） */
  degradedMissingFinishReason = false

  constructor(opts: { allowMissingFinishReason?: boolean } = {}) {
    this.allowMissingFinishReason = opts.allowMissingFinishReason === true
  }

  push(chunk: OpenAiChunk): AnthropicStreamEvent[] {
    const out: AnthropicStreamEvent[] = []
    this.chunksSeen++
    // 元数据「首个非空生效」，与非流式 chunkAccumulator.feed 的前三行逐条对齐
    // （codex 第 1 轮 P2）：必须在**任何** early return 之前——被跳过的保活帧同样可能
    // 携带 id/model，在 early return 之后取会丢掉它们，让同一 chunk 序列在流式 /
    // 非流式两路合成出不同的 message 身份。
    if (!this.messageId && chunk.id) this.messageId = chunk.id
    if (!this.model && chunk.model) this.model = chunk.model
    if (chunk.usage) this.usage = chunk.usage
    const choice = chunk.choices?.[0]
    if (!choice) {
      this.chunksSkipped++
      return out
    }
    // n>1 方言防内容串拼：出向不发 n 故当前不可达，但对任意 OpenAI 方言上游补此守卫
    // （choices[0] 按位置取不校验 index，否则 choice 1 的内容会当 choice 0 消费）。
    if (typeof choice.index === 'number' && choice.index !== 0) {
      this.chunksSkipped++
      return out
    }
    assertValidPrimaryDelta(choice.delta)
    // LOOM PATCH（2026-07-31）保活帧不定型 message_start（spec 2026-07-31-stream-keepalive-
    // deferral-budget-design §2.4 不变式 3）：服务端保活帧与 final_chunk 都不带 model
    // （model 只出现在上游 chunk 的转换产物里），而纯 shell 工具缓冲的轮次里客户端收到的
    // 首帧恰恰是保活帧 —— 由它定型会把整轮 message.model 钉成空串。推迟到首个内容帧定型，
    // 与非流式 chunkAccumulator 的「首个非空生效」对齐。零内容只有明确拒绝可正常收尾。
    if (isSkippableKeepaliveChunk(chunk)) {
      this.chunksSkipped++
      return out
    }
    if (!this.started) {
      this.started = true
      out.push(this.messageStart())
    }
    if (choice.finish_reason) this.finishReason = choice.finish_reason

    const delta = choice.delta ?? {}
    // reasoning_content → thinking 块（B8，R1 形状 reasoning 先行）：置于 content 之前处理，
    // 同一 delta 两者并存时块序 = thinking 先收口、text 在后。非字符串/空串忽略（降级护栏：
    // 辅助通道形状异常不产事件、不碰主内容流）。
    const rc = delta.reasoning_content
    if (typeof rc === 'string' && rc.length > 0) {
      if (this.openThinkingIndex === null) {
        this.closeOpenBlocks(out)
        this.openThinkingIndex = this.nextBlockIndex++
        this.contentEmitted = true
        // signature 空串占位：与非流式合成（inbound.ts）同形，golden 钉两路等价
        out.push({ type: 'content_block_start', index: this.openThinkingIndex, content_block: { type: 'thinking', thinking: '', signature: '' } })
      }
      out.push({ type: 'content_block_delta', index: this.openThinkingIndex, delta: { type: 'thinking_delta', thinking: rc } })
    }
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      if (this.openTextIndex === null) {
        this.closeOpenBlocks(out)
        this.openTextIndex = this.nextBlockIndex++
        this.contentEmitted = true
        out.push({ type: 'content_block_start', index: this.openTextIndex, content_block: { type: 'text', text: '' } })
      }
      out.push({ type: 'content_block_delta', index: this.openTextIndex, delta: { type: 'text_delta', text: delta.content } })
    }
    for (const tc of delta.tool_calls ?? []) {
      // index 缺失 fail-closed：undefined 会让所有 tool_call 落进同一 Map key（undefined），
      // 多个工具的 arguments 拼进同一块产出坏 JSON，且 out-of-order 守卫（openToolCallIndex !== tc.index）
      // 对 undefined !== undefined 恒 false，恰好绕过，必须在此处提前拦。
      if (typeof tc.index !== 'number') {
        throw new Error('[llmTunnel] tool_call delta missing index (cannot pair argument fragments)')
      }
      let blockIndex = this.toolBlockByOpenAiIndex.get(tc.index)
      const name = tc.function?.name
      if (blockIndex === undefined) {
        // name 晚到：部分 OpenAI 兼容上游的首个 tool_call chunk 不带 name（形如
        // `{index:0, id:'', function:{name:'', arguments:'…'}}`），name 在后续帧才出现。
        // Anthropic 协议要求 content_block_start 当场带工具名，开不了块——但也**不能**就地
        // 抛错：非流式路（chunkAccumulator「name 首见生效」）对同一帧序列照单全收，抛错等于
        // 让流式路把一个本能完成的轮次推进非流式回落，用户在整个非流式窗口里什么都看不到。
        // 故缓冲 id/arguments，等 name 到了再开块补发。
        // 注：当前 adeworker 的透传路径恒在首帧带 name（其分流判据要求首帧 name 非空才走透传，
        // 否则整个调用转缓冲、流尾整块下发），故本分支对它不可达 —— 这是对任意方言的防御，
        // 与 2026-08-01 那次「界面长时间空白」无关（那次是正常透传，根因不在这里）。
        // 全程没等到 name 由 finish() fail-closed —— 宽松只放宽「什么时候开块」，不放宽
        // 「能不能产出无名工具调用」。
        //
        // ⚠️ 与顺延预算的交互是**有意**这样的：缓冲帧产零事件，故 tunnelFetch 的
        // 「推进内容 = machine.push() 产出了事件」判据把它算作纯传输活动，缓冲期整体受
        // 20min 顺延预算约束（DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS）。别为了「让缓冲也算
        // 推进」去放宽那条判据 —— 那等于让「上游无限发无名片段」绕过预算，把无限挂起路径
        // 放回来（该判据已为此翻车两次，见 tunnelFetch 该处注释）。缓冲量本身由模型
        // max_tokens 封顶，不需要另设容量闸。
        if (typeof name !== 'string' || name === '') {
          const pending = this.pendingToolCalls.get(tc.index) ?? { id: '', args: '' }
          if (tc.id && !pending.id) pending.id = tc.id
          // 归一成字符串片段再拼：裸 `+=` 遇到对象形态的 arguments 会拼出 "[object Object]"
          // （与 chunkAccumulator.feed 共用 coerceToolArgumentsFragment，两路必须同判）
          if (tc.function?.arguments) {
            pending.args += coerceToolArgumentsFragment(tc.function.arguments, `tool_call index ${tc.index}`)
          }
          this.pendingToolCalls.set(tc.index, pending)
          continue
        }
        const pending = this.pendingToolCalls.get(tc.index)
        this.pendingToolCalls.delete(tc.index)
        this.closeOpenBlocks(out)
        blockIndex = this.nextBlockIndex++
        this.toolBlockByOpenAiIndex.set(tc.index, blockIndex)
        this.openToolCallIndex = tc.index
        this.contentEmitted = true
        // LOOM PATCH（2026-08-04）id 缺失/空串兜底 tu_<OpenAI tool_call index>（|| 同时兜
        // null/undefined/''，与 chunkAccumulator.build() / inbound.ts toolCallsToBlocks() 两路
        // 语义一致——?? 只兜 null/undefined 会漏空串场景）。
        // ⚠️ 下标必须取 tc.index（OpenAI tool_call 序号）而非 blockIndex（Anthropic 内容块序号）：
        // 后者把 text / thinking 块也计进去，于是「text 先行、tool_calls 尾部整块」这种
        // acp_ade 常态帧序下，同一响应流式路发 tu_1、非流式重建发 tu_0，两路兜底 id 直接分叉
        // （前置块更多时字面 tu_1 甚至在两路指向不同调用）。两路 id 等价是 spec §98 明写的
        // 不变式，现有测试恰好全是 tool_use 作首块（两个下标巧合相等）才没抓到。
        // ⚠️ 取值序必须是「缓冲期首见优先于本帧」：非流式 chunkAccumulator.feed 是
        // `if (tc.id && !entry.id)`（首见生效），反序会让同一帧序列（首帧 id:'call_a' 无 name →
        // 次帧 id:'call_b' 带 name）在两路合成出不同 tool_use.id。该 id 现在是黑名单裁决的配对键
        // （blacklistVerdict registry 按它索引），分叉即「流式路拦不住、非流式回落却拦得住」，
        // 拦截行为随传输路径漂移。golden 用例首帧 id 恰为空串，钉不住此面 —— 见本文件同目录
        // __tests__/stream.test.ts 的取值序用例。
        // 残余已知分叉：开块**之后**才到的非空 id（name 先到、id 后到的方言形状）无法回填已
        // 发射的块，只能经 toolCallIdDrift 哨兵观测（现网未见此形状；若命中，warn 里的
        // emittedId/lateId 即两路各自的配对键取值）。
        const seenRealId = pending?.id || tc.id || ''
        const emittedToolCallId = seenRealId || `tu_${tc.index}`
        // fallback 标记供迟到 id 哨兵判真伪分叉（见 toolCallIdDrift 注释）：只有兜底 id 才可能
        // 与非流式累积器分叉，真实首见 id 两路都会定格同一个值
        this.emittedToolCallIds.set(tc.index, {
          id: emittedToolCallId,
          fallback: seenRealId === '',
        })
        out.push({
          type: 'content_block_start',
          index: blockIndex,
          content_block: { type: 'tool_use', id: emittedToolCallId, name, input: {} },
        })
        // 缓冲期攒下的 arguments 片段必须补发，否则 input JSON 缺头（拼出来的是坏 JSON）
        if (pending?.args) {
          out.push({ type: 'content_block_delta', index: blockIndex, delta: { type: 'input_json_delta', partial_json: pending.args } })
        }
      } else if (this.openToolCallIndex !== tc.index) {
        // 已收口块的迟到增量：顺序机无法在 Anthropic 协议下续写已 stop 的块。
        // fail-closed（icode 规则：运行时边界违规抛可解释错误，不静默产坏帧）；
        // 真实 OpenAI 兼容后端的 arguments 按 index 连续到达，此分支命中即协议违规。
        throw new Error(`[llmTunnel] out-of-order tool_call delta for closed index ${tc.index} (interleaved tool_call streams not supported)`)
      } else {
        // LOOM PATCH（2026-08-04）已开块上的迟到非空 id：无法回填已发射的 content_block_start，
        // 只记首例供流终止汇总（toolCallIdDrift 字段注释；纯状态机不做 IO）。
        // ⚠️ `emitted.fallback` 是必要合取项，不是优化：开块时已见过真实 id 时，非流式累积器
        // 的 `if (tc.id && !entry.id)` 同样不采纳迟到 id（服务端必修二也是首见生效），三方定格
        // 同一个 id、并无分叉——此时置位就是假警报，还会占掉「只记首例」的槽位，把同一条流里
        // 其后真正的兜底分叉（唯一真阳性形态）掩蔽掉，假阳性反过来制造漏报。
        const emitted = this.emittedToolCallIds.get(tc.index)
        if (
          this.toolCallIdDrift === null &&
          typeof tc.id === 'string' && tc.id !== '' &&
          emitted !== undefined && emitted.fallback && tc.id !== emitted.id
        ) {
          this.toolCallIdDrift = { index: tc.index, emittedId: emitted.id, lateId: tc.id }
        }
      }
      if (tc.function?.arguments) {
        // partial_json 的类型契约是 string —— 直接透传对象会让 SDK 累积器把它拼成
        // "[object Object]"，失败点落在流末尾的 JSON.parse，离根因很远
        const partial_json = coerceToolArgumentsFragment(tc.function.arguments, `tool_call index ${tc.index}`)
        out.push({ type: 'content_block_delta', index: blockIndex, delta: { type: 'input_json_delta', partial_json } })
      }
    }
    return out
  }

  finish(result?: Record<string, unknown> | null): AnthropicStreamEvent[] {
    // 裸 RPC 拒绝没有 chunk；只补明确过滤，不用 result 的普通 stop 掩盖缺失终结帧。
    // 流内已知 finish_reason 优先，避免 result 覆盖已收到的真实终态。
    const resultStopReason = result?.stopReason
    if (this.finishReason == null && isContentFilterFinishReason(resultStopReason)) {
      this.finishReason = resultStopReason
    }
    // 缓冲了 arguments 却始终没等到 name —— 放行等于产出一个无名 tool_use（宿主拿它去执行
    // 只会以更难解释的形态失败）。必须先于 contentEmitted 闸门：只有无名工具调用的流里
    // contentEmitted 恒 false，落到那条闸门会报成「一帧内容都没收到」，把真根因藏起来。
    if (this.pendingToolCalls.size > 0) {
      const indices = [...this.pendingToolCalls.keys()].join(', ')
      throw new Error(`[llmTunnel] tool_call index ${indices} never received function.name (upstream streamed arguments for an unnamed tool call)`)
    }
    if (isContentFilterFinishReason(this.finishReason) && this.toolBlockByOpenAiIndex.size > 0) {
      throw new ContentFilterError(this.usage)
    }
    if (!this.contentEmitted && !isContentFilterFinishReason(this.finishReason)) {
      // 与 chunkAccumulator.build() 同一闸门：禁止合成空 Message 洗掉根因（上游丢流但服务端仍转发收尾帧）。
      // 诊断串是这条闸门唯一的现场：抛出后状态机即被丢弃，finish_reason / model / 帧计数在别处
      // 都取不到 —— 2026-08-06 就是因为它们没被带出来，只能靠 network_detail 逐帧反推。
      throw new EmptyStreamError(
        '[llmTunnel] stream rebuild failed: no content frames received before completion (upstream returned empty stream or server dropped it)' +
          formatEmptyStreamDiagnostics({
            // ?? null 而非透传 undefined：undefined 会让字段整个消失，与「见过但为空」无法区分。
            // 恒显示 finish_reason=none 才能一眼看出「上游连终结标记都没给」。
            finishReason: this.finishReason ?? null,
            chunks: this.chunksSeen,
            skipped: this.chunksSkipped,
            upstreamModel: this.model,
            messageId: this.messageId,
          }),
      )
    }
    // 有内容却没终结标记 = 上游生成被截断而服务端当成功收口（本方法只在 RPC 干净 resolve 时
    // 被调用，故此处的「没见过 finish_reason」精确等价于「流被截断」）。归 end_turn 会把半截
    // 回答洗成模型自然收尾 —— 与零内容帧同一条 fail-closed 闸门，不给根因留隐身通道。
    // 判据只看 finish_reason 不看 usage：usage 仅在带 include_usage 时才有，拿它判会误伤。
    if (this.finishReason == null) {
      if (!this.allowMissingFinishReason) {
        throw new TruncatedStreamError('[llmTunnel] stream truncated: content frames received but stream ended without finish_reason (upstream cut the generation, or server closed the RPC without a terminal chunk)')
      }
      this.degradedMissingFinishReason = true
    }
    const out: AnthropicStreamEvent[] = []
    if (!this.started) {
      this.started = true
      out.push(this.messageStart())
    }
    this.closeOpenBlocks(out)
    out.push({
      type: 'message_delta',
      delta: { stop_reason: mapFinishReason(this.finishReason), stop_sequence: null },
      // 完整 usage 挂 message_delta（OpenAI usage 只在流末尾到达，无法回填 message_start；
      // SDK beta 累积器按字段合并 delta.usage —— Task 8 对拍测试钉死 finalMessage.usage）
      usage: mapUsage(this.usage),
    })
    out.push({ type: 'message_stop' })
    return out
  }

  private messageStart(): AnthropicStreamEvent {
    return {
      type: 'message_start',
      message: {
        // || 兜底与 chunkAccumulator.build() 的 `this.id || 'chatcmpl_tunnel'` 同形
        id: this.messageId || 'msg_tunnel', type: 'message', role: 'assistant', model: this.model,
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    }
  }

  private closeOpenBlocks(out: AnthropicStreamEvent[]): void {
    if (this.openThinkingIndex !== null) {
      out.push({ type: 'content_block_stop', index: this.openThinkingIndex })
      this.openThinkingIndex = null
    }
    if (this.openTextIndex !== null) {
      out.push({ type: 'content_block_stop', index: this.openTextIndex })
      this.openTextIndex = null
    }
    if (this.openToolCallIndex !== null) {
      // map 项在设 openToolCallIndex 前必已写入（push 的开块分支），此处断言安全
      out.push({ type: 'content_block_stop', index: this.toolBlockByOpenAiIndex.get(this.openToolCallIndex)! })
      this.openToolCallIndex = null
    }
  }
}
