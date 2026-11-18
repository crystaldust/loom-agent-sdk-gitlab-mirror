import { getIsNonInteractiveSession } from '../bootstrap/state.js'
import type { ErrorNoticeFrame } from '../services/api/errorNotice.js'
import { enqueueSdkEvent } from './sdkEventQueue.js'

/**
 * LOOM PATCH（2026-08-05）用户可见通知的**唯一**出口
 * （spec docs/specs/2026-08-05-tui-error-notice-visibility-design.md）。
 *
 * 存在理由：error_notice 是「把静默降级变成用户可见事实」的机制，但它的原发射口
 * enqueueSdkEvent 在交互式会话第一行就 return false —— 队列只有 daemon 与 --print 两个
 * 消费者，TUI 下入队等于永不被读。于是隧道回落、黑名单停止这类通知在 loom-cli 交互模式下
 * 静默消失，只剩 jsonl 里一条日志 —— 正是 spec 2026-07-31 §4.3 明写要消灭的那个形态。
 *
 * 分派在此一处完成，发射方不感知宿主类别：新增任何 error_notice 自动三类宿主可见。
 * ❌ 别在调用点写 `getIsNonInteractiveSession() ? enqueue : yield 文本` 的分流——
 * 那正是本模块要收口掉的东西（MR 502 为黑名单单点做过一次，已塌缩到这里）。
 */

/**
 * REPL mount 前的通知缓冲上限。启动期的隧道回落必须留住，但通知是低频事件（每类每 thread
 * 去重一次），32 足够覆盖积压；远小于 SDK 队列的 1000，超限丢最旧——通知是观测投资，
 * 丢最旧优于无界占内存。
 */
const MAX_BUFFERED = 32

type NoticeListener = (frame: ErrorNoticeFrame) => void

let listener: NoticeListener | null = null
const buffered: ErrorNoticeFrame[] = []

/**
 * TUI 侧注册渲染回调（REPL mount 时调，unmount 传 null）。注册当下把缓冲一次性冲出：
 * 进程启动到 REPL 挂载之间产生的通知不能丢。
 *
 * 单槽语义：后注册覆盖先注册（REPL 单实例；重挂时旧回调已随组件失效，覆盖即正确）。
 */
export function setTuiNoticeListener(fn: NoticeListener | null): void {
  listener = fn
  if (!fn || buffered.length === 0) return
  const pending = buffered.splice(0)
  for (const frame of pending) {
    try {
      fn(frame)
    } catch {
      // 通知失败不上控制流（与 notifyTunnelUnavailableOnce 同口径）：
      // 渲染一条提示的失败，不该把调用方的主链路带崩
    }
  }
}

/**
 * 发出一条用户可见通知。非交互（daemon / --print）走 SDK 事件队列，形态与下游三宿主链路
 * 逐字节不变；交互（TUI）投给 REPL 监听器，由它转成 system 消息进消息流。
 */
export function emitUserNotice(frame: ErrorNoticeFrame): void {
  try {
    if (getIsNonInteractiveSession()) {
      enqueueSdkEvent(frame)
      return
    }
    if (listener) {
      listener(frame)
      return
    }
    // REPL 尚未挂载：缓冲等注册时冲出
    if (buffered.length >= MAX_BUFFERED) buffered.shift()
    buffered.push(frame)
  } catch {
    // 同上：fail-safe
  }
}

/** 测试用：清空监听器与缓冲 */
export function resetUserNoticeForTest(): void {
  listener = null
  buffered.length = 0
}
