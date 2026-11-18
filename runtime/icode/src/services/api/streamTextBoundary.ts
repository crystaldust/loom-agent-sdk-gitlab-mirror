/** Incremental fenced-code boundary observer for append-only text deltas. */
export class StreamTextBoundary {
  private cursor = 0
  private open?: { marker: string; count: number }
  private lastClosedEnd = 0
  private spaces = 0
  private marker = ''
  private count = 0
  private tail = false
  private nonWhitespace = false
  private invalid = false

  read(text: string): { insideFence: boolean; start: number } {
    for (; this.cursor < text.length; this.cursor++) {
      const char = text[this.cursor]!
      if (char === '\n') {
        const operation = this.operation()
        if (operation === 'open') this.open = { marker: this.marker, count: this.count }
        else if (operation === 'close') {
          this.open = undefined
          this.lastClosedEnd = this.cursor + 1
        }
        this.spaces = 0
        this.marker = ''
        this.count = 0
        this.tail = false
        this.nonWhitespace = false
        this.invalid = false
      } else if (!this.invalid) {
        if (!this.marker) {
          if (char === ' ' && this.spaces < 3) this.spaces++
          else if (char === '`' || char === '~') { this.marker = char; this.count = 1 }
          else this.invalid = true
        } else if (!this.tail && char === this.marker) this.count++
        else {
          this.tail = true
          if (char !== ' ' && char !== '\t' && char !== '\r') this.nonWhitespace = true
        }
      }
    }
    const operation = this.operation()
    // A partial closing line is not prose. Its next delta may still invalidate the close.
    if (operation === 'close') return { insideFence: false, start: text.length }
    return { insideFence: Boolean(this.open) || operation === 'open', start: this.lastClosedEnd }
  }

  private operation(): 'open' | 'close' | undefined {
    if (this.invalid || this.count < 3) return undefined
    if (!this.open) return 'open'
    if (this.marker === this.open.marker && this.count >= this.open.count && !this.nonWhitespace) return 'close'
    return undefined
  }
}
