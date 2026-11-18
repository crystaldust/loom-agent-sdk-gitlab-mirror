/**
 * 进程内串行队列：任务按提交顺序独占执行，用于 read-modify-write 原子化
 * （防并发写互相覆盖）。返回的 promise 透传任务结果与错误；内部链吞错保队列存活。
 * 跨进程（多窗口）竞态不在此层解决。
 */
export function createSerialQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const p = chain.then(task, task)
    chain = p.then(
      () => undefined,
      () => undefined,
    )
    return p
  }
}
