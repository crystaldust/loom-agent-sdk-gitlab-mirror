import type { AcpSocketFactory } from '../../tools/AdeSubsessionTool/acpClient.js'
import { currentThreadContext, runInThread, type ThreadContext } from '../../bootstrap/threadContext.js'
import { tunnelLog } from './tunnelLog.js'
import { isLlmTunnelFallbackDisabled, readLlmTunnelEnv, type LlmTunnelEnv } from './tunnelEnv.js'
import {
  createUnavailableSink,
  LlmTunnelClient,
  type LlmCompleteOpts,
  type LlmTunnelProvider,
  type LlmTunnelUnavailableSink,
  type MultimodalSupport,
} from './tunnelClient.js'

/**
 * LLM 隧道会话池（productionization design §3，review F1 修订后）。
 *
 * 背景：服务端「每会话单在途」（acp_ade AdeExecutor 新请求 cancel 旧 task），并行单位=会话；
 * daemon 下多 tab / 并行 subagent 共享一个内核进程，单 client 单飞会互相阻塞。
 *
 * 语义：
 * - 池级单等待队列（M/M/c）：请求不在分发时刻绑定 client——有空闲即执行、池未满新建、
 *   否则入池级 FIFO，任一 client 空闲即取队首（work stealing）
 * - 探测风暴防护：首个 client 握手（session/new + initialize）完成前不扩容
 * - sticky 池级共享：任一 client 判定不可用（-32601 / -32602 非会话失效 / 能力显式 false）
 *   即全池永久回退 SSE，排队中请求全部以同错误收尾，后续请求不再拨号
 * - 取消/空闲超时归属执行所在 client 的会话（服务端单在途下与单 client 语义等价）
 * - N=1 时行为与单 client 等价（回归护栏，tunnelPool.test.ts 钉死）
 */

const DEFAULT_MAX_SESSIONS = 8

/**
 * 拨号失败后的池级退避（improvement#43 评论「缺陷二」）。
 *
 * 要治的是：能力探测每请求先调一次，而拨号失败原先不留任何记录，于是每条消息都重新拨号、
 * 把 15s 死线重付一遍才回落 SSE —— 设计预期的「静默回落、用户无感」在客户现场变成了
 * 「每条消息卡数十秒」。
 *
 * ⚠️ 状态放在**池**上而不是 client 上，这是评审三轮后换的架构。per-client 版本要求「探针选谁」
 * 「派给谁」「退避记在谁头上」三者始终对齐，而池的探针恒钉 clients[0]、派发按 isBusy —— 两套
 * 独立的选择逻辑永远对不齐：对齐探测面就露出派发面（请求派回刚拨不通的 client，付满死线后硬
 * 失败，比不做退避更糟），对齐派发面又会主动优先选半开 socket。池级单一状态没有对齐问题：
 * 判据一处、探针一处、派发保持原样。
 *
 * ⚠️ 只挡探测（available），不挡 complete 的重连 —— 那时用户已在等这条消息。
 *
 * ⚠️ 已知限制（本次不修，理由如下）：探针恒钉 clients[0]，所以它拨号失败会让整池在窗口内判
 * 不可用，即便别的 client 还握着可用连接。试过三种缓解（available 短路看任一活连接、派发偏好
 * 活连接、能力读数改委托），每一种都引入了更糟的路径 —— 短路会让 available 判 true 而请求仍
 * 派给拨不通的 client，付满死线后硬失败并触发整请求重发，比现在的「回落 SSE、用户无感」差。
 * 根因是「探针单点」这个既有架构，不是退避引入的；真要治得让探针与派发共用同一套选择逻辑，
 * 那是独立改动。当前后果是功能降级（走 SSE）而非故障，可接受。 */
const DIAL_BACKOFF_MS = 60_000

/**
 * 进退避的耗时门槛：本次拨号**实际耗掉**多少墙钟才值得退避。
 *
 * 判据按耗时收，不按失败发生在哪一段。按阶段收被证伪过两次：`session/new` / `initialize` 各自
 * 也套 15s 死线，服务端能升级 WS 但不应答时每条消息照样满付；反过来 ECONNREFUSED / DNS 失败
 * 是毫秒级返回，本来就没有死线可省，退避它换来的等待收益是 0，代价却是把一次瞬态抖动放大成
 * 整窗口的锁定（thread/start 的能力预热是 fire-and-forget 后台探测，一失败就钉住整个会话开头）。
 * 1s：远大于 TCP 拒绝 / DNS NXDOMAIN 的毫秒级返回，远小于任何一段 timeoutMs。
 */
const BACKOFF_MIN_ELAPSED_MS = 1_000

/**
 * 关掉 SSE 兜底时的窗口上限。
 *
 * 那一档下 available()=false 的下游是 400 硬失败（x-should-retry:false，SDK 不代偿），长窗口
 * 会把一次瞬态失败放大成确定性不可用；但整体关掉也不对 —— available() 有三个消费点，只有
 * tunnelFetch 那个经兜底闸门，另外两个是 multimodal 能力的预热与阻塞式探测，于是一个含图
 * turn 会先在探测处付满一次死线、再在 tunnelFetch 处付第二次。
 *
 * ⚠️ 如实说明作用域：这 5s 是**池级**的，网络整体恢复后仍要等窗口到期才重探。取舍是
 * 「恢复延迟 ≤5s」换「同一条消息内不双付 15s 死线」。
 */
const FALLBACK_DISABLED_BACKOFF_MS = 5_000

/** 窗口的 env 覆盖（联调用）：非法值一律回落默认，'0' 显式关闭本机制。 */
export function resolveDialBackoffMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DIAL_BACKOFF_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : DIAL_BACKOFF_MS
}

/** 容量解析：非法/缺省回默认 8（依据 design §3：sessionConcurrencyLimit 5 会话 × 主循环 + subagent 余量），min 1 */
export function resolveMaxSessions(raw: string | undefined): number {
  const n = Number.parseInt((raw ?? '').trim(), 10)
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_MAX_SESSIONS
}

interface QueuedJob {
  body: Record<string, unknown>
  o: LlmCompleteOpts
  resolve: (v: Record<string, unknown>) => void
  reject: (e: Error) => void
  onAbort: () => void
  /**
   * 提交者所属 thread 的执行上下文，入队时（提交者自己的 ALS 内）捕获，派发时回放。
   *
   * ⚠️ drain() 是从**上一个 job 的 .finally() 续体**或 onReady（拨号完成）里调的，其 ALS 属于
   * 别人。不回放的话，排队请求执行期间的一切上下文相关副作用都记到别的 tab 头上：client 的
   * rebindSessionId 绑错会话 ⇒ 该连接后续的 connect / session_new / cancel / closed /
   * heartbeat_dead 全部落到另一个会话的日志里；扩容时的 pool_grow 同理（codex R5 P2）。
   */
  ctx: ThreadContext | undefined
}

export class LlmTunnelPool implements LlmTunnelProvider {
  private closedError: Error | null = null
  private readonly clients: LlmTunnelClient[] = []
  private readonly queue: QueuedJob[] = []
  private readonly max: number
  private readonly sink: LlmTunnelUnavailableSink = createUnavailableSink()
  /** 拨号退避状态（池级单一，见 DIAL_BACKOFF_MS）：只由探测路径写与读，只需要失败时刻 */
  private lastDialFailure: { at: number } | null = null

  constructor(
    private readonly opts: {
      env: LlmTunnelEnv
      maxSessions?: number
      factory?: AcpSocketFactory
      connectTimeoutMs?: number
      idleTimeoutMs?: number
      /** 拨号退避窗口（默认 60s / LOOM_LLM_TUNNEL_CONNECT_COOLDOWN_MS）；0 = 关闭。测试注入短值 */
      dialBackoffMs?: number
      /** 进退避的耗时门槛（默认 BACKOFF_MIN_ELAPSED_MS）；测试注入短值，免得每例真等 1 秒 */
      backoffMinElapsedMs?: number
      /** 关兜底档的窗口上限（默认 FALLBACK_DISABLED_BACKOFF_MS）；测试注入短值以跨越边界断言 */
      fallbackDisabledBackoffMs?: number
    },
  ) {
    this.max = Math.max(1, opts.maxSessions ?? resolveMaxSessions(process.env.LOOM_LLM_TUNNEL_MAX_SESSIONS))
  }

  /** 能力探测（tunnelFetch 每请求先调）：首 client 建连+握手；sticky 后恒 false 不再拨号 */
  async available(): Promise<boolean> {
    if (this.closedError) return false
    if (this.sink.get()) return false
    // 探针自己已握着可用 socket → 本次不需要拨号，退避也就不该拦（拦了比 main 还差：main 的
    // available() 直连 client.ensureConnected，那里 `if (this.socket) return this.socket` 会直接
    // 返回可用）。握着活连接同时也是「端点可达」的直接证据，据此解除退避 —— 这也是清零唯一
    // 可达的时机：窗口内 available() 不拨号，走不到下面的记账。
    if (this.clients[0]?.isReady()) {
      this.lastDialFailure = null
      return true
    }
    const backoff = this.dialBackoffRemainingMs()
    if (backoff > 0) {
      // ⚠️ 本次**没有发生拨号**，不能记 connect_failed —— 窗口内每请求一条会把拨号失败次数
      // 统计高估几十倍。单列事件 + 按 host 限流。
      // 带 host 便于排查（归属由 tunnelLog 的 routeSessionId 决定，与这里的 meta 无关；
      // 同文件 pool_grow / queued 也不传 sessionId，保持既有口径）
      tunnelLog(
        'llm_tunnel_connect_cooldown',
        { host: this.hostForLog(), remainingMs: backoff },
        { throttleKey: `dial-backoff:${this.hostForLog()}` },
      )
      return false
    }
    const first = this.clients[0] ?? this.spawnClient()
    const startedAt = Date.now()
    const ok = await first.available()
    if (this.closedError) return false
    // ⚠️ 不能用 `Date.now() - startedAt`：client 的 ensureConnected 有 single-flight，本次调用
    // 可能只是搭了别人（complete 路径）已在途拨号的便车，自测到的是「我等了多久」而不是
    // 「拨号花了多久」。搭车者测出 100ms 而真实死线 15s 时，退避整轮不武装、症状原样保留。
    // 读 client 记的真实耗时，取不到才回落自测值。
    this.noteDialOutcome(ok, first.lastDialElapsedMs() ?? Date.now() - startedAt)
    return ok
  }

  /** 记录探测拨号结果：成功清零；失败且真付出了墙钟才进退避（判据见 BACKOFF_MIN_ELAPSED_MS）。 */
  private noteDialOutcome(ok: boolean, elapsedMs: number): void {
    if (ok) {
      this.lastDialFailure = null
      return
    }
    if (elapsedMs >= (this.opts.backoffMinElapsedMs ?? BACKOFF_MIN_ELAPSED_MS)) {
      this.lastDialFailure = { at: Date.now() }
    }
  }

  /** 退避剩余毫秒（未失败过 / 已过窗口 / 窗口为 0 时返回 0）。 */
  private dialBackoffRemainingMs(): number {
    if (!this.lastDialFailure) return 0
    const configured = this.opts.dialBackoffMs ?? resolveDialBackoffMs(process.env.LOOM_LLM_TUNNEL_CONNECT_COOLDOWN_MS)
    // 关兜底档只收缩窗口，不放大；显式关闭（0）在任何档下都是关闭
    const shrinkTo = this.opts.fallbackDisabledBackoffMs ?? FALLBACK_DISABLED_BACKOFF_MS
    const windowMs = isLlmTunnelFallbackDisabled() ? Math.min(configured, shrinkTo) : configured
    if (windowMs <= 0) return 0
    return Math.max(0, this.lastDialFailure.at + windowMs - Date.now())
  }

  /** cache_control 能力（design §4）：委托探针 client（clients[0] = 首个成功 initialize，同质假定）。
   *  tunnelFetch 在 available() 之后读取（此时 clients[0] 握手已完成），作出向转换的显式入参。 */
  cacheControlSupported(): boolean {
    return this.clients[0]?.cacheControlSupported() ?? false
  }

  /** 多模态能力（spec 2026-08-04 §5）：同 cacheControl 的探针委托模式；未拨号 → unknown（legacy）。 */
  multimodalSupported(): MultimodalSupport {
    return this.clients[0]?.multimodalSupported() ?? 'unknown'
  }

  endpointForTrace(): string {
    return this.opts.env.endpoint
  }

  /** 日志只落 host，绝不落 endpoint 全串（其 query 可能带凭据）—— 与 client.hostForLog 同口径。 */
  private hostForLog(): string {
    try {
      return new URL(this.opts.env.endpoint).host
    } catch {
      return 'unknown'
    }
  }

  /** 池不绑定单一会话：请求派给哪个 client 在 complete 时才定，此处取探针 client 的会话
   *  作为代表（trace 的精确关联靠 clientRequestId + traceId，本字段仅辅助排查）。 */
  platformSessionIdForTrace(): string | null {
    return this.clients[0]?.platformSessionIdForTrace() ?? null
  }

  complete(body: Record<string, unknown>, o: LlmCompleteOpts): Promise<Record<string, unknown>> {
    if (this.closedError) return Promise.reject(this.closedError)
    const sticky = this.sink.get()
    if (sticky) return Promise.reject(sticky)
    if (o.signal?.aborted) return Promise.reject(new Error('aborted before send'))
    const target = this.pickTarget()
    if (target) return this.runOn(target, body, o)
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const job: QueuedJob = {
        body,
        o,
        resolve,
        reject,
        ctx: currentThreadContext(), // 此刻还在提交者的 ALS 里；drain() 时就不是了

        // 排队中 abort：只出队 reject，不发帧（与 client 级同语义）
        onAbort: () => {
          const i = this.queue.indexOf(job)
          if (i >= 0) this.queue.splice(i, 1)
          reject(new Error('aborted while queued'))
        },
      }
      o.signal?.addEventListener('abort', job.onAbort, { once: true })
      this.queue.push(job)
      // 池满排队是「慢」的常见解释；高频，限流成每 60s 一条（带 suppressed 计数）
      tunnelLog('llm_tunnel_queued', { depth: this.queue.length, size: this.clients.length }, { throttleKey: 'queued' })
    })
  }

  close(): void {
    if (this.closedError) return
    const error = new Error('llm tunnel pool closed')
    this.closedError = error
    for (const job of this.queue.splice(0)) {
      job.o.signal?.removeEventListener('abort', job.onAbort)
      job.reject(error)
    }
    for (const c of this.clients) c.close()
  }

  /**
   * 派发目标：空闲 client 优先，否则可扩容时新建，都不满足返回 null（入池级队列）。
   *
   * ⚠️ 刻意**不**加「持活 socket 优先」之类的偏好。试过：偏好活连接会主动把请求路由到半开
   * socket（socket 非 null 但对端已静默消失，要靠心跳 1~2 周期才判死），绕过一条本可立即
   * 重拨成功的死连接，反而把请求悬挂 30~60s。派发保持原逻辑，退避只作用于探测路径。
   */
  private pickTarget(): LlmTunnelClient | null {
    return this.clients.find((c) => !c.isBusy()) ?? (this.canExpand() ? this.spawnClient() : null)
  }

  /** 扩容条件：首 client 未就绪前不扩（探测 single-flight）；池满不扩 */
  private canExpand(): boolean {
    if (this.clients.length === 0) return true
    if (this.clients.length >= this.max) return false
    return this.clients.some((c) => c.isReady())
  }

  private spawnClient(): LlmTunnelClient {
    const c = new LlmTunnelClient({
      env: this.opts.env,
      factory: this.opts.factory,
      connectTimeoutMs: this.opts.connectTimeoutMs,
      idleTimeoutMs: this.opts.idleTimeoutMs,
      unavailableSink: this.sink,
      onReady: () => this.drain(),
    })
    this.clients.push(c)
    tunnelLog('llm_tunnel_pool_grow', { size: this.clients.length, max: this.max })
    return c
  }

  private runOn(client: LlmTunnelClient, body: Record<string, unknown>, o: LlmCompleteOpts): Promise<Record<string, unknown>> {
    // finally 触发 drain：收尾（成功/失败/取消/超时）即放行队首——执行异常不卡队列
    return client.complete(body, o).finally(() => this.drain())
  }

  private drain(): void {
    if (this.closedError) return
    const sticky = this.sink.get()
    if (sticky) {
      for (const job of this.queue.splice(0)) {
        job.o.signal?.removeEventListener('abort', job.onAbort)
        job.reject(sticky)
      }
      return
    }
    while (this.queue.length > 0) {
      const target = this.pickTarget()
      if (!target) return
      const job = this.queue.shift()!
      job.o.signal?.removeEventListener('abort', job.onAbort)
      // 已 abort 的 job 在 onAbort 里出队，走不到这；client.complete 入口另有 aborted 自查兜底
      // 回放提交者上下文（见 QueuedJob.ctx）：legacy 单会话路径无上下文，照旧直调
      const dispatch = () => this.runOn(target, job.body, job.o).then(job.resolve, job.reject)
      if (job.ctx === undefined) dispatch()
      else runInThread(job.ctx, dispatch)
    }
  }
}

let shared: LlmTunnelPool | null | undefined
/** 配置门失败原因，随单例一起缓存（成功时 null）。见 llmTunnelConfigReason()。 */
let sharedDisabledReason: string | null = null
/** 进程级单例：env 不可用缓存 null（进程内不再重查——env 是 spawn 时注入的静态条件） */
export function getSharedLlmTunnelPool(): LlmTunnelPool | null {
  if (shared !== undefined) return shared
  const r = readLlmTunnelEnv()
  if (!r.ok) {
    tunnelLog('llm_tunnel_disabled', { reason: r.reason }, { level: 'warn' })
    sharedDisabledReason = r.reason
    shared = null
    return shared
  }
  sharedDisabledReason = null
  shared = new LlmTunnelPool({ env: r.env })
  return shared
}
/** 测试用：重置单例 */
export function resetSharedLlmTunnelPoolForTest(): void {
  shared = undefined
  sharedDisabledReason = null
}

/**
 * 运行时凭据更新或撤销（如远端 Runner / daemon 收到 auth/update RPC）：
 * 立即关闭现有池中的活跃连接并清空缓存，使后续请求按最新 process.env 重建隧道连接。
 */
export function reconfigureSharedLlmTunnelPool(): void {
  const prev = shared
  shared = undefined
  sharedDisabledReason = null
  if (prev) {
    prev.close()
  }
}

/**
 * 配置门失败原因（'endpoint missing' / 'bearer missing (wss auth required)' …），未配置隧道时非 null。
 *
 * 存在理由：该 reason 此前只在 getSharedLlmTunnelPool 里进一条 llm_tunnel_disabled 日志就丢弃；
 * 关闭 SSE 兜底后（spec 2026-07-23）配置门失败要变成给用户看的错误文案，需要把它取回来。
 * 复用单例的判定缓存，不重解析 env。
 */
export function llmTunnelConfigReason(): string | null {
  getSharedLlmTunnelPool()
  return sharedDisabledReason
}

/** 隧道是否已配置（不含能力探测）：claude.ts 据此决定是否预置 x-client-request-id ——
 *  spec §8 要求重发/重试沿用同一 clientRequestId，稳定性只能在调用点（SDK options.headers
 *  每次尝试重建同值）保证，fetch 包装器每次进入都是新调用无从区分重试。
 *  复用池单例的判定缓存（env 是 spawn 时注入的静态条件），不每请求重解析 env。 */
export function isLlmTunnelConfigured(): boolean {
  return getSharedLlmTunnelPool() !== null
}
