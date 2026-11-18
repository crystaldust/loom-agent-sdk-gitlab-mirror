import { extractRawError } from '@loom/host-protocol'
import { buildConnectUrl, type AcpSocket, type AcpSocketFactory } from '../../tools/AdeSubsessionTool/acpClient.js'
import { classifyWsConnectError, prodSocketFactory } from '../../tools/AdeSubsessionTool/socketFactory.js'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import { LOOM_SESSION_TYPE_MAIN } from '../loomSessionType.js'
import { tunnelLog } from './tunnelLog.js'
import { errorMessage, toError } from '../../utils/errors.js'
import { withTimeout } from '../../utils/sleep.js'
import { AcpRpcCore, HEARTBEAT_FRAME, initializeParams } from '../acp/socketRpc.js'
import { TUNNEL_IDLE_TIMEOUT_MS } from '../api/streamGuards.js'
import type { LlmTunnelEnv } from './tunnelEnv.js'

/** 隧道会话 title 前缀（人工辨认用，见 LlmTunnelClient.newSessionTitle）。导出供测试共用，
 *  免得断言里写字面量、改前缀时测试与生产各说各话。 */
export const TUNNEL_SESSION_TITLE = 'llm-tunnel'

/** 上游模型 API 错误（-32050，spec §6）：status 驱动客户端重试决策 */
export class LlmTunnelUpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly errorBody: unknown,
    readonly retryAfterMs?: number,
  ) {
    super(`llm tunnel upstream error: status=${status}`)
  }
}
/** 隧道不可用（能力显式关闭 / 服务端不支持 LLM 模式或该方法）：sticky，调用方整体回退 SSE（spec §2） */
export class LlmTunnelUnavailable extends Error {
  constructor(reason: string) {
    super(`llm tunnel unavailable: ${reason}`)
  }
}
/** sticky 不可用态的存储面（tunnelPool 注入池级共享，单 client 缺省自持）——只换存储不换判定逻辑 */
export interface LlmTunnelUnavailableSink {
  get(): LlmTunnelUnavailable | null
  set(e: LlmTunnelUnavailable): void
}
/** 单一可变 cell 实现 sink（客户端缺省 / 池级共享共用同一构造，防两处 drift） */
export function createUnavailableSink(): LlmTunnelUnavailableSink {
  let v: LlmTunnelUnavailable | null = null
  return { get: () => v, set: (e: LlmTunnelUnavailable) => { v = e } }
}
/** 多模态能力三态（spec 2026-08-04-multimodal-client-orchestration §5）。
 *  unknown 是"不知道"不是"不支持"：旧服务端 / 未握手 / 契约未实现都落这里，行为=legacy 图随主请求。 */
export type MultimodalSupport = 'supported' | 'unsupported' | 'unknown'

/** tunnelFetch 消费面：LlmTunnelClient 与 LlmTunnelPool 共同实现（去掉 Pick + 可选链加宽）。
 *  契约：cacheControlSupported() 只在 available() 完成后读取才有意义（design §4 时序前提）。 */
export interface LlmTunnelProvider {
  available(): Promise<boolean>
  complete(body: Record<string, unknown>, o: LlmCompleteOpts): Promise<Record<string, unknown>>
  cacheControlSupported(): boolean
  /** 多模态能力（spec 2026-08-04 §5）；同 cacheControlSupported 的时序前提：available() 后读才有意义。 */
  multimodalSupported(): MultimodalSupport
  /** 仅可观测性：落盘 trace 的 urlHost 来源（只取 host，绝不落 bearer / 全串）。optional 让测试替身免实现。 */
  endpointForTrace?(): string
  /** 仅可观测性：落盘 trace 的合成 header x-loom-tunnel-session-id。 */
  platformSessionIdForTrace?(): string | null
}
/** JSON-RPC error 的类型化载体：code 驱动 fail-back 判定（-32601 方法缺失 / -32602 参数拒绝） */
export class LlmTunnelRpcError extends Error {
  constructor(
    readonly rpcCode: number | undefined,
    readonly rpcData: unknown,
    message: string,
  ) {
    super(message)
  }
}

export interface LlmCompleteOpts {
  clientRequestId: string
  /** 全链路追踪标识（spec §3 _meta 表，企业统一 32 位 hex 格式）；tunnelFetch 每次尝试生成 */
  traceId?: string
  /** 请求用途标记（spec 2026-11-09 §3.1）：仅主链路基座优先带图尝试传 'base_model_first' */
  purpose?: 'base_model_first'
  signal?: AbortSignal
  onChunk?: (chunk: Record<string, unknown>) => void
  /**
   * 提交方在自己的上下文里**解析好的**宿主会话 id，供本请求触发的连接级日志归属。
   *
   * ⚠️ 为什么传字符串而不是靠 client 自己解析：`teardownThread` 会删 `threadSessionIds` 映射，
   * 于是「回放 ctx 后再查 Map」在 thread 拆除后必然落空 —— 池排队期间关 tab 就会让
   * rebindSessionId 拿不到值、**保留上一个 tab 的归属**，该连接后续的 closed /
   * heartbeat_dead / cancel 全部记进别人的日志。pin 解析后的字符串则不受映射生命周期影响
   * （内部 sweep：这是本族缺陷的统一根因）。
   */
  hostSessionId?: string
  /**
   * 仅可观测性：`_aicoda.tech/llm/complete` 的 params 构造完成后（发帧前）回调一次，供落盘记录
   * **实际出站的帧内容** —— 含 `sessionId`（服务端 session/new 返回值）与 `_meta` 归因字段。
   *
   * 为什么由本层回调而不是让调用方自己拼一份：平台会话 id 只有 client 知道（连接级状态，会因
   * -32602 会话重建而改变），调用方合成的「近似帧」一旦与真身漂移，日志就又开始描述不存在的
   * 事实——正是落 Anthropic 原体时踩过的坑。回调抛错由本层吞掉，采集绝不上控制流。
   */
  onFrameParams?: (params: Record<string, unknown>) => void
}

const CONNECT_TIMEOUT_MS = 15_000
const HEARTBEAT_INTERVAL_MS = 30_000
/** 空闲超时（alignment T6）：流 chunk 间静默超阈值才触发——绝对超时会误杀长流式 turn，
 *  空闲口径只抓「服务端 executor 后台异常无收尾」的悬挂（S1 修复前的必要护栏，修复后留作最后防线）。
 *  取 TUNNEL_IDLE_TIMEOUT_MS（360s = 内核看门狗 330s + 30s）：本层 armIdle 在
 *  onChunk 处、结构性早于 SDK 迭代器侧的内核看门狗 reset，若同值则本层恒先到期、
 *  settle 出泛型 Error 绕过看门狗重发流式链路（review 2026-07-28 CONFIRMED）。
 *  层间排序：服务端 300s < 内核看门狗 330s < 隧道 idle 360s，见 streamGuards.ts。 */
const IDLE_TIMEOUT_MS = TUNNEL_IDLE_TIMEOUT_MS
export class LlmTunnelClient {
  private socket: AcpSocket | null = null
  private connecting: Promise<AcpSocket> | null = null
  private closedError: Error | null = null
  private readonly closeListeners = new Set<(error: Error) => void>()
  /** The provisional socket is not published until both handshake RPCs finish. */
  private teardownConnecting: ((error: Error) => void) | null = null
  /** 上一次真实拨号（connect 全程）耗时，供池的退避记账用 —— 纯观测，本类自己不读。
   *  池不能自测：ensureConnected 有 single-flight，池那次调用可能只是搭了在途拨号的便车，
   *  自测到的是「等了多久」而非「拨号花了多久」。 */
  private lastDialMs: number | null = null
  /** 心跳 liveness：发出心跳后置 true，收到任何入站帧（含 heartbeat_ack）置 false。
   *  下一个心跳周期若仍为 true = 整周期零入站 → 判定半开死连（无 FIN/RST），主动 handleClose
   *  触发惰性重连——否则死 socket 不清空，每请求要干等 IDLE_TIMEOUT_MS 才失败。 */
  private awaitingHeartbeatAck = false
  /** sticky 存储（缺省自持；池注入共享态时任一 client 的判定全池可见） */
  private readonly sink: LlmTunnelUnavailableSink
  /** 未收尾请求计数（含 client 内部排队）：池按此派发（只派给空闲 client） */
  private outstanding = 0
  /** initialize 是否显式广告了 llmTunnel 能力（未广告=暂定可用，日志可观测区分） */
  private capAdvertised = false
  /** initialize 是否广告 cache_control 承载能力（design §4；缺省不携带 = 安全侧） */
  private cacheControlAdvertised = false
  /** 多模态能力三态（spec 2026-08-04 §5 双键判定）；握手前恒 unknown = legacy 行为 */
  private multimodalAdvertised: MultimodalSupport = 'unknown'
  // 带 rpc id 的流分发表：handler 抛错时要能就地把**本请求**判负（settle 需 id），
  // 不能只丢帧让请求空等到 idle 超时（codex R4 P1）。
  private readonly streams = new Map<string, { id: number; onChunk: (chunk: Record<string, unknown>) => void }>()
  private heartbeat: ReturnType<typeof setInterval> | null = null
  /**
   * 当前代 socket 的主动收尾入口（connectOnce 装配，handleClose 清空）。
   *
   * 为什么必须经实例字段暴露：代际 stale 闸是 connectOnce 的闭包变量，闭包外的收尾路径
   * （discardSessionAfterGatewayError）碰不到它，直接 `socket.close()` 只能等 close 事件
   * 异步回来才走 handleClose —— 而那时新连接可能已经建好，旧代回调会把新代的 socket 置空、
   * 心跳清掉、在途请求全判负（详见 discardSessionAfterGatewayError 的现场注释）。
   *
   * ⚠️ 与 heartbeat 那条「不设实例字段」的理由不冲突：定时器必须**按代**捕获闭包，否则旧代
   * 定时器会经实例杀掉新代健康连接；本字段的唯一读者是请求 catch 路径上的同步调用，读到的
   * 恒是自己那一代（建一代新连接要走完整异步握手，塞不进那个微任务窗口）。别把它交给任何
   * 定时器或异步回调持有。
   *
   * 承重不变式：**本字段与 `this.socket` 恒同生共死**——两处装配（connectOnce 末尾）与两处
   * 置空（handleClose 内）各自落在同一同步段里，中间无 await 无回调。作废路径据此把早退判据
   * 从「socket 为空」换成「teardown 为空」才是等价替换。⚠️ 谁要在这两对之外单独动其中一个，
   * 就会造出「会话已作废但 socket 还在线」的形态：ensureConnected 因 socket 非空永不重拨，
   * 而每个请求都在 fail-closed 上抛 platform session id missing —— 整条隧道永久卡死且不回落。
   */
  private teardownCurrent: ((e: Error) => void) | null = null
  /** ACP JSON-RPC 协议机械（pending 分发 / heartbeat_ack / -32601 / 帧构造 / batch 展开）——协议面
   *  SSOT 在 services/acp/socketRpc.ts；本类只留隧道生命周期策略（池化 / 半开判死 / 空闲超时）。 */
  private readonly rpc = new AcpRpcCore({
    // -32601 回复尽力发当前已发布 socket；握手期未发布时静默（现状语义）
    sendToLive: (d) => this.socket?.send(d),
    // 半开判死口径：任何解析成功的入站帧（含 heartbeat_ack / 流帧 / 响应）都是连接活着的证据
    onFrame: () => {
      this.awaitingHeartbeatAck = false
    },
    onNotification: (msg) => this.handleNotification(msg),
    mapRpcError,
  })

  /** 平台会话 id（connect 时经 /worker/api/session/create 预建，acp_ade connect query 必带；alignment T3） */
  private platformSessionId: string | null = null

  /**
   * 拨号时捕获的宿主会话 id（可观测性）。心跳定时器 / socket close 回调 / 池扩容脱离了 turn 的
   * ALS 上下文，届时 currentThreadSessionId() 取不到 → 事件会落进 _orphan-<date> 桶（宿主不
   * 索引 = 等于丢失）。故在仍有上下文时捕获一次，透传给所有异步回调。
   */
  private boundSessionId: string | undefined

  constructor(
    private readonly opts: {
      env: LlmTunnelEnv
      factory?: AcpSocketFactory
      connectTimeoutMs?: number
      idleTimeoutMs?: number
      /** 心跳间隔（默认 30s）；测试注入短值以触发 liveness 判死 */
      heartbeatIntervalMs?: number
      /** 池注入的 sticky 共享存储（alignment productionization design §3）；缺省自持 */
      unavailableSink?: LlmTunnelUnavailableSink
      /** 握手成功（socket 就绪）回调：池据此触发 drain/扩容 */
      onReady?: () => void
    },
  ) {
    this.sink = opts.unavailableSink ?? createUnavailableSink()
  }

  /** 是否有未收尾请求（池派发依据） */
  isBusy(): boolean {
    return this.outstanding > 0
  }

  /** 握手是否完成过且连接在线（池的「探测期不扩容」依据） */
  isReady(): boolean {
    return this.socket !== null
  }

  /** cache_control 承载能力（design §4）：单 client 独立使用时的读数（池另有池级聚合） */
  cacheControlSupported(): boolean {
    return this.cacheControlAdvertised
  }

  /** 多模态能力（spec 2026-08-04 §5）：单 client 读数（池另有池级聚合） */
  multimodalSupported(): MultimodalSupport {
    // 隧道已 sticky 判负（-32601 老服务端无此方法 / initialize 被拒 / 配置缺失）→ 全链路走 SSE
    // legacy，能力读数必须回 unknown（spec §11「SSE 回退期：能力回 unknown，全链路 legacy」）。
    // 否则出站总闸会拿着握手时的陈旧广告，把本该按 legacy 原样发出去的图剥成占位（codex R4 P2）。
    // 收口在读侧而不是逐个 sink.set() 后面补复位：set 有三处（complete 的 -32601、
    // initialize 的两条 sticky 分支），逐处补又回到"每加一处要有人记得"的老结构。
    if (this.sink.get()) return 'unknown'
    return this.multimodalAdvertised
  }

  endpointForTrace(): string {
    return this.opts.env.endpoint
  }

  platformSessionIdForTrace(): string | null {
    return this.platformSessionId
  }

  /**
   * 在调用方的 ALS 上下文里刷新会话绑定，供脱离上下文的回调（心跳定时器 / socket close）使用。
   * 取不到时**不覆盖**已有值：非 turn 上下文（如探针）不该把上一次的有效归属清成 undefined。
   * 刻意不回落内核 state.getSessionId()（按 thread 随机的 transcript id，非宿主会话名）。
   */
  private rebindSessionId(): void {
    const sid = resolveHostSessionId()
    if (sid) this.boundSessionId = sid
  }

  /**
   * session/new 的 title（人工辨认用，非分类依据——分类由服务端 agent_kind 承担）。
   *
   * 写死 'llm-tunnel' 时整张 session 表的隧道会话同名，看到一行也回指不到具体 IDE 会话；
   * 带上**拨号者**的宿主会话 id 后可与 llm_tunnel_* 日志（同一 sessionId 归属口径）和宿主
   * 历史会话互相 join。
   *
   * ⚠️ 刻意不挂「聊天标题」：一条隧道会话 ≠ 一个聊天。池是**进程级**（同 identity 的多 tab 共享
   * daemon）、最多 8 条连接、请求 work-stealing 派发，同一条连接后续会服务别的 tab / 子 agent；
   * 且拨号发生在首次 LLM 请求（能力探测无 body），那一刻标题尚未生成。挂某一轮的标题会把这条
   * 记录后续承载的其余会话描述错，比现在的死文案更误导。
   */
  private newSessionTitle(): string {
    const host = this.boundSessionId ?? resolveHostSessionId()
    return host ? `${TUNNEL_SESSION_TITLE} · ${host}` : TUNNEL_SESSION_TITLE
  }

  /** 日志只落 host，绝不落 endpoint 全串（其 query 可能带凭据）。 */
  private hostForLog(): string {
    try {
      return new URL(this.opts.env.endpoint).host
    } catch {
      return 'unknown'
    }
  }

  /** 单飞 FIFO 尾指针（alignment T5）：单连接同一时刻至多一个在途 _aicoda.tech/llm/complete
   *  （acp_ade 同 session 新请求会 cancel 旧在途 task），前一个收尾后放行下一个。
   *  productionization Phase A 后：跨连接并发由 LlmTunnelPool 承担（池只把请求派给空闲
   *  client），故池路径下本 client 的队列深度恒 ≤1；本层保留为单 client 独立使用（N=1 /
   *  tunnelClient 直用）的正确性保障。服务端按 clientRequestId 多在途（alignment S7）落地后，
   *  池收缩为 1 即自然退化，本层与池的单飞都可移除。 */
  private tail: Promise<void> = Promise.resolve()

  /** 上一次真实拨号耗时（毫秒）；从未拨过号返回 null。见 lastDialMs。 */
  lastDialElapsedMs(): number | null {
    return this.lastDialMs
  }

  /** 能力探测：连接 + initialize 一次。能力缺失 → false（sticky）；瞬态失败 → false（拨号退避在池层，见 tunnelPool）。 */
  async available(): Promise<boolean> {
    if (this.closedError) return false
    try {
      await this.ensureConnected()
      return this.closedError === null
    } catch (e) {
      if (!(e instanceof LlmTunnelUnavailable)) {
        // kind 是粗分类，粒度受运行时限制（Bun 拿不到 HTTP 状态码，鉴权失败只会落
        // upgrade_rejected）—— 判据与实测依据见 socketFactory.classifyWsConnectError。
        // 传 error 对象而非文案：socketFactory 在产生点已把类别打在错误上，读标比事后猜文案准
        tunnelLog(
          'llm_tunnel_connect_failed',
          {
            host: this.hostForLog(),
            error: errorMessage(e),
            kind: classifyWsConnectError(e),
            rawError: extractRawError(e),
          },
          { level: 'warn', sessionId: this.boundSessionId },
        )
      }
      return false
    }
  }

  complete(body: Record<string, unknown>, o: LlmCompleteOpts): Promise<Record<string, unknown>> {
    if (this.closedError) return Promise.reject(this.closedError)
    if (o.signal?.aborted) return Promise.reject(new Error('aborted before send'))
    // 每次入队都刷新绑定：连接跨 turn 长驻且池是进程级单例，只在拨号时捕获会让后续所有会话的
    // 心跳判死 / 断线事件永远记在**第一个**拨号者名下（codex R1 P2 的第二面）。连接级事件本
    // 就没有唯一归属会话，「最近一次使用该连接的会话」是排查时最有用的那个（用户看到自己这轮
    // 卡住，同一会话日志里就有对应的 closed / heartbeat_dead）。
    // 优先用调用方透传的**已解析字符串**（见 LlmCompleteOpts.hostSessionId）；无则退回现场解析
    // （此处对直派路径仍在调用方 ALS 内，池排队路径由 tunnelPool 回放上下文）。
    if (o.hostSessionId) this.boundSessionId = o.hostSessionId
    else this.rebindSessionId()
    // outstanding 同步置位：池在 runOn 后立刻按 isBusy 派发，计数必须在返回前生效
    this.outstanding++
    let detachQueueAbort = () => {}
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      // 排队中 abort：只本地出队 reject，不发帧——session/cancel 是 session 级，会误杀在途请求
      let abortedWhileQueued = false
      const onQueueAbort = () => {
        abortedWhileQueued = true
        reject(new Error('aborted while queued'))
      }
      o.signal?.addEventListener('abort', onQueueAbort, { once: true })
      detachQueueAbort = () => o.signal?.removeEventListener('abort', onQueueAbort)
      this.tail = this.tail.then(async () => {
        o.signal?.removeEventListener('abort', onQueueAbort)
        if (abortedWhileQueued || this.closedError) return
        try {
          resolve(await this.doComplete(body, o))
        } catch (e) {
          reject(toError(e))
        }
      })
    })
    return this.untilClosed(done).finally(() => {
      detachQueueAbort()
      this.outstanding--
    })
  }

  private async doComplete(body: Record<string, unknown>, o: LlmCompleteOpts): Promise<Record<string, unknown>> {
    const socket = await this.ensureConnected(o.hostSessionId)
    if (this.closedError) throw this.closedError
    if (o.signal?.aborted) throw new Error('aborted before send')
    const id = this.rpc.nextId()
    const env = this.opts.env
    // 平台会话 id 唯一来源是服务端 session/new（2026-07-23 决策）：ensureConnected 成功即已预建，
    // 读到 null 只可能是 -32602 会话重建把它清空的竞态窗口（connect 里置 null → connectOnce 重建，
    // 期间已过握手的在途请求正好读到）。此时 fail-closed 判负让上层整请求重发，绝不回落 icode 本地
    // randomUUID —— 那是 transcript id，发上 wire 要么被服务端逐帧校验拒掉，要么建出不进任何列表、
    // 无 TTL 清理的脏会话。
    const platformSessionId = this.platformSessionId
    if (!platformSessionId) throw new Error('[llmTunnel] platform session id missing (session/new not completed)')
    const routingRevision = this.opts.env.modelRoutingRevision?.trim() || undefined
    const completeParams = {
      // icode 会话 id 只留观测不进帧
      sessionId: platformSessionId,
      body,
      _meta: {
        clientRequestId: o.clientRequestId,
        // LOOM PATCH（2026-08-04）黑名单裁决能力声明（spec 2026-08-04-blacklist-verdict-passthrough-
        // design §5.1）。注意：服务端经核验**不读**此字段分流——ACP 隧道上没有老客户端，新路径
        // 无条件启用（fix-request 文档「补充说明」）；本声明保留作前向兼容标记（未来真需要按
        // 客户端分流时服务端可直接消费，无需再发客户端版本）。服务端 LLMProxyParams._meta 为
        // free-form Dict，原样忽略未知字段。
        blacklistVerdict: 1,
        ...(o.purpose ? { purpose: o.purpose } : {}),
        ...(o.traceId ? { traceId: o.traceId } : {}),
        ...(env.workspaceId ? { workspaceId: env.workspaceId } : {}),
        ...(env.adeResourceId ? { adeResourceId: env.adeResourceId } : {}),
        ...(routingRevision ? { modelRoutingRevision: routingRevision } : {}),
        // 宿主 per-tab 稳定会话 id：SSE 直连路由 body 顶层 session_id 交给 LBS 做请求级归因
        // （claude.ts getExtraBodyParams），而该字段没有 OpenAI 承载、方言转换时即被 drop
        // （llm_tunnel_dialect_drift 有记录）—— 隧道路若不在此补回，服务端就丢了宿主会话归因：
        // params.sessionId 是进程级池化的平台会话（多 tab 共用、重建即变），当不了替代品。
        // 服务端 LLMProxyParams._meta 是 Dict[str, Any] 且无 extra=forbid，未消费的键原样忽略。
        ...(this.boundSessionId ? { hostSessionId: this.boundSessionId } : {}),
      },
    }
    try {
      o.onFrameParams?.(completeParams)
    } catch {
      /* 采集绝不上控制流 */
    }
    if (this.closedError) throw this.closedError
    // 空闲超时（alignment T6）：每帧重置；触发时在途才发 session/cancel，按连接类错误收尾
    // （SDK 整请求重发路径，与断线同）。惰性重臂（Node socket timeout 同款）：流帧是每 token
    // 级热路径，逐帧 clearTimeout+setTimeout 是 O(帧数) 的 timer 堆操作——改为帧上只记时间戳，
    // 定时器到期时按静默时长决定「重臂剩余量」或真超时，timer 操作摊还 O(1)。
    const idleMs = this.opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    let lastFrameAt = 0
    const onIdleCheck = () => {
      idleTimer = null
      if (!this.rpc.has(id)) return
      const elapsed = Date.now() - lastFrameAt
      if (elapsed < idleMs) {
        idleTimer = setTimeout(onIdleCheck, idleMs - elapsed)
        return
      }
      this.cancelRemote(socket, 'idle-timeout')
      this.settle(id, o.clientRequestId, new Error(`llm tunnel idle timeout after ${idleMs}ms (no stream signal; server may have dropped the request without a closing frame)`))
    }
    const armIdle = () => {
      lastFrameAt = Date.now()
      if (!idleTimer) idleTimer = setTimeout(onIdleCheck, idleMs)
    }
    this.streams.set(o.clientRequestId, {
      id,
      onChunk: (chunk) => {
        armIdle()
        o.onChunk?.(chunk)
      },
    })

    // result 原样 resolve（alignment T2）：acp_ade 服务端收尾仅 {stopReason}，流式内容 / usage
    // 从流帧累积、result 只当 done 信号；母 spec 信封形状（result.body）由调用方自行判读。
    // 非对象收尾在 await 处归一为 {}。
    const result = this.rpc.register(id)

    // 取消走 session/cancel（alignment T4）：acp_ade 只认 session/cancel（session 级 task.cancel），
    // 服务端单在途下等价请求级取消。在途守卫：本请求已收尾后晚到的 abort 不得再发——
    // session 级取消会误杀同会话后续在途请求。
    const onAbort = () => {
      if (!this.rpc.has(id)) return
      this.cancelRemote(socket, 'abort')
      this.settle(id, o.clientRequestId, new Error('aborted'))
    }
    o.signal?.addEventListener('abort', onAbort, { once: true })

    try {
      if (this.closedError) throw this.closedError
      socket.send(this.rpc.requestFrame(id, '_aicoda.tech/llm/complete', completeParams))
      armIdle()
    } catch (e) {
      this.settle(id, o.clientRequestId, toError(e))
    }
    try {
      const res = await result
      return (res !== null && typeof res === 'object' ? res : {}) as Record<string, unknown>
    } catch (e) {
      // fail-back（alignment T1）：-32601 = 服务端无 _aicoda.tech/llm/complete（能力门放宽为
      // 「未广告暂定可用」后的兜底）。静态条件不自愈 → sticky，本请求与后续请求都回退 SSE。
      if (e instanceof LlmTunnelRpcError && e.rpcCode === -32601) {
        const sticky = new LlmTunnelUnavailable('server lacks _aicoda.tech/llm/complete (-32601)')
        this.sink.set(sticky)
        tunnelLog('llm_tunnel_disabled', { reason: sticky.message }, { level: 'warn', sessionId: this.boundSessionId })
        throw sticky
      }
      // -32051 网关错误：作废本会话后再上抛，让上层的整请求重发落到**新会话**上。
      // 不作废的话重发会复用同一 platformSessionId —— 实测服务端在网关故障后该会话变黑洞
      // （见下方 discardSessionAfterGatewayError 注释的现场数据）。
      // auth_expired 那支已在 mapRpcError 转成 401 upstream 错误，不会走到这里。
      if (e instanceof LlmTunnelRpcError && e.rpcCode === -32051) {
        this.discardSessionAfterGatewayError(e)
      }
      throw e
    } finally {
      if (idleTimer) clearTimeout(idleTimer)
      o.signal?.removeEventListener('abort', onAbort)
      this.streams.delete(o.clientRequestId)
      this.rpc.discard(id)
    }
  }

  /**
   * 网关错误（-32051）后作废当前平台会话，让下一次请求重新 session/new。
   *
   * 现场（2026-07-31，会话 d2159f80 / platformSessionId session_fbfb51945ed0）：同一会话内
   * `-32051 llm gateway error` 连出 4 次，前 3 次都是「重发一次即 200」；第 4 次之后同一会话
   * 上的两次重发**零帧零响应**，各等满 TTFB 窗口（329982ms / 329986ms）才 abort，用户侧表现
   * 为卡死 11 分钟。三次尝试同属一个 clientRequestId，服务端既不回数据也不回错误 —— 该会话在
   * 网关故障后变成黑洞。
   *
   * 客户端无法探知服务端会话的真实状态，故取保守侧：**每次** -32051 都弃用会话。代价是一次
   * 重连 + session/new（实测 ~900ms），远小于「撞上黑洞再等一个完整窗口」的风险；即便服务端
   * 整体不可用，新建会话也会快速失败而不是静默挂起。
   *
   * 只清身份不置 sink：网关错误是服务端瞬态故障，不该把隧道整条判负（那会让本可用的隧道
   * 回落 SSE）。socket 同步置空是防竞态的关键 —— close 事件异步到达，期间若有请求进来，
   * ensureConnected 会复用旧 socket 连带旧会话，作废就白做了。
   *
   * ⚠️ 收尾必须走本代 teardown，不能只 `socket.close()` 等 close 事件回来：网关变黑洞时对端
   * 通常也不回 close 帧，ws 实现要等自己的关闭握手超时（实测量级几十秒）才派发 close，而重连
   * 只要 ~900ms。届时旧代 close 走 dispatchClose 时本代 stale 仍是 false，handleClose 会照常
   * 执行 —— 它操作的全是实例级共享态：把**新**连接的 socket 置空、清掉新代心跳（半开判死从此
   * 失效）、failPending 判负新连接上的在途请求。teardown 则在本方法的同步段就置 stale + 收尾，
   * 迟到的 close 事件落到已 stale 的那一代上，是个 no-op。
   */
  private discardSessionAfterGatewayError(e: LlmTunnelRpcError): void {
    if (!this.platformSessionId) return // 已被别的路径作废（重建竞态），不重复关连接
    this.platformSessionId = null
    tunnelLog(
      'llm_tunnel_session_discarded',
      {
        reason: 'gateway_error',
        rpcCode: e.rpcCode,
        // 服务端在 error.data.reason 里区分故障类型（gateway_unreachable / upstream_timeout /
        // auth_expired…）。这是「网关连不上」与「上游超时」的唯一分界点，而两者的排查方向
        // 完全不同：前者查网关本身，后者查上游模型/转发。2026-08-01 那次排查就卡在只记了
        // message —— 546ms 的快速失败与长时间超时在日志里长得一模一样。
        upstreamReason: rpcReason(e) ?? null,
        detail: rpcDetail(e) ?? e.message,
      },
      { level: 'warn', sessionId: this.boundSessionId },
    )
    const teardown = this.teardownCurrent
    if (!teardown) return // 本代已收尾（或握手期未装配），没有连接可弃
    // 置 stale + handleClose（清 socket/心跳/在途）+ close socket，全在同步段完成
    teardown(new Error('llm tunnel session discarded after gateway error'))
  }

  close(): void {
    if (this.closedError) return
    const error = new Error('llm tunnel client closed')
    this.closedError = error
    for (const reject of this.closeListeners) reject(error)
    this.closeListeners.clear()
    const teardown = this.teardownConnecting ?? this.teardownCurrent
    this.teardownConnecting = null
    if (teardown) teardown(error)
    else this.handleClose(error)
  }

  /** Reject local waiters immediately even when an external dial cannot be canceled. */
  private untilClosed<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const onClose = (error: Error) => {
        this.closeListeners.delete(onClose)
        reject(error)
      }
      // Keep a rejection handler on abandoned work, including late factory failures.
      promise.then(value => {
        this.closeListeners.delete(onClose)
        if (this.closedError) reject(this.closedError)
        else resolve(value)
      }, error => {
        this.closeListeners.delete(onClose)
        reject(error)
      })
      if (this.closedError) onClose(this.closedError)
      else this.closeListeners.add(onClose)
    })
  }

  private settle(id: number, clientRequestId: string, err: Error): void {
    this.streams.delete(clientRequestId)
    this.rpc.rejectPending(id, err)
  }

  /** 服务端侧收工：acp_ade 只认 session/cancel（session 级 task.cancel；池的 pickTarget 只派给
   *  !isBusy() 的 client ⇒ 单 client 单在途，故等价请求级取消）。三条本地判负路径（idle 超时 /
   *  abort / 帧处理抛错）共用本入口——漏发任何一条都会让服务端在客户端已放弃后继续生成，
   *  上层重发又被派到另一 client，两边并行烧模型（codex R5 P2）。
   *  发不出去（连接已断）时本地收尾即可，不上抛。
   *  会话身份同样只认服务端 session/new 的返回值：为空（重建竞态窗口）时静默跳过发帧——
   *  拿 icode 本地 randomUUID 发 session/cancel 只会取消一条不存在的会话，还可能建脏会话。 */
  private cancelRemote(socket: AcpSocket | null, reason: string): void {
    const sessionId = this.platformSessionId
    if (!sessionId) return
    try {
      socket?.send(this.rpc.notifyFrame('session/cancel', { sessionId }))
      tunnelLog('llm_tunnel_cancel', { reason }, { sessionId: this.boundSessionId })
    } catch {
      /* 连接已断，本地收尾即可 */
    }
  }

  private async ensureConnected(hostSessionId?: string): Promise<AcpSocket> {
    if (this.closedError) throw this.closedError
    const unavailable = this.sink.get()
    if (unavailable) throw unavailable
    if (this.socket) return this.socket
    // 拨号也刷新一次：available() 探针不经 complete()，此路进来时 boundSessionId 可能还没设过。
    // 调用方透传了已解析字符串时以它为准——裸 rebind 会用 ALS/env 现场解析结果**覆盖** complete()
    // 刚 pin 的值，而 pin 存在的理由正是 ALS 可能已随 teardownThread 消失（此时 resolve 落到进程级
    // LOOM_SESSION_ID = daemon 启动那个 tab），覆盖回去等于把归属记到别的会话头上。
    if (hostSessionId) this.boundSessionId = hostSessionId
    else this.rebindSessionId()
    if (!this.connecting) {
      const startedAt = Date.now()
      this.connecting = this.connect().finally(() => {
        this.lastDialMs = Date.now() - startedAt
        this.connecting = null
      })
    }
    return this.connecting
  }

  /** 会话失效重建一次（acp_ade：会话被服务端清掉时 initialize 回 -32602 Session not found）；
   *  仍失败按连接错误上抛，不循环。重建走新生成的会话 id（connectOnce 内 session/new）。 */
  private async connect(): Promise<AcpSocket> {
    try {
      return await this.connectOnce()
    } catch (e) {
      if (this.closedError) throw this.closedError
      if (e instanceof LlmTunnelRpcError && e.rpcCode === -32602 && isSessionNotFound(e)) {
        tunnelLog('llm_tunnel_session_new', { recreate: true }, { level: 'warn', sessionId: this.boundSessionId })
        this.platformSessionId = null
        return await this.connectOnce()
      }
      throw e
    }
  }

  private async connectOnce(): Promise<AcpSocket> {
    if (this.closedError) throw this.closedError
    const { env } = this.opts
    const factory = this.opts.factory ?? prodSocketFactory
    const timeoutMs = this.opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS
    const connectStartedAt = Date.now()
    // 建会话走同连接内 session/new（2026-07-20 服务端定稿，替换 HTTP /session/create）。
    // 会话 id 由服务端生成（2026-07-23 决策「平台会话 id 唯一来源是服务端」）：首连不带 session_id
    // query（服务端仅对首帧 session/new 放行无 session_id 的连接）→ session/new 不传 user_session_id
    // → 服务端建会话、生成 id 并回写连接级 session_id → 客户端记下响应里的 id。
    // 重连（platformSessionId 已有值）沿用它拼 query，服务端 initialize 按它命中既存会话。
    const needCreate = this.platformSessionId === null
    const routingRevision = env.modelRoutingRevision?.trim() || undefined
    // 代际隔离：本次 connect 产出的 socket 一旦被放弃（连接超时 / 握手失败）或已收尾
    // （断线 handleClose 跑过一次），其后续回调不得再碰共享状态——否则超时后晚到的
    // socket、或已断线 socket 的重复 error 事件，会把后续重连的 socket/pending 清掉。
    let stale = false
    const dispatchClose = (e: Error) => {
      if (stale) return
      stale = true
      this.handleClose(e)
    }
    const socketP = factory(
      // 已有会话 id（重连）必带 session_id query；首连无 id 只带 user_id，靠首帧 session/new 建会话
      buildConnectUrl(env.endpoint, this.platformSessionId ?? '', env.identity.user_id),
      {
        onMessage: (d) => {
          if (!stale && !this.closedError) this.rpc.handleFrame(d)
        },
        onClose: () => dispatchClose(new Error('llm tunnel socket closed')),
        onError: (e) => dispatchClose(e),
      },
      env.bearer ? { headers: { Authorization: `Bearer ${env.bearer}` } } : undefined,
    )
    let socket: AcpSocket
    try {
      socket = await withTimeout(this.untilClosed(socketP), timeoutMs, `llm tunnel timeout after ${timeoutMs}ms`)
    } catch (e) {
      stale = true
      // 连接超时后 factory 晚到成功：关闭防泄漏；晚到失败：吞掉防 unhandled rejection
      socketP.then(
        (s) => {
          try {
            s.close()
          } catch {
            /* ignore */
          }
        },
        () => {},
      )
      throw e
    }

    const teardown = (error: Error) => {
      dispatchClose(error)
      try { socket.close() } catch { /* ignore */ }
    }
    if (this.closedError || stale) {
      const error = this.closedError ?? new Error('llm tunnel socket closed while connecting')
      teardown(error)
      throw error
    }
    this.teardownConnecting = teardown

    // session/new（首连建会话）+ initialize（serviceMode=LLM，spec §2）。⚠️ this.socket 只在
    // 握手全部成功后才赋值——半初始化的 socket 被 ensureConnected 复用会绕过能力门；
    // 任何失败路径都要 close 防泄漏。phase 标记让 -32602 sticky 判定只作用于 initialize：
    // session/new 的 -32602（如 Workspace not found）是环境/配置问题，非 sticky，下请求重试。
    let phase: 'session/new' | 'initialize' = 'session/new'
    try {
      if (needCreate) {
        const newId = this.rpc.nextId()
        const newP = this.rpc.register(newId)
        socket.send(this.rpc.requestFrame(newId, 'session/new', {
          // 不传 user_session_id：服务端生成 id 并回写连接级绑定，客户端从响应取回（2026-07-23 决策）
          workspace_id: env.identity.workspace_id,
          // user_id：会话归属字段，与其余三条建会话路径同口径；connect query 也带同一值（同源 identity）。
          // 客户端先行——可见的 adeworker 分支还写死 user_id=workspace_metadata.user_id、不读本键，
          // 服务端改造同步进行中。空则整键省略（不把空值发给服务端，免得顶掉服务端兜底归属）。
          ...(env.identity.user_id ? { user_id: env.identity.user_id } : {}),
          ade_id: env.identity.ade_id,
          ade_role: env.identity.ade_role,
          project_id: env.identity.project_id,
          process_mode: 'default',
          // 前缀 + 拨号者宿主会话 id（口径与不挂聊天标题的理由见 newSessionTitle 注释）
          title: this.newSessionTitle(),
          // client_type 恒 'app'（2026-07-24 并入）：与其余面向 adeworker 的建会话帧同口径，
          // 服务端 acp_api 读顶层键、缺省落 'web' 会归属错乱。隧道会话的内部分类改由服务端
          // agent_kind 承担（此前的专用值 'llm-tunnel' 是服务端没有分类字段时的临时替代，
          // 见 spec 2026-07-23 与 backlog D1/D2）。title 同名仅供人工辨认，不是分类依据。
          client_type: 'app',
          // session_type=MAIN(3)：隧道承载的是主 agent 的用户对话；agent 自建子会话走 A2A(2)
          //（AdeSubsessionTool 两条建会话路）。取值与服务端登记见 services/loomSessionType.ts 头注释。
          session_type: LOOM_SESSION_TYPE_MAIN,
          ...(routingRevision
            ? { model_routing_revision: routingRevision }
            : {}),
        }))
        let created: any
        try {
          created = await withTimeout(newP, timeoutMs, `llm tunnel timeout after ${timeoutMs}ms`)
        } finally {
          this.rpc.discard(newId)
        }
        if (this.closedError) throw this.closedError
        const sid = created?.sessionId
        if (typeof sid !== 'string' || sid === '') throw new Error('[llmTunnel] session/new result missing sessionId')
        // 响应里的 id 就是会话身份：服务端建会话时已把它回写成连接级 session_id，后续
        // llm/complete / session/cancel 按 this.platformSessionId 发，与服务端逐帧校验的连接级 id 一致。
        this.platformSessionId = sid
        tunnelLog('llm_tunnel_session_new', { platformSessionId: sid }, { sessionId: this.boundSessionId })
      }

      phase = 'initialize'
      const initId = this.rpc.nextId()
      const initP = this.rpc.register(initId)
      socket.send(this.rpc.requestFrame(initId, 'initialize', initializeParams('LLM', 'loom-icode-llm', {
        sessionId: this.platformSessionId,
        ...(routingRevision ? { modelRoutingRevision: routingRevision } : {}),
      })))
      let initRes: any
      try {
        initRes = await withTimeout(initP, timeoutMs, `llm tunnel timeout after ${timeoutMs}ms`)
      } finally {
        this.rpc.discard(initId)
      }
      if (this.closedError) throw this.closedError
      // 能力门三态（alignment T1）：true → 显式广告可用；false → 服务端显式关闭，sticky；
      // 未广告（acp_ade 现状）→ 暂定可用，靠 complete 的 -32601 fail-back 兜底。
      const cap =
        initRes?.capabilities?._meta?.['aicoda.tech']?.llmTunnel ??
        initRes?.agentCapabilities?._meta?.['aicoda.tech']?.llmTunnel
      if (cap === false) {
        const sticky = new LlmTunnelUnavailable('capabilities._meta["aicoda.tech"].llmTunnel === false (server disabled)')
        this.sink.set(sticky)
        tunnelLog('llm_tunnel_disabled', { reason: sticky.message }, { level: 'warn', sessionId: this.boundSessionId })
        throw sticky
      }
      this.capAdvertised = cap === true
      // cache_control 承载能力（productionization design §4）：仅显式 true 视为支持；未广告=不携带
      // （安全侧，防非 Anthropic 上游 400）。池按 clients[0].cacheControlSupported() 读取（首个成功
      // initialize = 池的探针 client，同质假定），无需回调上报。
      this.cacheControlAdvertised =
        (initRes?.capabilities?._meta?.['aicoda.tech']?.llmTunnelCacheControl ??
          initRes?.agentCapabilities?._meta?.['aicoda.tech']?.llmTunnelCacheControl) === true
      // LOOM PATCH (multimodal): 多模态能力三态（spec 2026-08-04 §5，2026-08-05 修订为单键）。
      // 唯一权威是标准 ACP 的 `promptCapabilities.image` —— adeworker feat/acp_lqs 的
      // format_initialize_response 按 ADE 的 multimodal 配置动态返回它。早期设计里还要求一个
      // `multimodalParse` 契约键来标记「服务端已实现两阶段解析」，但服务端最终选了单阶段透传
      // （含图请求整体交给多模态模型），不存在需要客户端配合的解析契约；再要求第二个键只会让
      // 能力永远停在 unknown、门控永不生效。缺字段仍是 unknown（旧服务端）= legacy。
      // 读法与上面两个能力对齐：逐字段双前缀回退，不做整对象二选一。
      const mmImage =
        initRes?.capabilities?.promptCapabilities?.image ??
        initRes?.agentCapabilities?.promptCapabilities?.image
      this.multimodalAdvertised =
        mmImage === true ? 'supported' : mmImage === false ? 'unsupported' : 'unknown'
    } catch (e) {
      if (this.teardownConnecting === teardown) this.teardownConnecting = null
      // -32602 = 服务端拒绝本 initialize 参数（仅 initialize 阶段判 sticky）。两种语义
      // （alignment S6，暂靠 detail 文本判别）：Session not found → 会话失效（瞬态，可重建），
      // 非 sticky 上抛；其余（Service mode not specified / 不认 LLM）→ 老部署不支持 LLM 模式，
      // 静态条件 sticky。session/new 阶段的任何错误都按普通连接失败处理。
      if (phase === 'initialize' && e instanceof LlmTunnelRpcError && e.rpcCode === -32602 && !isSessionNotFound(e)) {
        const sticky = new LlmTunnelUnavailable(`initialize rejected (-32602): ${rpcDetail(e) ?? e.message}`)
        this.sink.set(sticky)
        tunnelLog('llm_tunnel_disabled', { reason: sticky.message }, { level: 'warn', sessionId: this.boundSessionId })
        // 走通用清理路径（close 防泄漏），最终抛出 sticky 错误
        e = sticky
      }
      // 先置 stale 再 close：close 触发的 onClose 不得再进 handleClose（本代未安装过，
      // 共享状态里没有它的东西可清；乱清会波及并行发起的下一代连接）
      stale = true
      try {
        socket.close()
      } catch {
        /* ignore */
      }
      throw e
    }

    // capAdvertised=false 是 acp_ade 现状（未广告=暂定可用，靠 -32601 fail-back 兜底），
    // 不是异常；两者都落 info，由 meta 区分。
    tunnelLog(
      'llm_tunnel_initialize',
      { capAdvertised: this.capAdvertised, cacheControlAdvertised: this.cacheControlAdvertised },
      { sessionId: this.boundSessionId },
    )
    tunnelLog(
      'llm_tunnel_connect',
      { host: this.hostForLog(), connectMs: Date.now() - connectStartedAt },
      { sessionId: this.boundSessionId },
    )
    this.socket = socket
    // 主动收尾入口（心跳判死用）：复用 dispatchClose 的本代 stale 闸（置 stale → handleClose，
    // 让本 socket 后续迟到的 close/error 事件失效），外加显式 close 防 FD 泄漏（判死的 socket
    // 没人再 close 它）。闭包按代捕获、只被同代 heartbeat 回调引用——不设实例字段，杜绝
    // 旧代定时器经实例间接杀掉新代健康连接的错位。
    if (this.teardownConnecting === teardown) this.teardownConnecting = null
    // 同步暴露给闭包外的收尾路径（-32051 弃会话）；handleClose 清空，见字段注释的读者约束
    this.teardownCurrent = teardown
    this.opts.onReady?.()
    if (this.closedError) throw this.closedError
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.awaitingHeartbeatAck = false
    this.heartbeat = setInterval(() => {
      // 上一周期发了心跳却整周期零入站（含 heartbeat_ack / 流帧 / 响应）→ 半开死连，主动收尾。
      // 检测延迟 1~2 个心跳周期，远优于靠 IDLE_TIMEOUT_MS(360s) 的被动超时。
      if (this.awaitingHeartbeatAck) {
        tunnelLog(
          'llm_tunnel_heartbeat_dead',
          { intervalMs: this.opts.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS },
          { level: 'warn', sessionId: this.boundSessionId },
        )
        teardown(new Error('llm tunnel heartbeat timeout (half-open connection)'))
        return
      }
      try {
        this.socket?.send(HEARTBEAT_FRAME)
        this.awaitingHeartbeatAck = true
      } catch {
        /* onClose 会收尾 */
      }
    }, this.opts.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS)
    return socket
  }

  private handleClose(err: Error): void {
    // 断线本身是排查线索（在途请求会被判负、上层整请求重发）；由 boundSessionId 归属会话——
    // close 回调不在 turn 的 ALS 上下文里。
    tunnelLog(
      'llm_tunnel_closed',
      { outstanding: this.outstanding, error: err.message, rawError: extractRawError(err) },
      { sessionId: this.boundSessionId },
    )
    this.socket = null
    // 本代已收尾：teardown 不再有可收的东西，留着会让下一次 -32051 对着旧代空转
    this.teardownCurrent = null
    this.awaitingHeartbeatAck = false
    // LOOM PATCH (multimodal): 断线即把多模态广告打回 unknown（codex R2 P2）。
    // 为什么只有它需要复位、capAdvertised / cacheControlAdvertised 不需要：那两个都在
    // tunnelFetch 里 `await available()` **之后**才读（:318 → :325，注释明写这是设计前提），
    // 重连必然先刷新再读；而 multimodalSupported() 是在 queryModel 的出站规整里读的，
    // 早于任何 available()。不复位的话，重连后的首个请求会沿用断线前的冻结值——
    // 陈旧 unsupported 把补好配置的 ADE 的图错剥掉，陈旧 supported 则把图发去再吃一次 -32052。
    // unknown = legacy 放行，是这条路径上唯一不会造成错剥的缺省。
    this.multimodalAdvertised = 'unknown'
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    // 断线不续传（spec §8）：在途全部 reject，整请求重发由上层驱动——首 chunk 前
    // reject 穿透 tunnelFetch 上抛，SDK 包成 APIConnectionError 后由 claude.ts withRetry
    // （主循环 maxRetries=0）或 SDK 自身 maxRetries（其余调用路径）重试；首 chunk 后
    // reject 落成 SSE event:error 帧，SDK Stream 抛 APIError → claude.ts 流错误捕获
    // 走非流式整请求重发（与 SSE 直连中途断流同路径）
    this.rpc.failPending(err)
    this.streams.clear()
  }

  /** rpc core 分派后的 method 通知：只关心流帧，其余忽略（响应 / heartbeat_ack / -32601 已在 core 处理）。
   *  reasoning_content 原样透传——thinking 块合成在状态机层（stream.ts / chunkAccumulator，B8），
   *  传输层零感知（旧「忽略 + 记一次日志」随 B8 落地移除）。 */
  private handleNotification(msg: any): void {
    if (msg?.method !== '_aicoda.tech/llm/stream') return
    const rid = msg.params?._meta?.clientRequestId
    const entry = typeof rid === 'string' ? this.streams.get(rid) : undefined
    const body = msg.params?.body
    if (entry && body !== null && typeof body === 'object') {
      // 流帧路：本回调在 socket message 监听器里跑，ALS 是拨号轮的 —— 必须传捕获值
      noteMalformedReasoning((body as any)?.choices?.[0]?.delta?.reasoning_content, this.boundSessionId)
      try {
        entry.onChunk(body as Record<string, unknown>)
      } catch (e) {
        // 帧翻译 fail-closed（如 chunkAccumulator 对缺 index 的 tool_call delta 抛错）不得穿透：
        // 本方法由 AcpRpcCore.handleOne → handleFrame → ws onMessage 同步调用，外抛即成 daemon
        // 未捕获异常，且本请求无人判负、空等到 idle 超时。就地判负=错误按原路交给请求持有方
        // （tunnelFetch 的 await client.complete 抛出 → SDK 侧正常错误路径），与流式路径 onChunk
        // 已有的 try/catch 同构。只影响本 clientRequestId，同连接其它在途请求不受牵连。
        // 判负前先让服务端收工：否则客户端已放弃、服务端还在生成，上层重发落到另一 client
        // 就成了两边并行烧模型（codex R5 P2，与 idle/abort 两路同一口径）。
        this.cancelRemote(this.socket, 'chunk-translate-failed')
        this.settle(entry.id, rid as string, toError(e))
      }
    }
  }
}

function mapRpcError(error: { code?: number; message?: string; data?: any }): Error {
  if (error.code === -32050 && error.data) {
    const status = typeof error.data.status === 'number' ? error.data.status : 500
    const retryAfterMs = typeof error.data.retryAfterMs === 'number' ? error.data.retryAfterMs : undefined
    // adeworker 将原始异常放在 data.detail；同时兼容直接携带 data.error 的服务端。
    const detail = typeof error.data.detail === 'string' && error.data.detail.trim()
      ? error.data.detail : error.message
    const errorBody = error.data.error ?? { error: { message: detail || '上游服务异常' } }
    return new LlmTunnelUpstreamError(status, errorBody, retryAfterMs)
  }
  // -32051 隧道自身错误（spec §6）：auth_expired 映射 401 走内核既有鉴权失败链路；
  // 其余 reason（gateway_unreachable / upstream_timeout）当连接类错误抛出 → SDK 整请求重试
  if (error.code === -32051 && error.data?.reason === 'auth_expired') {
    return new LlmTunnelUpstreamError(401, { error: { message: String(error.data?.message ?? 'auth expired') } })
  }
  return new LlmTunnelRpcError(error.code, error.data, `[llmTunnel] rpc error ${String(error.code)}: ${String(error.message ?? '')}`)
}

/** acp_ade 的 -32602 双语义判别（alignment S6：临时靠 detail 文本，已提服务端分码） */
function rpcDetail(e: LlmTunnelRpcError): string | undefined {
  const d = (e.rpcData as any)?.detail
  return typeof d === 'string' ? d : undefined
}
/** 服务端故障分类（-32051 的 error.data.reason）：gateway_unreachable / upstream_timeout / auth_expired… */
function rpcReason(e: LlmTunnelRpcError): string | undefined {
  const r = (e.rpcData as any)?.reason
  return typeof r === 'string' ? r : undefined
}
function isSessionNotFound(e: LlmTunnelRpcError): boolean {
  return /session\b.*not found/i.test(rpcDetail(e) ?? '')
}

/** 异常形状 reasoning_content（存在但非字符串 = 协议漂移）真·进程级只记一次（codex R2 P3：
 *  池最多 8 个 client，per-client flag 会告警 8 次；模块级状态跨 client / 跨路径共享）。
 *  B8 降级护栏是「忽略 + 记日志」——全静默会让漂移与「模型无 reasoning」不可区分。
 *  流帧路径（handleNotification）与母 spec result.body 路径（tunnelFetch 非流式）共用本入口。 */
let malformedReasoningNoted = false
export function noteMalformedReasoning(rc: unknown, sessionId?: string): void {
  if (malformedReasoningNoted) return
  if (rc === undefined || rc === null || typeof rc === 'string') return
  malformedReasoningNoted = true
  // sessionId 必须由调用方给：流帧路的调用点在 socket 的 message 回调里，其 ALS 继承的是
  // **拨号那一轮**的上下文 ⇒ 现场解析会把告警记进拨号 tab 的日志。而这是**进程级 once**，
  // 记错就没有第二次机会（内部 sweep 同族第 2 条）。非流式调用点在 await 续体里，不传即可。
  tunnelLog(
    'llm_tunnel_dialect_drift',
    { what: `malformed reasoning_content (type=${typeof rc}) — ignored by thinking synthesis; expected string` },
    { level: 'warn', sessionId },
  )
}
/** 测试用：重置进程级去重标志 */
export function resetMalformedReasoningNoteForTest(): void {
  malformedReasoningNoted = false
}
