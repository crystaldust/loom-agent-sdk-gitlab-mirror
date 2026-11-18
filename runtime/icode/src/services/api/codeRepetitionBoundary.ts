type Mode = 'code' | 'quote' | 'template' | 'line' | 'block' | 'raw' | 'uncertain'

/**
 * Append-only lexical observer for a repetition detection view, never tool input.
 * start is the end of the latest opaque region; code lines do not reset it.
 * Interpolated templates remain opaque conservatively: this is not a full parser.
 */
export class CodeRepetitionBoundary {
  private cursor = 0
  private previousEnd = 0
  private start = 0
  private mode: Mode = 'code'
  private quote = ''
  private escaped = false
  private rawEnd = ''
  private rawSuffix = ''

  constructor(private readonly prefix = '') {
    this.seedPrefix()
  }

  private seedPrefix(): void {
    if (!this.prefix) return
    this.read(this.prefix)
    // Keep an incomplete delimiter in the prefix available to the next read.
    this.cursor -= this.prefix.length
    this.start -= this.prefix.length
    this.previousEnd = 0
  }

  read(text: string, end = text.length): { start: number; insideData: boolean } {
    end = Math.max(0, Math.min(text.length, end))
    if (end < this.previousEnd) this.reset()
    this.previousEnd = end
    const at = (index: number) => index < 0 ? this.prefix[this.prefix.length + index] : text[index]
    const slice = (start: number, finish: number) => start < 0
      ? this.prefix.slice(this.prefix.length + start, finish < 0 ? this.prefix.length + finish : undefined) + (finish > 0 ? text.slice(0, finish) : '')
      : text.slice(start, finish)
    while (this.cursor < end) {
      const char = at(this.cursor)!
      if (this.mode === 'uncertain') {
        this.cursor = end
        break
      }
      if (this.mode === 'line') {
        if (char === '\\') {
          if (this.cursor + 1 === end) break
          const next = at(this.cursor + 1)
          if (next === '\n' || next === '\r') {
            if (next === '\r' && this.cursor + 2 === end) break
            this.cursor += next === '\r' && at(this.cursor + 2) === '\n' ? 3 : 2
            continue
          }
        }
        this.cursor++
        if (char === '\n' || char === '\r') this.finishRegion()
      } else if (this.mode === 'block') {
        if (char === '*' && this.cursor + 1 === end) break
        if (char === '*' && at(this.cursor + 1) === '/') {
          this.cursor += 2
          this.finishRegion()
        } else this.cursor++
      } else if (this.mode === 'raw') {
        this.rawSuffix = (this.rawSuffix + char).slice(-this.rawEnd.length)
        this.cursor++
        if (this.rawSuffix === this.rawEnd) this.finishRegion()
      } else if (this.mode === 'quote' || this.mode === 'template') {
        if (this.escaped) {
          this.escaped = false
          this.cursor++
        } else if (char === '\\') {
          this.escaped = true
          this.cursor++
        } else if (this.mode === 'template' && char === '$') {
          if (this.cursor + 1 === end) break
          if (at(this.cursor + 1) === '{') this.mode = 'uncertain'
          this.cursor++
        } else {
          this.cursor++
          if (char === this.quote) this.finishRegion()
        }
      } else if (char === '\\') {
        if (this.cursor + 1 === end) break
        // C/C++ removes escaped newlines before tokenization, including inside
        // comment delimiters. Without that preprocessing, code state is unknown.
        if (at(this.cursor + 1) === '\n' || at(this.cursor + 1) === '\r') this.mode = 'uncertain'
        this.cursor++
      } else if (char === '/') {
        if (this.cursor + 1 === end) break
        const next = at(this.cursor + 1)
        if (next === '/' || next === '*') {
          this.mode = next === '/' ? 'line' : 'block'
          this.cursor += 2
        } else {
          // A JS/TS regex can contain quotes/backticks. Distinguishing it from
          // division requires language parsing; neither can establish code here.
          this.mode = 'uncertain'
        }
      } else if (char === 'R') {
        if (this.cursor + 1 === end) break
        if (at(this.cursor + 1) !== '"') {
          this.cursor++
          continue
        }
        let delimiterEnd = this.cursor + 2
        while (delimiterEnd < end && delimiterEnd - this.cursor <= 18 &&
          !/[\s()\\]/.test(at(delimiterEnd)!)) delimiterEnd++
        if (delimiterEnd === end && delimiterEnd - this.cursor <= 18) break
        if (delimiterEnd < end && at(delimiterEnd) === '(' && delimiterEnd - this.cursor <= 18) {
          this.rawEnd = ')' + slice(this.cursor + 2, delimiterEnd) + '"'
          this.rawSuffix = ''
          this.mode = 'raw'
          this.cursor = delimiterEnd + 1
        } else {
          // Invalid/unknown raw literal syntax cannot safely establish a code boundary.
          this.mode = 'uncertain'
        }
      } else if (char === '"' || char === "'" || char === '`') {
        this.quote = char
        this.mode = char === '`' ? 'template' : 'quote'
        this.escaped = false
        this.cursor++
      } else {
        this.cursor++
      }
    }
    return { start: Math.max(0, this.start), insideData: this.mode !== 'code' || this.cursor < end }
  }

  private finishRegion(): void {
    this.start = this.cursor
    this.mode = 'code'
    this.escaped = false
  }

  private reset(): void {
    this.cursor = 0
    this.previousEnd = 0
    this.start = 0
    this.mode = 'code'
    this.quote = ''
    this.escaped = false
    this.rawEnd = ''
    this.rawSuffix = ''
    this.seedPrefix()
  }
}
