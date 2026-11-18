import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Phase 2a：app-server daemon 的 per-thread 执行上下文基础设施（北极星 Phase 6）。
 *
 * 设计：docs/specs/2026-06-19-phase6-appserver-collapse-design.md §6 +
 * docs/specs/2026-06-19-phase6-phase2-kernel-daemon-spec.md §2-§3。
 *
 * 机制（Phase 0 spike `alsMultiSession.spike.test.ts` 已验证可行）：AsyncLocalStorage + 全局 fallback。
 * - daemon 模式：把每个 turn 的执行整体包进 `runInThread(ctx, fn)`，于是 state.ts 的 per-thread accessor
 *   能经 `currentThreadId()` 找到本 thread 的状态槽（2b 接线）。
 * - legacy `--print` 单会话路径：不经 runInThread → `currentThreadContext()` 返回 undefined →
 *   accessor 回落模块级全局态，字节与今天一致（向后兼容不变式，design §5/§8.3）。
 *
 * Phase 2 不变式（spike 钉死）：① turn 执行整体包 als.run；② 跨 turn 共享的 EventEmitter / 全局 timer /
 * stdout writer 必须显式携带 threadId——它们的 async context 在注册时固定，不随 emit 隐式传播。
 *
 * 本模块是 additive 基础设施：2a 落地时尚无消费者（2b 接 state accessor、2c daemon 包裹 turn 后才激活）。
 */

/** 一个 app-server thread（= 一个会话）的执行上下文。2b 会按需扩展 per-thread 状态承载。 */
export interface ThreadContext {
  /** thread/start 分配的会话标识。legacy 单会话路径无此上下文。 */
  readonly threadId: string
  /** daemon 内同一 thread 的 turn 代数；用于丢弃跨 turn 延迟抵达的 side-channel 事件。 */
  readonly turnGeneration?: number
}

const threadStore = new AsyncLocalStorage<ThreadContext>()

/**
 * 在指定 thread context 内执行（同步或异步均可）。daemon 的每个 turn 执行须包这一层，
 * 之后该执行栈内所有 `currentThread*()` 调用都看到本 thread 的上下文（跨 await/setImmediate/setTimeout
 * /Promise.all 边界保持隔离，spike 已验证）。
 */
export function runInThread<T>(ctx: ThreadContext, fn: () => T): T {
  return threadStore.run(ctx, fn)
}

/** 当前 thread 上下文；legacy（未包裹）路径返回 undefined → 调用方回落全局态。 */
export function currentThreadContext(): ThreadContext | undefined {
  return threadStore.getStore()
}

/** 当前 threadId；legacy 路径返回 undefined。 */
export function currentThreadId(): string | undefined {
  return threadStore.getStore()?.threadId
}

/** 当前 turn 代数；legacy 或非 turn 上下文返回 undefined。 */
export function currentTurnGeneration(): number | undefined {
  return threadStore.getStore()?.turnGeneration
}

/**
 * Per-thread 宿主会话 id（M1）。host 的 tab/session id，经 thread.start.sessionId 注入；用于：
 * - sessionLogger 把内核诊断 jsonl 落到与宿主侧 SessionLogger 同一 <sessionId>.jsonl；
 * - LBS /v1/messages extra body 的 session_id 请求级归因。
 *
 * 它与 State.sessionId（内核 transcript/plan-slug 用，按 thread 随机）解耦，不改内核 transcript 语义。
 * daemon 在 thread.start 设、thread.stop/EOF 清。
 */
const threadSessionIds = new Map<string, string>()

export function setThreadSessionId(threadId: string, sessionId: string): void {
  threadSessionIds.set(threadId, sessionId)
}

/** @returns 被清除的宿主 sessionId（未设过则 undefined）——供拆除序列联动清理按 sessionId 键的缓存。 */
export function clearThreadSessionId(threadId: string): string | undefined {
  const sessionId = threadSessionIds.get(threadId)
  threadSessionIds.delete(threadId)
  return sessionId
}

/** 当前 thread 的宿主会话 id；无 thread 上下文或未设时 undefined（调用方回落 env）。 */
export function currentThreadSessionId(): string | undefined {
  const tid = threadStore.getStore()?.threadId
  return tid !== undefined ? threadSessionIds.get(tid) : undefined
}

/**
 * 宿主会话 id 解析（host-id 链，SSOT）：thread 上下文 > LOOM_SESSION_ID env > ICODE_SESSION_ID env。
 * 全部缺省 / 空串时返回 undefined —— 调用方决定是否再兜底（kernel_trace 回落内核 getSessionId()，
 * LBS extra body 直接跳过注入）。LBS /v1/messages 请求级归因与 kernel_trace network_detail 共用此链，
 * 避免 fallback 漂移（曾散成多份内联变体：emitKernelTrace / claude.getExtraBodyParams）。
 * 用 `||`（truthy）而非 `??`：空串视同未设，落到下一段兜底。
 * 注：sessionLogger 的 jsonl 文件名 resolver（_orphan-date 兜底）与噪声门控（故意不含 ICODE_SESSION_ID）
 * 契约不同，不并入本链——它们是文件路由/降噪，非请求级归因。
 */
export function resolveHostSessionId(): string | undefined {
  return (
    currentThreadSessionId() ||
    process.env.LOOM_SESSION_ID ||
    process.env.ICODE_SESSION_ID ||
    undefined
  )
}
