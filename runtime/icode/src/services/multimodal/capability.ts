import { getMainLoopModelOverride } from '../../bootstrap/state.js'
import { currentThreadId } from '../../bootstrap/threadContext.js'
import { parseUserSpecifiedModel } from '../../utils/model/model.js'
import { enqueueSdkEvent } from '../../utils/sdkEventQueue.js'
import { getSettings_DEPRECATED } from '../../utils/settings/settings.js'
import { multimodalNotConfiguredNotice } from '../api/errorNotice.js'
import { getSharedLlmTunnelPool } from '../llmTunnel/tunnelPool.js'
import type { MultimodalSupport } from '../llmTunnel/tunnelClient.js'
import { notifyMultimodalOnce } from './notices.js'

/**
 * 多模态能力的有效读数（spec 2026-08-04-multimodal-client-orchestration §5，2026-08-05 修订，
 * 2026-11-09 扩展基座多模态优先与两阶段降级）。
 *
 * 判定 = env 退路 ∧ 会话内降级 ∧ 基座优先策略态 ∧ 隧道 initialize 广告的 `promptCapabilities.image`。
 */

/** 降级记录：键 = threadId。not_configured 是配置缺失，本会话内不再试。 */
const demotedThreads = new Set<string>()
const DEMOTED_MAX = 256
/**
 * 按会话与模型路由记录已回退到两阶段解析（fallback_two_phase）的路由键集合（spec 2026-11-09 §4.1）。
 * 外层键 = threadKey()，内层元素 = modelRouteKey(model)。
 * 切换模型、切换 ADE 或 modelRoutingRevision 变更后生成新路由键，自动恢复 direct_base 首次尝试。
 */
const fallbackRoutesByThread = new Map<string, Set<string>>()
/**
 * 记录每个 thread 最近一次显式传入的生效模型名及当时的 env/override 快照，
 * 供无参调用点（如 outboundGuard / emitAdeCapabilitiesIfChanged）对齐同一路由键。
 */
const lastModelByThread = new Map<string, { model: string; envSnapshot: string }>()
/**
 * 无 thread 上下文（legacy `--print` / TUI / 脚本入口）时的归组键。
 *
 * ⚠️ 它的解除路径**必须**显式存在：disposeThread 只按真实 threadId 删，ORPHAN_KEY 永远删不掉，
 * 于是一次 -32052 就会把整个进程后续所有无 thread 上下文的出站永久剥图，只能重启恢复。
 * 故 `clearThreadlessMultimodalState()` 挂在内核 `/clear`（clearConversation）上 ——
 * 那正是 legacy 路径的会话边界，语义与 daemon 侧「thread 拆除即解除」对位。
 */
const ORPHAN_KEY = '__orphan__'
/** 仅测试注入：非 null 时短路池读取（不走 bun spyOn —— 它会拦模块内部调用造成假绿）。 */
let forcedForTest: MultimodalSupport | null = null
/**
 * 仅测试注入：替掉 `getSharedLlmTunnelPool()`。
 *
 * 没有它，`prewarmMultimodalCapability` 在测试里恒走 `provider == null` 早退分支 ——
 * 针对 prewarm 内部行为的用例会**全部假绿**（实测：把已修的 bug 加回去，用例照样通过）。
 */
type MultimodalProbe = Pick<
  NonNullable<ReturnType<typeof getSharedLlmTunnelPool>>,
  'available' | 'multimodalSupported'
>
let forcedProviderForTest: MultimodalProbe | null = null

function currentProbe(): MultimodalProbe | null {
  return forcedProviderForTest ?? getSharedLlmTunnelPool() ?? null
}

function threadKey(): string {
  return currentThreadId() ?? ORPHAN_KEY
}

function normalizeRouteModelName(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  try {
    return parseUserSpecifiedModel(trimmed)
  } catch {
    return trimmed
  }
}

function envModelSnapshot(): string {
  const override = getMainLoopModelOverride()
  if (override !== undefined && override !== null && String(override).trim() !== '') {
    return normalizeRouteModelName(String(override))
  }
  const envModel = process.env.LOOM_API_MODEL?.trim() ?? ''
  if (envModel !== '') return normalizeRouteModelName(envModel)
  try {
    const settingsModel = getSettings_DEPRECATED()?.model
    if (typeof settingsModel === 'string' && settingsModel.trim() !== '') {
      return normalizeRouteModelName(settingsModel)
    }
  } catch {
    /* ignore */
  }
  return ''
}

function resolveRouteModel(
  tKey: string,
  explicitModel?: string,
  recordExplicit = false,
): string {
  const snap = envModelSnapshot()
  if (explicitModel !== undefined && explicitModel.trim() !== '') {
    const normalized = normalizeRouteModelName(explicitModel)
    const existing = lastModelByThread.get(tKey)
    if (recordExplicit || existing === undefined || existing.envSnapshot !== snap) {
      lastModelByThread.set(tKey, { model: normalized, envSnapshot: snap })
      if (lastModelByThread.size > DEMOTED_MAX) {
        const oldest = lastModelByThread.keys().next().value
        if (oldest !== undefined && oldest !== tKey) lastModelByThread.delete(oldest)
      }
    }
    return normalized
  }
  const remembered = lastModelByThread.get(tKey)
  if (remembered !== undefined && remembered.envSnapshot === snap) {
    return remembered.model
  }
  return snap || 'default'
}

function modelRouteKey(
  tKey: string,
  explicitModel?: string,
  recordExplicit = false,
): string {
  const adeId = process.env.LOOM_ADE_RESOURCE_ID?.trim() ?? ''
  const rev = process.env.LOOM_MODEL_ROUTING_REVISION?.trim() ?? ''
  const model = resolveRouteModel(tKey, explicitModel, recordExplicit)
  return `${adeId}|${rev}|${model}`
}

function rawAuxiliarySupport(): MultimodalSupport {
  if (forcedForTest !== null) return forcedForTest
  return currentProbe()?.multimodalSupported() ?? 'unknown'
}

/**
 * 辅助多模态模型（阶段一解析链路）的有效读数（不含 direct_base 基座首试豁免）。
 * 供非图片媒体（如 document/PDF）或回退后的阶段一能力判断使用。
 */
export function auxiliaryMultimodalSupport(): MultimodalSupport {
  if (isMultimodalGateDisabledByEnv()) return 'unknown'
  if (demotedThreads.has(threadKey())) return 'unsupported'
  return rawAuxiliarySupport()
}

/**
 * 已配置 LLM 隧道时，当前会话与模型路由默认先将图片交给主模型。
 * 不读取服务端首试能力广告；收到明确拒图后，同一路由切入两阶段解析。
 */
export function shouldAttemptDirectBaseModel(model?: string): boolean {
  if (isMultimodalGateDisabledByEnv()) return false
  const tKey = threadKey()
  if (demotedThreads.has(tKey)) return false
  if (currentProbe() === null) return false
  const rKey = modelRouteKey(tKey, model, false)
  return !fallbackRoutesByThread.get(tKey)?.has(rKey)
}

/**
 * 收到 `-32052` (`reason="base_model_unsupported"`) 时，将当前会话与模型路由标记为 `fallback_two_phase`。
 * 若此时辅助多模态模型未配置（`promptCapabilities.image=false`），同步触发 `emitAdeCapabilitiesIfChanged()`
 * 让宿主 UI 更新为 `unsupported`。
 */
export function markBaseModelImageUnsupported(model?: string): void {
  const tKey = threadKey()
  const rKey = modelRouteKey(tKey, model, true)
  let set = fallbackRoutesByThread.get(tKey)
  if (!set) {
    set = new Set<string>()
    fallbackRoutesByThread.set(tKey, set)
    if (fallbackRoutesByThread.size > DEMOTED_MAX) {
      const oldest = fallbackRoutesByThread.keys().next().value
      if (oldest !== undefined && oldest !== tKey) fallbackRoutesByThread.delete(oldest)
    }
  }
  if (set.has(rKey)) return
  set.add(rKey)
  emitAdeCapabilitiesIfChanged(false, model)
}

/**
 * 内核私有退路：置 0 全链路回 legacy。刻意不进 settings registry / 不做用户开关。
 *
 * 名字是 `LOOM_MULTIMODAL_GATE` 而不是早先的 `LOOM_MULTIMODAL_TWO_PHASE`：这个 env 管的是整条
 * 多模态门控（含 unsupported 剥图），比"两阶段"这个名字覆盖面大。
 *
 * 置 0 的实际效果：`effectiveMultimodalSupport()` 恒回 `unknown` → 编排器的 unknown 分支不发
 * 解析请求、图原样随主请求出站（= 服务端单阶段透传的行为）。这是两阶段的**退路**，别把 unknown
 * 分支也改成走两阶段，那会把退路堵死（spec 2026-08-05 §4.3）。
 */
export function isMultimodalGateDisabledByEnv(): boolean {
  return process.env.LOOM_MULTIMODAL_GATE === '0'
}

export function effectiveMultimodalSupport(model?: string): MultimodalSupport {
  if (isMultimodalGateDisabledByEnv()) return 'unknown'
  const tKey = threadKey()
  // 降级先于测试注入之外的一切读数，但仍是会话级：另一个 tab 的 ADE 漂移不该锁死本 tab
  if (demotedThreads.has(tKey)) return 'unsupported'
  // spec 2026-11-09 §4.2：当前模型路由处于 direct_base 时，即便 promptCapabilities.image=false
  // 也不把输入侧能力锁死为 unsupported，允许用户附图并发起基座首次尝试；切入 fallback_two_phase 后
  // 再按辅助多模态模型能力（promptCapabilities.image）决定走两阶段解析还是降级为 unsupported。
  if (shouldAttemptDirectBaseModel(model)) return 'supported'
  return rawAuxiliarySupport()
}

/**
 * 收到 -32052 not_configured 时降级本会话（spec §7）。
 *
 * 恢复路径：`prewarmMultimodalCapability` 在每个 turn 起点重新握手，新广告为 supported
 * 时就地清除本 thread 的降级 —— 运维补好 ADE 配置后不必重启 daemon。
 */
export function demoteMultimodalUnsupported(): void {
  const key = threadKey()
  if (demotedThreads.has(key)) return
  demotedThreads.add(key)
  if (demotedThreads.size > DEMOTED_MAX) {
    const oldest = demotedThreads.values().next().value
    if (oldest !== undefined) demotedThreads.delete(oldest)
  }
  emitAdeCapabilitiesIfChanged() // 让 UI 立刻开始拦截附图，不用等下个 turn
}

/** 上次已 emit 的值，按 thread 记 —— 投递是 per-thread drain，进程级键会吞掉别的 thread 的帧。 */
const lastEmitted = new Map<string, MultimodalSupport>()
/**
 * 与 demotedThreads 的 DEMOTED_MAX、notices.ts 的 NOTIFIED_MAX 同款上限。
 *
 * 只靠 clearMultimodalStateForThread 清理不够：长驻 daemon 里任何没走到 thread/stop 的拆除
 * 路径（dispatch 异常退出、宿主进程被杀后的残留、今后新增的生命周期分支）都会留下永不回收的
 * 条目。同一簇的另外两张表都做了「清理 + 上限」双保险，这张不能只做一半。
 * 超限按 FIFO 淘汰（JS Map 迭代严格按插入序）——最坏情况是某个极老 thread 多发一帧同值快照，无害。
 */
const LAST_EMITTED_MAX = 256

/**
 * 向宿主推送能力快照（spec §5 投递机制）。
 *
 * ⚠️ 只能在 turn 上下文里调：SDK 事件队列按 thread 维度 drain，daemon 只在 turn 事件流内 flush
 * （appServerDaemon flushThreadSdkEvents），thread 上下文之外入队的条目会被直接丢弃。
 * 所以「探测一完成就带外推送」不可达 —— force 快照挂在每个 turn 起点，降级时补发。
 */
export function emitAdeCapabilitiesIfChanged(force = false, model?: string): void {
  const key = threadKey()
  const cur = effectiveMultimodalSupport(model)
  if (!force && lastEmitted.get(key) === cur) return
  try {
    // 只在**真入队**时记账：enqueueSdkEvent 的两条丢弃路径（非交互门 / 队列满且无 thread 归属）
    // 都是 return 而不是 throw，光把 set 放在调用之后并不能防住「已记为发过、实际没发」——
    // 那会让后续同值的变化帧被永久抑制，运行中降级的那帧发不出去、UI 不会开始拦附图。
    // 故改用它的布尔返回值做判据（该返回值正是为此新增）。
    if (!enqueueSdkEvent({ type: 'system', subtype: 'ade_capabilities', multimodal: cur })) return
    lastEmitted.set(key, cur)
    if (lastEmitted.size > LAST_EMITTED_MAX) {
      const oldest = lastEmitted.keys().next().value
      if (oldest !== undefined && oldest !== key) lastEmitted.delete(oldest)
    }
  } catch {
    /* 事件采集绝不上控制流 */
  }
}

/** thread 拆除时清掉它的记录，防长驻 daemon 无界增长。 */
export function clearMultimodalStateForThread(threadId: string): void {
  lastEmitted.delete(threadId)
  demotedThreads.delete(threadId)
  fallbackRoutesByThread.delete(threadId)
  lastModelByThread.delete(threadId)
}

/**
 * legacy（无 thread 上下文）路径的会话边界清理：内核 `/clear` 调用。
 *
 * daemon 侧靠 disposeThread → clearMultimodalStateForThread 解除降级，而 `--print` / TUI /
 * 脚本入口根本没有 threadId，降级全落在 ORPHAN_KEY 上、被那个函数永远删不到。缺了本函数，
 * 一次 -32052 就把整个进程后续所有无 thread 出站永久剥成占位，只能重启恢复。
 */
export function clearThreadlessMultimodalState(): void {
  lastEmitted.delete(ORPHAN_KEY)
  demotedThreads.delete(ORPHAN_KEY)
  fallbackRoutesByThread.delete(ORPHAN_KEY)
  lastModelByThread.delete(ORPHAN_KEY)
}

/**
 * 后台预热隧道握手（spec §5 探测时机）：thread 就绪即拨号，把握手延迟从首个含图 turn 里挪走。
 * fire-and-forget，失败静默（读数留在 unknown = legacy）。
 *
 * ⚠️ 这里**不**因为"读到 supported"就解除本会话降级（codex R1 P2）。`available()` 在已连上的
 * socket 上直接返回，不会重新 initialize，`multimodalAdvertised` 是握手那一刻冻结的值 ——
 * 服务端刚用 -32052 否掉了这份广告（能力漂移），读回来的还是那个陈旧的 supported。据它清降级
 * 会得到一个每轮复现的循环：清降级 → 放行图 → 再收 -32052 → 再降级，sticky 名存实亡。
 *
 * 降级的解除路径是「本 thread 结束」（clearMultimodalStateForThread，即新建会话 / 切 ADE /
 * daemon 重建）。运维补好 ADE 配置后用户开新会话即恢复，不必重启 daemon —— 与原意图等价，
 * 且不依赖一个拿不到新鲜读数的判据。
 */
export function prewarmMultimodalCapability(): void {
  if (isMultimodalGateDisabledByEnv()) return
  const provider = currentProbe()
  if (!provider) return
  void provider
    .available()
    .then(() => {
      emitAdeCapabilitiesIfChanged()
    })
    .catch(() => {
      /* 探测失败 = unknown = legacy */
    })
}

/**
 * 含媒体 turn 起点：辅助能力仍 unknown 时等一次握手。
 *
 * 辅助能力在 initialize 后才确定，决定拒图后的解析及 PDF 等非图片媒体的处置。
 * 出站规整早于 tunnelFetch 的 available()，因此先等一次握手，避免将辅助能力未知
 * 当成允许原样发送非图片媒体；辅助未配置仍不限制主模型图片首试。
 *
 * 代价可控：只在真带图且能力未知时付；`seedInitialMessages` 已在 thread 起点预热过一次，
 * 常见路径这里是已连上的 socket、立即返回。
 *
 * ⚠️ 必须传本轮的 `signal`：握手上限是 tunnelClient 的 CONNECT_TIMEOUT_MS(15s)，而 endpoint
 * 不可达（网络分区 / wss 被拦）时它会走满，且**只有** -32601 / initialize 被拒才 sticky ——
 * 网络类失败每个含图 turn 都重复。这 15s 里 turn 还没 yield 任何事件，宿主只看到一个不动的
 * "生成中"；不接 signal 的话用户按 Stop 也拿不回控制权（abort 对这个 await 完全无效），
 * 之后 tunnelFetch 里那次 available() 还要再付一遍。接上之后：abort 即刻返回，能力留在
 * unknown = legacy 放行，与「探测失败」同一条兜底路径，不改变任何非中断路径的语义。
 */
export async function ensureMultimodalCapabilityProbed(signal?: AbortSignal): Promise<void> {
  if (isMultimodalGateDisabledByEnv()) return
  if (signal?.aborted) return
  if (auxiliaryMultimodalSupport() !== 'unknown') return
  const provider = currentProbe()
  if (!provider) return
  try {
    const probe = provider.available()
    if (!signal) {
      await probe
      return
    }
    // 竞速而非取消：available() 内部的拨号无法中断（socket 由池持有、后续请求还要复用），
    // 但**等待**必须可中断——turn 拿回控制权即可，在飞的握手继续跑完并正常更新广告值。
    await new Promise<void>(resolve => {
      const done = (): void => {
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done, { once: true })
      probe.then(done, done)
    })
  } catch {
    /* 探测失败 = 留在 unknown = legacy */
  }
}

/** 仅测试。 */
export function __setMultimodalSupportForTest(v: MultimodalSupport | null): void {
  forcedForTest = v
}

/** 仅测试：注入探针替身，让 prewarm 的内部分支真的跑得到。 */
export function __setMultimodalProbeForTest(p: MultimodalProbe | null): void {
  forcedProviderForTest = p
}

/** 仅测试：清空降级、注入值与 emit 记录。 */
export function resetMultimodalCapabilityForTest(): void {
  demotedThreads.clear()
  lastEmitted.clear()
  fallbackRoutesByThread.clear()
  lastModelByThread.clear()
  forcedForTest = null
  forcedProviderForTest = null
}

/**
 * 服务端 -32052 的事中兜底（能力广告与 ADE 实际配置漂移时才会走到）：降级本会话 + 告知用户。
 *
 * 由 tunnelFetch 在拿到结构化 rpcData 时调用。不做这一步的话，用户看到的是被包在
 * `API Error: 422 {...}` 里的裸 JSON —— yieldErrorNotice 只认 401，422 不产任何提示，
 * 服务端写的那句中文引导就埋在 JSON 里了。纯副作用，绝不上控制流。
 */
export function handleMultimodalNotConfigured(serverDetail?: string): void {
  demoteMultimodalUnsupported()
  notifyMultimodalOnce(multimodalNotConfiguredNotice(serverDetail))
}
