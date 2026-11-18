export interface Semaphore {
  acquire(): Promise<() => void>
}

/** 计数信号量。max<=0 视为不限（acquire 立即放行）。 */
export function createSemaphore(max: number): Semaphore {
  if (max <= 0) {
    return { acquire: async () => () => {} }
  }
  let available = max
  const queue: Array<() => void> = []
  const releaseSlot = () => {
    available++
    const nextResolve = queue.shift()
    if (nextResolve) { available--; nextResolve() }
  }
  // 每次 acquire 返回独立、幂等的 release：重复调用只放行一个槽位一次，不会把 available
  // 加超 max（防未来 caller 双调 / 异常清理路径重复 release 把并发上限悄悄撑大）。
  const grant = (resolve: (r: () => void) => void) => {
    let released = false
    resolve(() => { if (!released) { released = true; releaseSlot() } })
  }
  return {
    acquire: () =>
      new Promise<() => void>(resolve => {
        if (available > 0) { available--; grant(resolve) }
        else queue.push(() => grant(resolve))
      }),
  }
}

/** 读 LOOM_MAX_CONCURRENT_SUBAGENTS；非正/未设 → 0（不限）。 */
export function getMaxConcurrentSubagents(env: NodeJS.ProcessEnv = process.env): number {
  const n = parseInt(env.LOOM_MAX_CONCURRENT_SUBAGENTS || "", 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}
