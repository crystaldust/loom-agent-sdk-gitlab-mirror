import { formatRawErrorSummary, sanitizeErrorText } from '@loom/host-protocol'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import { currentLogSessionId, logEventTo } from '../../sessionLogger.js'
import { logForDebugging } from '../../utils/debug.js'

/**
 * LLM 隧道生命周期事件的**唯一出口**（spec docs/specs/2026-07-22-llm-tunnel-observability-design.md §3.2）。
 *
 * 背景：隧道全程走 WS 帧，不经 traceableFetch，此前所有转折点只有 logForDebugging —— 须开
 * DEBUG 才写、且写到独立 debug 文件，宿主 Log 面板与会话导出完全看不到。同类教训见
 * AdeSubsessionTool 的 subsession_teardown（2026-07-10）。
 *
 * ⚠️ 出口强制脱敏是本模块存在的首要理由，勿绕过：
 *   - cli_event.message 属 NON_SECRET_STRING_FIELD_PATHS → 落盘端 scrubSecretTextFields 显式跳过；
 *   - cli_event.meta 是 z.unknown() → 覆盖率 gate 自动豁免，且 scrubSecretTextFields 是
 *     **白名单**擦除（SECRET_TEXT_FIELD_PATHS 8 条不含 meta.*）→ 零自动擦除。
 * 故 message 只收枚举值（类型即约束），meta 的所有 string 值在此统一过 sanitizeErrorText。
 * services/llmTunnel/ 内禁止直接调 logInfo / logError / logForDebugging（tunnelLog.test.ts
 * 源码扫描钉死）。
 */
export type TunnelLogEvent =
  | 'llm_tunnel_connect'
  | 'llm_tunnel_connect_failed'
  /** 拨号退避命中：本次**没有**拨号，与 connect_failed 分开记，否则按事件名统计会把退避算成失败 */
  | 'llm_tunnel_connect_cooldown'
  | 'llm_tunnel_session_new'
  | 'llm_tunnel_initialize'
  | 'llm_tunnel_disabled'
  | 'llm_tunnel_fallback'
  /** SSE 兜底被开关关闭，本次请求硬失败（spec 2026-07-23-llm-tunnel-fallback-toggle-design） */
  | 'llm_tunnel_fallback_blocked'
  /** 逃生口把「流无终结帧」降级成正常收尾（LOOM_LLM_TUNNEL_ALLOW_TRUNCATED=1）——
   *  降级后半截回答与正常回答在 UI 上无法区分，此事件是唯一可观测点 */
  | 'llm_tunnel_truncated_stream'
  | 'llm_tunnel_heartbeat_dead'
  /**
   * 客户端主动弃用当前平台会话（网关错误后），下次请求走新的 session/new。
   * 排查时这是「同一 session 连续故障」与「客户端已自愈换会话」的分界点。
   */
  | 'llm_tunnel_session_discarded'
  /**
   * 流终止时的保活帧汇总（仅在本次流确实收到过服务端保活空 delta 帧时发）。
   * 保活帧对 SDK 事件不可见（方言状态机产零事件），此前在任何日志里都无痕迹 ——
   * 排查「是服务端没发保活、还是客户端没收到」只能靠推断。maxFrameGapMs 是最直接的
   * 判据：逼近 LOOM_STREAM_IDLE_TIMEOUT_MS 即说明保活间隔不足以撑住看门狗。
   */
  | 'llm_tunnel_keepalive_summary'
  | 'llm_tunnel_closed'
  | 'llm_tunnel_pool_grow'
  | 'llm_tunnel_queued'
  | 'llm_tunnel_cancel'
  | 'llm_tunnel_dialect_drift'
  /**
   * 黑名单裁决帧被拒（信封 schema 不符 / 版本不支持）——本轮退化为无拦截（fail-open）。
   * spec 2026-08-04-blacklist-verdict-passthrough-design §7 的兜底论证就依赖这条可 grep。
   */
  | 'llm_tunnel_blacklist_verdict_rejected'
  /**
   * 黑名单裁决帧已入 registry（blockedCount = 接受条目数，rejectedEntries = 逐条目校验失败数，
   * coercedEntries = 展示字段被 `.catch('')` 兜底数 —— 非零即服务端字段形状漂移，拦截仍生效
   * 但规则文案会退化成「未知规则」）。
   */
  | 'llm_tunnel_blacklist_verdict_received'
  /**
   * 裁决帧顶层同时带了 choices / usage —— 违反 CR §2「verdict 为独立控制帧」。整帧被改道，
   * 这些 payload 随之丢弃（usage 少报 / 内容截断），且到不了会报 dialect_drift 的状态机。
   */
  | 'llm_tunnel_blacklist_verdict_payload_dropped'
  /**
   * 本轮 tool_use 分拣完毕后仍有本轮涉及请求的裁决条目无人认领 —— 服务端与客户端对 tool_call
   * 集合认知不一致（协议 bug 或 id 键空间断裂），黑名单在此形态下静默 fail-open，必须留信号。
   */
  | 'llm_tunnel_blacklist_verdict_unconsumed'
  /**
   * 流式 tool_call 块已开后才到达非空且不同的 id（name 先到、id 后到的方言形状）——
   * content_block_start 已发射无法回填，本路配对键（emittedId）与非流式累积器（lateId）
   * 该形状下必然分叉，verdict 按 lateId 下发时流式路拦不住。现网未观测到此形状；命中即
   * 需要推动上游修帧序或服务端改 id 语义，此 warn 是唯一暴露点。
   */
  | 'llm_tunnel_tool_call_id_drift'
  /**
   * 出向 tool schema 被归一化到 LWS-1 方言（spec 2026-08-05-tool-schema-dialect-normalization-design）。
   * meta.hits 是规则 id → 命中次数；语义有损的规则（删条件关键字 / $ref 剥兄弟键 / ANY_SCHEMA
   * 兜底 / 守卫超限）走 warn 且逐工具一条，等价改写走 info 且全部工具合并成一条。
   * ⚠️ 不落 schema 原文：MCP 工具的 description 可能含用户私有信息。工具名同样分档 ——
   * 内置记真名，mcp__ 前缀只记 8 位 hash（server 名来自用户配置，可能是内部系统代号）。
   */
  | 'llm_tunnel_tool_schema_normalized'
  /**
   * 归一化自身抛错，本工具的 parameters 回落原样发出（即维持本改动前的行为）。
   * 命中即说明归一化器有 bug —— 它是纯函数，正常路径不该抛。
   */
  | 'llm_tunnel_tool_schema_error'

export interface TunnelLogOpts {
  level?: 'info' | 'warn' | 'error'
  /**
   * 显式会话绑定。心跳定时器 / socket close 回调 / 池扩容脱离了 turn 的 ALS 上下文，
   * currentThreadSessionId() 取不到会落进 _orphan-<date> 桶（宿主不索引 = 等于丢失）。
   * 调用方在仍有上下文时捕获一次，透传给其所有异步回调。
   */
  sessionId?: string
  /** 同 key 首次必发，其后 60s 窗口内合并；窗口结束后的首条带 meta.suppressed 计数。 */
  throttleKey?: string
}

const THROTTLE_WINDOW_MS = 60_000
/** throttleKey 出口截断上限：调用方拼 key 时不设界，条目大小的上限落在本模块。 */
const MAX_THROTTLE_KEY_LEN = 128
/** 条目数上限：超过即惰性回收过期条目（摊还 O(1)，不用定时器——那会给 daemon 加一个永不释放的 handle）。 */
const MAX_THROTTLE_ENTRIES = 256
/** 存窗口**起始时刻**而非绝对到期点：窗口长度是读取时求值的，测试改窗口能作用到已有条目。 */
const throttle = new Map<string, { since: number; suppressed: number }>()

/**
 * 测试注入：拦截落盘出口（生产恒为 null，走 sessionLogger.logEventTo）。
 * 第二参是**实际用于落盘路由**的 sessionId —— 只断言 ev.sessionId 会漏掉「内容对、文件写错」
 * 这一类缺陷（本模块被 codex R1 P2 抓到的正是它）。
 */
let sinkForTest:
  | ((ev: Record<string, unknown>, routeSessionId: string | undefined) => void)
  | null = null
/** 测试注入：限流窗口覆盖（生产恒为 null，用 THROTTLE_WINDOW_MS）。 */
let throttleWindowForTest: number | null = null

export function setTunnelLogSinkForTest(
  sink: ((ev: Record<string, unknown>, routeSessionId: string | undefined) => void) | null,
): void {
  sinkForTest = sink
}

export function setTunnelLogThrottleWindowForTest(ms: number | null): void {
  throttleWindowForTest = ms
}

export function resetTunnelLogThrottleForTest(): void {
  throttle.clear()
}

/** 仅给单测用：限流表当前条目数（钉结构性封顶）。 */
export function throttleSizeForTest(): number {
  return throttle.size
}

/** 嵌套深度上限：超出即塌成标记。隧道日志的 meta 本就是扁平结构，4 层足够且防深链栈开销。 */
const MAX_META_DEPTH = 4
/** 数组元素上限：单条日志不该因一个大数组膨胀（512 字符/串的预算是按字段算的）。 */
const MAX_META_ARRAY = 50

/**
 * meta 出口脱敏：**递归**把所有 string 过 sanitizeErrorText（scrubSecrets + 控制字符替换 +
 * 512 截断），非 string 原始值原样透传。
 *
 * 递归而非只扫顶层：本模块自称「唯一出口 / 出口强制脱敏」，而落盘端对 meta.* 是零自动擦除
 * （白名单 SECRET_TEXT_FIELD_PATHS 不含 meta.*，且只支持一层嵌套）。只扫顶层的话，任何一个
 * 后续调用点写 `{ upstream: { error: '...Bearer sk-...' } }` 就是明文落盘 —— 而模块注释承诺
 * 的恰恰是「meta 的所有 string 值在此统一过 sanitizeErrorText」（codex R1 P1）。
 *
 * Error / Map / Date 等非 plain object 不能盲目 Object.entries（Error 的 message/stack 不可
 * 枚举，会被静默清成 {}）：统一降级为脱敏后的字符串。
 */
function sanitizeValue(v: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof v === 'string') return sanitizeErrorText(v)
  if (v === null || typeof v !== 'object') return v
  if (seen.has(v)) return '[circular]'
  if (depth >= MAX_META_DEPTH) return '[depth]'
  seen.add(v)
  try {
    if (Array.isArray(v)) {
      const items = v.slice(0, MAX_META_ARRAY).map((item) => sanitizeValue(item, depth + 1, seen))
      return v.length > MAX_META_ARRAY ? [...items, `[+${v.length - MAX_META_ARRAY} more]`] : items
    }
    // plain object 才逐字段递归；Error 提取可读诊断摘要（含 code/cause），其余转字符串再脱敏
    if (v instanceof Error) return formatRawErrorSummary(v)
    const proto = Object.getPrototypeOf(v)
    if (proto !== Object.prototype && proto !== null) return sanitizeErrorText(String(v))
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) out[k] = sanitizeValue(val, depth + 1, seen)
    return out
  } finally {
    seen.delete(v)
  }
}

function sanitizeMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const seen = new WeakSet<object>()
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(meta)) out[k] = sanitizeValue(v, 1, seen)
  return out
}

function debugText(meta: Record<string, unknown>): string {
  try {
    return JSON.stringify(meta)
  } catch {
    return '[unserializable]' // 循环引用等：debug 行降级，不影响落盘
  }
}

/**
 * 条目数封顶：先清过期，仍超限则丢最旧的一半（宁可少压制一次，也不无界增长）。
 *
 * key 的取值域今天是源码闭集（drift 品种 / fallback 原因 / 'queued'，稳态几十条，逐个调用点
 * 核实过），所以「无界增长」作为**现存缺陷**判定为误报（codex R1 F5 / R6 P2 两次重报，结论
 * 不变）。但有界性不该依赖上游不变量：调用方拼 key 时不设界，上限就该落在本出口。这是硬化，
 * 不是修 bug。
 */
function evictThrottle(now: number, windowMs: number): void {
  for (const [k, v] of throttle) if (now - v.since >= windowMs) throttle.delete(k)
  if (throttle.size < MAX_THROTTLE_ENTRIES) return
  const byAge = [...throttle.entries()].sort((a, b) => a[1].since - b[1].since)
  for (const [k] of byAge.slice(0, Math.ceil(MAX_THROTTLE_ENTRIES / 2))) throttle.delete(k)
}

export function tunnelLog(
  event: TunnelLogEvent,
  meta: Record<string, unknown> = {},
  opts: TunnelLogOpts = {},
): void {
  try {
    let suppressed = 0
    if (opts.throttleKey !== undefined) {
      const now = Date.now()
      const windowMs = throttleWindowForTest ?? THROTTLE_WINDOW_MS
      // key 的取值域今天是源码闭集（drift 品种 / fallback 原因，稳态几十条），但那是**调用方**
      // 的性质：key 由 `${前缀}${String(动态值)}` 拼出，本出口自己无任何上限。在出口截断，让
      // 有界性不再依赖上游不变量（codex R1 P2「无界增长」按现有调用点核实为误报，此处只做硬化）。
      const key = opts.throttleKey.slice(0, MAX_THROTTLE_KEY_LEN)
      if (throttle.size >= MAX_THROTTLE_ENTRIES) evictThrottle(now, windowMs)
      const entry = throttle.get(key)
      if (entry && now - entry.since < windowMs) {
        entry.suppressed++
        return
      }
      suppressed = entry?.suppressed ?? 0
      throttle.set(key, { since: now, suppressed: 0 })
    }
    const level = opts.level ?? 'info'
    const safeMeta = sanitizeMeta(suppressed > 0 ? { ...meta, suppressed } : meta)
    logForDebugging(`[llmTunnel] ${event} ${debugText(safeMeta)}`, { level })
    // 归属必须内容与路由同源：只设 ev.sessionId 不改落盘路径（logEventTo 的注释详述），
    // 于是「显式绑定」会退化成事件体写着 A、文件却落进 _orphan 或别的会话（codex R1 P2）。
    // 兜底刻意不回落内核 state.getSessionId()——那是按 thread 随机的 transcript id，
    // 拿它当宿主会话名会产出宿主永不索引的 <random-uuid>.jsonl；留空即走 _orphan 语义。
    const routeSessionId = opts.sessionId || resolveHostSessionId() || undefined
    const ev = {
      ts: Date.now(),
      type: 'cli_event' as const,
      sessionId: routeSessionId ?? currentLogSessionId(),
      level,
      message: event,
      meta: safeMeta,
    }
    if (sinkForTest) sinkForTest(ev, routeSessionId)
    else void logEventTo(routeSessionId, ev).catch(() => {})
  } catch {
    // 日志副作用绝不上控制流
  }
}
