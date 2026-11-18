/**
 * LOOM PATCH（spec docs/specs/2026-08-14-background-task-intent-and-stop-entry-design.md）：
 * abort reason 的取值与归属判据。
 *
 * ⚠️ `AbortSignal.reason` 这一个字段承载两个**正交**的比特，别混用、别合并成一个函数：
 *
 * - **比特 A「这是不是一次干净的用户终止」** → 用本文件的 [isCleanUserAbort]。
 *   干净 ⇒ 两个 shell 工具不抛 `ShellError`（用户主动停止不是工具执行错误）。
 *   消费点两处：BashTool / PowerShellTool 各自的 `isInterrupt`。
 *   ⚠️ 它**不再**管「要不要注入打断标记」—— 那是下面的比特 C，2026-08-14 §5.5 拆开的。
 *
 * - **比特 B「正在跑的 bash 子进程是杀还是留给后台化」** → 只认 `=== 'interrupt'`，
 *   判据就地留在 `ShellCommand.#abortHandler` 与 `PowerShellTool` 的 interrupt 分支。
 *   只有「转向」（用户没喊停，只是想换个方向）才该后台化；`'stop'` 必须杀。
 *
 * 历史（别再走一遍）：2026-08-14 当天这两个比特是纠缠的 —— 两个 daemon 入口传 `'interrupt'`
 * 为的是拿比特 A，却被迫吞下比特 B（不杀 bash），于是又加了一个 env
 * `LOOM_NO_BACKGROUND_TASK_SURFACE` 把比特 B 从旁路翻回来。那个 env 的论据是
 * 「四个 GUI 宿主都没有后台任务面」，已被实测推翻（四个宿主都消费 `task_notification`），
 * 整条链路随本次改动删除。真正的解法就是这里：给两个比特各自一个判据。
 */

/** 转向：用户提交了新消息 / 队列里来了 priority:'now'。turn 要停，但 bash 子进程留给调用方后台化。 */
export const ABORT_REASON_INTERRUPT = 'interrupt'

/**
 * 用户主动停止（停止按钮）或宿主拆除 thread（关 tab / 切配置）。
 *
 * 与 [ABORT_REASON_INTERRUPT] 的差别只在比特 B：这一档要把 bash 子进程杀掉 —— 用户明确
 * 要它停，或者承载它的 thread 都要没了，留一个没人管的进程在那儿跑没有意义。
 */
export const ABORT_REASON_STOP = 'stop'

/**
 * 比特 A 的单点判据：是不是一次干净的用户终止。
 *
 * 收 `unknown` 而不是 `string`：`AbortSignal.reason` 在无参 `abort()` 时是 DOMException，
 * 收窄成 string 会在那一支编译不过。严格相等、不做大小写 / 空白归一化 —— 这是内核进程内的
 * 字面约定，不是用户输入，宽度放开只会让别的 reason 误判成干净终止、把真错误吞掉。
 */
export function isCleanUserAbort(reason: unknown): boolean {
  return reason === ABORT_REASON_INTERRUPT || reason === ABORT_REASON_STOP
}

/**
 * 比特 B 的单点判据：正在跑的 shell 子进程该留给调用方后台化，还是直接杀。
 *
 * 只有「转向」才后台化 —— 用户没喊停，只是想换个方向，留着命令跑完、完成时通知是对的。
 * `'stop'`（主动停止 / 宿主拆除）与其余一切 reason 都落到杀。
 *
 * ⚠️ 与 [isCleanUserAbort] 是**两个正交比特**，别合并成一个函数：一次 `'stop'` 既是干净的
 * 用户终止（比特 A 为真，不该报成执行错误），又必须杀掉子进程（比特 B 为假）。
 *
 * 存在的理由是让两个比特形状对称、各自可被 grep 枚举全部消费者：
 * `grep 'isCleanUserAbort\|shouldBackgroundShellChild'` 一次列全。此前比特 B 是三处裸字面量
 * `'interrupt'`，只能靠散文注释「同构面，改一处必须改另一处」协调 —— 而 BashTool 缺了
 * interrupt 后台化分支这件事，正是那三处失同步的既遂案例。
 * ⚠️ 别改成 grep 字面量 `'interrupt'` 找消费者：那个字面量在
 * `services/tools/StreamingToolExecutor.ts` 还表示第三种语义（温和取消 vs 全量取消），
 * 混在结果里的不该跟着改。
 */
export function shouldBackgroundShellChild(reason: unknown): boolean {
  return reason === ABORT_REASON_INTERRUPT
}

/**
 * 比特 C 的单点判据：要不要往会话历史里插一条打断标记
 * （`createUserInterruptionMessage`）。
 *
 * 只有「转向」跳过 —— 用户紧接着就发了新消息，那条消息本身提供了上下文，再插一条标记是纯噪声
 * （这是上游给的理由，在它自己的场景里成立）。其余一切 abort 都要插：用户点了停止之后**什么
 * 都没有**，缺了标记，下一轮模型按错误的停止原因行动，stop-hook 副作用（/btw 快照、
 * memory extraction）也会在用户已打断后照跑（query.ts 就地注释有论证）。
 *
 * ⚠️ 与 [shouldBackgroundShellChild] 今天的取值互补，但**不是同一件事**，别合并：
 * 一个问「进程怎么处置」，一个问「历史怎么记」。合并回一个判据，正是本模块开头那个根因
 * （一个字段承载多个正交比特）的复发。
 *
 * ⚠️ 插标记**不再**意味着产 `result(error_during_execution)`：那个捆绑已由
 * `utils/queryHelpers.ts` 的 `isInterruptMarkerContent` carve-out 解开，标记被认作合法终态。
 * 别因为「怕报错」把这里改回不插。
 */
export function shouldInjectInterruptMarker(reason: unknown): boolean {
  return reason !== ABORT_REASON_INTERRUPT
}
