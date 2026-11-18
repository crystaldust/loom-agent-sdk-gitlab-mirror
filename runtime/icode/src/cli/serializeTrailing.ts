/**
 * 把一个「重建某份共享状态」的异步操作包成**串行 + 尾部合并**。
 *
 * 语义：
 * - 空闲时调用 → 立刻跑一次
 * - 有一次在跑时调用 → 排**一个**尾部执行（在当前这次结束后跑），此后到来的调用都并到这同一个
 *   尾部执行上，不会排成 N 次
 *
 * 为什么不是"in-flight 去重"（在跑就直接返回同一个 promise）：调用方之所以要求重建，通常是因为
 * 它刚改过输入（配置文件、磁盘状态）。让第二发搭上一次**已经读过输入**的执行，等于第二次改动静默
 * 丢失。尾部合并保证「最后一次调用之后，一定还有一次完整执行」。
 *
 * 为什么不是"并发跑"：`state = await rebuild()` 并发时，先完成的那份结果会被后完成的整体覆写而
 * 失去引用——若它持有子进程 / 连接就直接泄漏。
 *
 * run 自身抛错不会卡死后续调用（失败也照样清位 / 触发尾部执行）；返回的 promise 沿用 run 的
 * settle 状态，调用方按需自己 catch。
 */
export function serializeTrailing(run: () => Promise<void>): () => Promise<void> {
  let inflight: Promise<void> | null = null
  let trailing: Promise<void> | null = null

  const invoke = (): Promise<void> => {
    if (inflight === null) {
      const current = run()
      inflight = current
      // 清位回调先于尾部执行的回调挂上（同一 promise 的回调按挂载顺序跑），故尾部执行开跑时
      // inflight 必已归位，递归进来会真的起一次新执行而不是又并到尾部。
      const clear = () => {
        if (inflight === current) inflight = null
      }
      void current.then(clear, clear)
      return current
    }
    if (trailing === null) {
      const next = () => {
        trailing = null
        return invoke()
      }
      trailing = inflight.then(next, next)
      return trailing
    }
    return trailing
  }

  return invoke
}
