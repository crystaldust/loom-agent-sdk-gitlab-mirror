export class RunBudget {
  private remainingMs: number
  private startedAt = 0
  private timer?: ReturnType<typeof setTimeout>
  private finished = false
  private expired = false

  constructor(durationMs: number, private readonly onExpire: () => void) {
    this.remainingMs = durationMs
    this.resume()
  }

  get exceeded(): boolean {
    return this.expired
  }

  pause(): void {
    if (this.timer === undefined) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.remainingMs = Math.max(0, this.remainingMs - (performance.now() - this.startedAt))
  }

  resume(): void {
    if (this.finished || this.timer !== undefined) return
    this.startedAt = performance.now()
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.expired = true
      this.finished = true
      this.onExpire()
    }, this.remainingMs)
    this.timer.unref()
  }

  finish(): void {
    this.pause()
    this.finished = true
  }
}
