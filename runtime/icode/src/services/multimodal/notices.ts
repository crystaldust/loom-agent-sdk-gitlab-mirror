import { currentThreadId } from '../../bootstrap/threadContext.js'
import type { ErrorNoticeFrame } from '../api/errorNotice.js'
import { emitUserNotice } from '../../utils/userNotice.js'

/**
 * 多模态通知的去重。
 *
 * ⚠️ 键必须带 threadId 而不是进程级 boolean：一个 daemon 进程服务多个 tab，而
 * `enqueueSdkEvent` 是按当前 thread 投递的 —— 进程级去重会让除首个 tab 外的所有用户
 * 图被静默剥掉却收不到任何解释，正是本次改造要消灭的「静默降级不可感知」。
 * 同款范式见 tunnelFetch.ts 的 tunnelUnavailableNotified（Set + LRU 上限），
 * 其注释里写明了同一条理由。
 *
 * **去重窗口是一个 turn，不是一个 thread**（review 修复）。此前是 per-thread 一次：
 * 而 error_notice 的 severity=warning 在 webview 里映射成 transient，App.tsx 挂 10s 定时器
 * 自动清掉横幅；ChatInput 的常驻提示条又只在 composer 里还挂着图时显示、发送后即消失。
 * 三者叠加的结果是：用户在那 10s 里正好切去看别的文件，就永远错过了唯一一次信号，
 * 此后本 thread 里所有历史图继续被静默剥成占位 —— 恰好是本次改造要消灭的形态。
 * 窗口改成 turn 后，「这一轮真的剥了图」每次都会说一遍，且仍不会在同一轮里刷屏
 * （出站门控与 -32052 兜底共用同一个 error_code）。
 * 窗口由 `resetMultimodalNoticesForTurn()` 在 turn 起点推进；legacy（无 turn 边界）路径
 * 退化为会话一次，与那条链路的能力快照投递能力一致。
 */
const notified = new Set<string>()
/** 长驻进程防无界增长；与 tunnelFetch 的 NOTIFIED_MAX 同量级。 */
const NOTIFIED_MAX = 256

/**
 * 无 thread 上下文时的桶，键值只为不污染真实 thread 的去重记录。
 *
 * ⚠️ 注意投递语义随 emitUserNotice 改过（2026-08-05）：daemon 下无 thread 仍会被队列丢弃
 * （按 thread 路由），但 TUI 下没有 thread 概念、通知会照常送达——那正是期望行为，
 * loom-cli 是单会话，本桶在那里就是唯一的桶。
 */
const ORPHAN_KEY = '__orphan__'

export function notifyMultimodalOnce(frame: ErrorNoticeFrame): void {
  // 采集绝不上控制流：整段 fail-safe
  try {
    const key = `${currentThreadId() ?? ORPHAN_KEY}:${frame.error_code}`
    if (notified.has(key)) return
    notified.add(key)
    if (notified.size > NOTIFIED_MAX) {
      const oldest = notified.values().next().value
      if (oldest !== undefined && oldest !== key) notified.delete(oldest)
    }
    // LOOM PATCH（2026-08-05）走 emitUserNotice 而非 enqueueSdkEvent：后者在交互式会话
    // 直接 no-op，本通知（「当前 ADE 未配置多模态，图已被剥掉」）在 loom-cli TUI 下会完全
    // 消失 —— 与模块注释开头列的那条理由是同一个：静默降级必须可感知
    // （spec 2026-08-05-tui-error-notice-visibility-design）
    emitUserNotice(frame)
  } catch {
    /* ignore */
  }
}

/** thread 拆除时清掉它的去重记录（daemon 侧的会话边界）。 */
export function clearMultimodalNoticesForThread(threadId: string): void {
  for (const key of [...notified]) if (key.startsWith(`${threadId}:`)) notified.delete(key)
}

/**
 * turn 起点推进去重窗口：本 thread（无 thread 上下文时是 orphan 桶）的记录清零，
 * 于是「这一轮真的剥了图」会重新提示一次。见模块注释里对窗口选型的说明。
 */
export function resetMultimodalNoticesForTurn(): void {
  const prefix = `${currentThreadId() ?? ORPHAN_KEY}:`
  for (const key of [...notified]) if (key.startsWith(prefix)) notified.delete(key)
}

/** legacy（无 thread 上下文）路径的会话边界：内核 `/clear` 调用。 */
export function clearThreadlessMultimodalNotices(): void {
  for (const key of [...notified]) if (key.startsWith(`${ORPHAN_KEY}:`)) notified.delete(key)
}

/** 仅测试。 */
export function resetMultimodalNoticesForTest(): void {
  notified.clear()
}
