/**
 * on-error network_detail 落盘限流：per-traceId 去重（CLI 默认 retry ~10 次防放大）
 * + per-session 滑动窗口（默认 10 条/分钟）。无 vscode 依赖，5 端同构语义的 TS 版。
 */
export class ErrorFloodGate {
  private readonly seen = new Set<string>()
  private readonly windows = new Map<string, { start: number; count: number }>()

  constructor(
    private readonly maxPerMinute = 10,
    private readonly seenCap = 1000,
  ) {}

  allow(sessionId: string, traceId: string, now: number = Date.now()): boolean {
    if (this.seen.has(traceId)) return false

    const w = this.windows.get(sessionId)
    if (!w || now - w.start >= 60_000) {
      this.windows.set(sessionId, { start: now, count: 1 })
    } else {
      if (w.count >= this.maxPerMinute) return false
      w.count++
    }

    this.seen.add(traceId)
    if (this.seen.size > this.seenCap) {
      const oldest = this.seen.values().next().value
      if (oldest !== undefined) this.seen.delete(oldest)
    }
    // 长生命周期宿主会累积大量过期 session 窗口（每 session 一条且只增不删）：
    // 超过阈值时顺手清掉所有已过期窗口，防 Map 无界增长
    if (this.windows.size > 64) {
      for (const [key, win] of this.windows) {
        if (key !== sessionId && now - win.start >= 60_000) this.windows.delete(key)
      }
    }
    return true
  }

  seenSize(): number {
    return this.seen.size
  }

  windowsSize(): number {
    return this.windows.size
  }
}
