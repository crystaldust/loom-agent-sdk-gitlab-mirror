import { LRUCache } from 'lru-cache'
import { z } from 'zod'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import { tunnelLog } from './tunnelLog.js'
import { isLlmTunnelConfigured } from './tunnelPool.js'

/**
 * LOOM PATCH（2026-08-04）黑名单流尾裁决（spec docs/specs/2026-08-04-blacklist-verdict-passthrough-design.md §5.1/§5.3）。
 * 服务端全透传模式下，流尾判定命中时在 final_chunk 前下发本形状 chunk（顶层无 choices —— 旧客户端
 * stream.ts / chunkAccumulator 两条重建路径对无 choices chunk 静默跳过，天然向后兼容）。
 * 新客户端在 tunnelFetch 双入口（流式 / 非流式）识别后写入本 registry，queryLoop 于 runTools 前消费。
 */

export const BLACKLIST_VERDICT_OBJECT = 'loom.blacklist_verdict'
const SUPPORTED_VERSION = 1
/**
 * 容量上界与单帧上限**必须**拆开（曾同为 256）：二者相等时一帧合法的满额 verdict 就能把
 * daemon 内其他请求在途、尚未分拣的条目全部静默 LRU 逐出（逐出无任何日志，连 unconsumed
 * warn 都不会有）——防御目的自相抵消。现在单帧最多写 64 条，距 1024 容量差 16 帧，正常
 * 负载下逐出不可达；条目只存截断后的规则串，1024 条内存开销可忽略。
 */
const REGISTRY_CAP = 1024
const REGISTRY_TTL_MS = 5 * 60_000
/** 单帧 blocked 条目上限：超出即按坏帧拒收，防异常服务端用超大数组同步阻塞事件循环 */
const MAX_BLOCKED_PER_VERDICT = 64
/**
 * matched_rule 入库前截断（design-baseline：外部来源字符串进日志 / UI 前默认截断）。
 * 该串会逐字进 tool_result 文案（入会话历史与下一轮请求体）、error_notice banner、子代理
 * 转述文本——不设上界时异常上游一条数 MB 规则串就能撑爆上下文。截断不拒收：拦截语义照常
 * 生效，只约束展示长度。⚠️ 不能改用 .min/.max 拒收——拒掉条目 = 该条拦截 fail-open。
 */
const MAX_RULE_LENGTH = 200
/**
 * tool_call_id 长度上界。**与 matched_rule 的「截断不拒收」相反，此处超限即拒条目**——
 * 二者方向不同是有意的：matched_rule 只进展示，截断后拦截照常生效；tool_call_id 是配对键，
 * 而真实 id 是 `call_xxx` / `toolu_xxx` 量级，超 256 字节的 id 不可能匹配任何真实 tool_use，
 * 拒它零拦截损失。不设界则条目数上限（64/帧、1024 容量）对**字节量**一无所束：伪造帧
 * （spec §7：全透传下无法与真裁决区分）用数 MB 的 id 就能把 registry 撑到数百 MB 并钉住
 * 整个 TTL，前缀清扫还要逐个 startsWith 巨键。
 */
const MAX_TOOL_CALL_ID_LENGTH = 256

/**
 * 单个 blocked 条目——逐条目校验（整帧 all-or-nothing 会让一个坏条目吃掉同帧其余合法拦截）。
 *
 * ⚠️ 严格度按「该字段是否参与拦截判定」分层，别拉平：
 * - tool_call_id 是唯一的配对键 → strict（min 1 保证可配对、max 兜字节量，见上）
 * - tool_name / matched_rule 纯展示（tool_name 甚至从不入库）→ `.catch('')` 兜底而**不**拒收。
 *   硬校验它们等于让一个展示字段的形状漂移放行服务端已精确定位的 rm -rf——与本文件
 *   MAX_RULE_LENGTH 注释「拒掉条目 = 该条拦截 fail-open」同一条教义。空串走
 *   formatBlacklistRules 既有的「未知规则」回落，拦截事实仍完整表达；兜底次数进
 *   coercedEntries 观测，形状漂移不会因此隐身。
 */
const BlockedEntrySchema = z.object({
  tool_call_id: z.string().min(1).max(MAX_TOOL_CALL_ID_LENGTH),
  tool_name: z.string().catch(''),
  matched_rule: z.string().catch(''),
})

/**
 * 帧信封：blocked 元素在此只作宽松形状占位，逐条目严格校验在 intercept 内做。
 * object literal 与 intercept 顶部的手工判别重复，但**权威判别点是手工判别**（它先跑，
 * 且负责「非 verdict 帧返回 false」的语义）——别把手工判别当重复清理掉：删掉后普通 chat
 * chunk 会走 safeParse 失败 → return true 被拦截，整条内容流被吞。
 */
const VerdictChunkSchema = z.object({
  object: z.literal(BLACKLIST_VERDICT_OBJECT),
  loom_blacklist: z.object({
    version: z.number(),
    blocked: z.array(z.unknown()).max(MAX_BLOCKED_PER_VERDICT),
  }),
})

export type BlacklistVerdictEntry = { matchedRule: string }

/**
 * registry 键 = `${encodeURIComponent(请求)}::${tool_call_id}`。
 *
 * ⚠️ 键维度必须是**请求**（clientRequestId）而非会话，会话维度挡不住这三类真实场景：
 * ① 同会话并发循环互干扰：并行 Task 子代理（AgentTool.isConcurrencySafe=true，
 *    runToolsConcurrently 并发跑各自嵌套 queryLoop）与主循环共享同一 resolveHostSessionId
 *    ——会话键下 A 循环的分拣清扫会删掉 B 循环刚注册未消费的在途裁决（拦截被绕过），
 *    低熵 tool_call_id 时更会直接互抢条目（B 被误拦 + A 的真命中放行，双向失效）；
 * ② 跨轮残留误伤：abort / model_error / 回落 reset 等路径注册后不经分拣，会话键下残留
 *    条目在 TTL 内会被下一轮复用同 id（call_0 式低熵顺序 id 真实存在）的良性命令误消费；
 *    请求键下旧请求的键永远不会被新请求的 take 命中，残留只等 TTL 回收；
 * ③ 键空间歧义：sessionId 来自宿主输入 / 自由格式 env，含 `::` 时前缀清扫会跨界误删；
 *    encodeURIComponent 后分隔符不可能出现在键段内。
 *
 * 两侧取值同源闭环：写入侧 = tunnelFetch 请求级解析的 clientRequestId（显式传参——onChunk
 * 由共享 ws socket 的 message 监听器触发，async context 固定在建连 thread，不能在回调里现取）；
 * 读取侧 = 承载该 tool_use 的 assistant 消息的 requestId——tunnelFetch 在合成 Response 上
 * 回显 `request-id: <clientRequestId>` 头，SDK `.withResponse()` 读同名头得 request_id，
 * claude.ts 落到 message.requestId，与写入侧字节相同。非隧道路径 requestId 是真实 API 的
 * req_* 值，但非隧道永远没有 verdict 帧，take 恒 miss，语义不受影响。
 *
 * 重试语义：clientRequestId 跨重试稳定（claude.ts `??=` 一个逻辑请求只生成一次，spec §8
 * 归组契约）——attempt 1 流尾注册后失败重试时，attempt 2 与残留条目同键，故 tunnelFetch
 * 在每次进入时先 clearBlacklistVerdictsForRequest 清本请求残留，防 attempt 1 的裁决被
 * attempt 2 重新生成的同 id 不同命令误消费。
 */
function registryKey(requestId: string | undefined, toolCallId: string): string {
  return `${requestId === undefined ? '-' : encodeURIComponent(requestId)}::${toolCallId}`
}

/**
 * LRUCache 的 ttl 是**读时惰性过期**（get 对过期条目返回 undefined 并删除），这正是手写 Map
 * 版缺的那一半：那版的清扫只在下一个合法 verdict 帧到达时跑，verdict 本就稀少，abort 后
 * 滞留的条目实际可无限期存活并被后续同 id 调用误消费。max 同时兜住内存上界。
 */
const registry = new LRUCache<string, BlacklistVerdictEntry>({
  max: REGISTRY_CAP,
  ttl: REGISTRY_TTL_MS,
})

/**
 * 判别 + 校验 + 写入。返回 true 表示「这是 verdict 帧，调用方不得再送入 machine.push / acc.feed」。
 * object 命中但信封坏/版本不符也返回 true（帧的意图已明确是裁决，进重建只会被当垃圾跳过还丢观测），
 * 但不写 registry —— 效果 = 本轮无拦截（fail-open，兜底论证见 spec §7：发版错配靠观测日志暴露）。
 *
 * 逐条目校验：坏条目单独跳过并计入 rejectedEntries 观测，同帧其余合法拦截照常生效。
 * （服务端对缺 id 的 tool_call 兜底产空串 —— CR 文档 §3.2 的 `str(... or "")`、adeworker
 * shell_command_guard.py 同款 —— 整帧 all-or-nothing 会让那一个空串条目放行同帧真正的 rm -rf。）
 */
export function interceptBlacklistVerdict(
  chunk: unknown,
  opts?: { requestId?: string; sessionId?: string },
): boolean {
  if (typeof chunk !== 'object' || chunk === null) return false
  if ((chunk as { object?: unknown }).object !== BLACKLIST_VERDICT_OBJECT) return false
  // LOOM PATCH（2026-08-04 review）verdict 必须是独立控制帧（CR §2「顶层不得出现 choices」，
  // usage 随后续 final_chunk 下发）。整帧改道是有意的，但与真实 payload 合并的帧会被连同
  // usage / 内容 delta 一起吞掉，且永远到不了会报 dialect_drift 的状态机 —— 静默少报 token
  // （接 LBS 全 0 降级链）或丢尾部内容。只落 warn 不改流向：双路由会破坏控制/内容信道分离
  // （伪造帧可借此注入内容），信封也不能改 .strict()（合法的同 version 加字段会变 fail-open）。
  const withPayload = chunk as { choices?: unknown; usage?: unknown }
  if (withPayload.choices !== undefined || withPayload.usage !== undefined) {
    tunnelLog(
      'llm_tunnel_blacklist_verdict_payload_dropped',
      {
        hasChoices: withPayload.choices !== undefined,
        hasUsage: withPayload.usage !== undefined,
      },
      { level: 'warn', sessionId: opts?.sessionId },
    )
  }
  const parsed = VerdictChunkSchema.safeParse(chunk)
  if (!parsed.success || parsed.data.loom_blacklist.version !== SUPPORTED_VERSION) {
    tunnelLog(
      'llm_tunnel_blacklist_verdict_rejected',
      {
        reason: parsed.success ? 'unsupported_version' : 'schema_mismatch',
        version: parsed.success ? parsed.data.loom_blacklist.version : null,
      },
      { level: 'warn', sessionId: opts?.sessionId },
    )
    return true
  }
  let accepted = 0
  let rejectedEntries = 0
  let coercedEntries = 0
  for (const raw of parsed.data.loom_blacklist.blocked) {
    const entry = BlockedEntrySchema.safeParse(raw)
    if (!entry.success) {
      rejectedEntries++
      continue
    }
    // 展示字段被 .catch('') 兜住 = 服务端形状漂移：拦截照常生效（这正是分层严格度的目的），
    // 但漂移本身必须可 grep，否则「字段改名 → 全部规则显示为未知规则」会静默存活
    const rawEntry = raw as { tool_name?: unknown; matched_rule?: unknown }
    if (
      typeof rawEntry.tool_name !== 'string' ||
      typeof rawEntry.matched_rule !== 'string'
    ) {
      coercedEntries++
    }
    registry.set(registryKey(opts?.requestId, entry.data.tool_call_id), {
      matchedRule: entry.data.matched_rule.slice(0, MAX_RULE_LENGTH),
    })
    accepted++
  }
  tunnelLog(
    'llm_tunnel_blacklist_verdict_received',
    { blockedCount: accepted, rejectedEntries, coercedEntries },
    {
      level: rejectedEntries > 0 || coercedEntries > 0 ? 'warn' : 'info',
      sessionId: opts?.sessionId,
    },
  )
  return true
}

/** 读 + 删（消费即清；请求键空间内 id 由同一响应生成，重复 id 不可能合法出现，删是双保险） */
export function takeBlacklistVerdict(
  requestId: string | undefined,
  toolUseId: string,
): BlacklistVerdictEntry | undefined {
  const key = registryKey(requestId, toolUseId)
  const hit = registry.get(key)
  if (!hit) return undefined
  registry.delete(key)
  return hit
}

/**
 * 请求级残留清理：tunnelFetch 每次进入（含同一逻辑请求的重试 attempt）先调，清掉上一
 * attempt 注册未消费的条目。静默——常态下是 no-op，逐请求打日志只会刷屏。
 */
export function clearBlacklistVerdictsForRequest(requestId: string): void {
  if (registry.size === 0) return
  const prefix = `${encodeURIComponent(requestId)}::`
  const stale: string[] = []
  for (const key of registry.keys()) {
    if (key.startsWith(prefix)) stale.push(key)
  }
  for (const key of stale) registry.delete(key)
}

/**
 * verdict 能力是否启用 = 隧道已配置（能力声明随隧道请求发出）。
 * queryLoop 拿它做流式工具执行互斥（spec §5.4-6：verdict 流尾到达，边流边执行会击穿拦截）。
 *
 * ⚠️ 必须走 isLlmTunnelConfigured()（池单例的**缓存**判定）而非裸 readLlmTunnelEnv()：
 * 后者每次重解析 process.env，而请求实际走不走隧道由 getSharedLlmTunnelPool 的首读快照决定
 * ——两者是两个真相源。会话中途改 settings.env 会 Object.assign 覆写 process.env
 * （onChangeAppState → managedEnv），4 个隧道 env 变量均不在保护名单：裸读版会翻 false 而
 * 缓存池仍在发隧道请求、仍在注册 verdict，互斥于是失效——GrowthBook 那个 gate 一开，
 * 黑名单命令就边流边执行（拦截被击穿），partial 命中还会给同一 tool_use_id 同时产出
 * 真实结果与拦截结果，下一轮请求直接 400。同源之后两侧恒等，与 env 何时变无关。
 */
export function isBlacklistVerdictCapabilityEnabled(): boolean {
  return isLlmTunnelConfigured()
}

/**
 * queryLoop 分拣：一次遍历消费 registry。requestIdOf 返回承载该 tool_use 的 assistant
 * 消息的 requestId（调用方从消息上取，见 registryKey 注释的读取侧闭环）。
 *
 * 未匹配残留观测（spec §7 承诺「verdict 引用了不存在的 tool_call_id：该项忽略 + 日志」）：
 * 本轮涉及的请求分拣完后仍有该请求的残留条目，说明两侧 tool_call 集合认知不一致
 * （协议 bug 或 id 键空间断裂）—— 那正是黑名单静默 fail-open 的形态，必须留下可 grep 的信号。
 * 清扫只扫**本次分拣涉及的 requestId 前缀**：并发兄弟循环各有各的请求键空间，互不可见，
 * 不存在会话键时代「A 的清扫删 B 的在途裁决」的跨循环干扰。
 */
export function partitionBlockedToolUses<T extends { id: string }>(
  blocks: T[],
  requestIdOf: (block: T) => string | undefined,
): { blocked: Array<{ block: T; entry: BlacklistVerdictEntry }>; allowed: T[] } {
  // 空 registry 快路径：非隧道部署 / 无裁决轮次（>99% 场景）不付键构造与清扫成本
  if (registry.size === 0) return { blocked: [], allowed: blocks }
  const blocked: Array<{ block: T; entry: BlacklistVerdictEntry }> = []
  const allowed: T[] = []
  const requestIds = new Set<string>()
  for (const block of blocks) {
    const requestId = requestIdOf(block)
    if (requestId !== undefined) requestIds.add(requestId)
    const entry = takeBlacklistVerdict(requestId, block.id)
    if (entry) blocked.push({ block, entry })
    else allowed.push(block)
  }
  reportUnconsumedVerdicts(requestIds)
  return { blocked, allowed }
}

/** 本轮涉及请求的残留（未被任一 tool_use 认领）裁决条目落 warn 并清掉，避免跨轮累积后重复告警 */
function reportUnconsumedVerdicts(requestIds: ReadonlySet<string>): void {
  if (requestIds.size === 0 || registry.size === 0) return
  const prefixes = [...requestIds].map(id => `${encodeURIComponent(id)}::`)
  const stale: string[] = []
  for (const key of registry.keys()) {
    if (prefixes.some(prefix => key.startsWith(prefix))) stale.push(key)
  }
  if (stale.length === 0) return
  for (const key of stale) registry.delete(key)
  tunnelLog(
    'llm_tunnel_blacklist_verdict_unconsumed',
    { count: stale.length },
    { level: 'warn', sessionId: resolveHostSessionId() },
  )
}

export function clearBlacklistVerdictRegistryForTest(): void {
  registry.clear()
}
