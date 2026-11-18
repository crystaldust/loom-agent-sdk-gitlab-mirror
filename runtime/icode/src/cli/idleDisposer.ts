/**
 * 把「被替换掉的资源」推迟到**没有在途使用者**时再回收。
 *
 * 场景：某份共享资源（如 daemon 的 MCP client 池）整体重建后，旧那份仍可能被已经开跑的
 * 消费者持有（turn 启动时捕获了 `runtime.mcp.clients`，其中的 stdio 子进程还在服务在途工具调用）。
 * 立刻 dispose 会打断在途调用；永不 dispose 则子进程 / 连接泄漏到进程退出。
 *
 * 语义：
 * - `retire(v)`：登记一份待回收资源；当前无在途使用者时立刻回收，否则排队
 * - `beginUse()` / `endUse()`：包住一次使用（turn），归零时把排队的全部回收
 * - `dispose` 抛错不影响其它资源回收，也不冒泡给调用方（回收是尽力而为）
 *
 * 不做引用计数到具体资源：turn 只捕获「当时那一份」，所以「所有 turn 都结束了」是所有已退休
 * 资源都无人引用的充分条件，粒度足够且不需要在热路径上记账。
 */
export function createIdleDisposer<T>(dispose: (value: T) => void | Promise<void>): {
  retire: (value: T) => void
  beginUse: () => void
  endUse: () => void
  readonly activeUses: number
  readonly pendingCount: number
} {
  let active = 0
  const pending: T[] = []

  const drain = (): void => {
    if (active > 0) return
    // 先清空队列再逐个 dispose：dispose 可能是异步的，期间新的 retire 不该被这轮重复回收。
    const draining = pending.splice(0, pending.length)
    for (const value of draining) {
      try {
        const result = dispose(value)
        if (result && typeof (result as Promise<void>).catch === 'function') {
          void (result as Promise<void>).catch(() => {})
        }
      } catch {
        // 尽力而为：一份回收失败不影响其它
      }
    }
  }

  return {
    retire(value: T): void {
      pending.push(value)
      drain()
    },
    beginUse(): void {
      active++
    },
    endUse(): void {
      // 下溢守卫：多余的 endUse 不该把计数打成负数，否则后续 beginUse 归零判断失真。
      if (active > 0) active--
      drain()
    },
    get activeUses(): number {
      return active
    },
    get pendingCount(): number {
      return pending.length
    },
  }
}
