export type ToolInputStringRange = Readonly<{
  start: number
  end: number
  complete: boolean
}>

type Frame = {
  kind: 'object' | 'array'
  state: 'keyOrEnd' | 'key' | 'colon' | 'valueOrEnd' | 'value' | 'commaOrEnd'
  key?: string
}

type StringToken = {
  start: number
  isKey: boolean
  trackedKey?: string
  escaped: boolean
  unicodeRemaining: number
}

const JSON_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t',
}

/**
 * Reads append-only accumulated JSON, visiting each new character once. Ranges
 * contain raw JSON string contents, not decoded text. Repeated reads are free;
 * shorter input resets the parser. Replacing an existing prefix is unsupported.
 * This observer never repairs input: invalid syntax clears all observed ranges.
 */
export class ToolInputStringTracker {
  private cursor = 0
  private inputLength = 0
  private started = false
  private done = false
  private invalid = false
  private frames: Frame[] = []
  private string?: StringToken
  private primitiveStart?: number
  private ranges = new Map<string, ToolInputStringRange>()
  private keys = new Set<string>()
  private decoded = new Map<string, { cursor: number; text: string }>()

  /** Decodes only appended content, leaving an incomplete escape for the next read. */
  readDecoded(input: string, key: string): string | undefined {
    const range = this.read(input).get(key)
    if (!range) return undefined
    let cached = this.decoded.get(key)
    if (!cached) {
      cached = { cursor: range.start, text: '' }
      this.decoded.set(key, cached)
    }
    const parts: string[] = []
    let plainStart = cached.cursor
    let cursor = cached.cursor
    while (cursor < range.end) {
      if (input[cursor] !== '\\') {
        cursor++
        continue
      }
      parts.push(input.slice(plainStart, cursor))
      const escape = input[cursor + 1]
      const width = escape === 'u' ? 6 : 2
      if (cursor + width > range.end) {
        plainStart = cursor
        break
      }
      // read() has validated these characters; JSON Unicode escapes are UTF16 code units.
      parts.push(escape === 'u'
        ? String.fromCharCode(parseInt(input.slice(cursor + 2, cursor + 6), 16))
        : JSON_ESCAPES[escape!]!)
      cursor += width
      plainStart = cursor
    }
    parts.push(input.slice(plainStart, cursor))
    cached.cursor = cursor
    cached.text += parts.join('')
    return cached.text
  }

  read(input: string): ReadonlyMap<string, ToolInputStringRange> {
    if (input.length < this.inputLength) this.reset()
    this.inputLength = input.length
    while (this.cursor < input.length && !this.invalid) {
      const index = this.cursor++
      const char = input[index]!
      if (this.string) {
        this.readString(input, index, char)
        continue
      }
      if (this.primitiveStart !== undefined) {
        if (!/[\s,}\]]/.test(char)) continue
        const token = input.slice(this.primitiveStart, index)
        this.primitiveStart = undefined
        if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token)) {
          this.fail()
          continue
        }
      }
      if (char === ' ' || char === '\t' || char === '\n' || char === '\r') continue
      if (!this.started) {
        if (char !== '{') this.fail()
        else {
          this.started = true
          this.frames.push({ kind: 'object', state: 'keyOrEnd' })
        }
        continue
      }
      if (this.done) {
        this.fail()
        continue
      }
      const frame = this.frames[this.frames.length - 1]!
      if (frame.state === 'keyOrEnd' || frame.state === 'key') {
        if (char === '}' && frame.state === 'keyOrEnd') this.closeFrame()
        else if (char === '"') this.startString(index, true)
        else this.fail()
      } else if (frame.state === 'colon') {
        if (char === ':') frame.state = 'value'
        else this.fail()
      } else if (frame.state === 'commaOrEnd') {
        if (char === (frame.kind === 'object' ? '}' : ']')) this.closeFrame()
        else if (char === ',') frame.state = frame.kind === 'object' ? 'key' : 'value'
        else this.fail()
      } else if (char === ']' && frame.state === 'valueOrEnd') {
        this.closeFrame()
      } else {
        frame.state = 'commaOrEnd'
        if (char === '"') this.startString(index, false)
        else if (char === '{') this.frames.push({ kind: 'object', state: 'keyOrEnd' })
        else if (char === '[') this.frames.push({ kind: 'array', state: 'valueOrEnd' })
        else if (/[\dtfn-]/.test(char)) this.primitiveStart = index
        else this.fail()
      }
    }
    if (this.string?.trackedKey !== undefined && !this.invalid) {
      this.ranges.set(this.string.trackedKey, {
        start: this.string.start,
        end: this.cursor,
        complete: false,
      })
    }
    return this.ranges
  }

  private startString(index: number, isKey: boolean): void {
    const frame = this.frames[this.frames.length - 1]!
    this.string = {
      start: index + 1,
      isKey,
      trackedKey: !isKey && this.frames.length === 1 ? frame.key : undefined,
      escaped: false,
      unicodeRemaining: 0,
    }
  }

  private readString(input: string, index: number, char: string): void {
    const token = this.string!
    if (token.unicodeRemaining > 0) {
      if (!/[\da-fA-F]/.test(char)) this.fail()
      else token.unicodeRemaining--
    } else if (token.escaped) {
      token.escaped = false
      if (char === 'u') token.unicodeRemaining = 4
      else if (!'"\\/bfnrt'.includes(char)) this.fail()
    } else if (char === '\\') {
      token.escaped = true
    } else if (char === '"') {
      const frame = this.frames[this.frames.length - 1]!
      if (token.isKey) {
        // Escape syntax has already been validated by the incremental lexer.
        frame.key = JSON.parse(input.slice(token.start - 1, index + 1)) as string
        frame.state = 'colon'
        if (this.frames.length === 1) {
          if (this.keys.has(frame.key)) this.fail()
          else this.keys.add(frame.key)
        }
      } else if (token.trackedKey !== undefined) {
        this.ranges.set(token.trackedKey, { start: token.start, end: index, complete: true })
      }
      this.string = undefined
    } else if (char.charCodeAt(0) < 0x20) {
      this.fail()
    }
  }

  private closeFrame(): void {
    this.frames.pop()
    if (this.frames.length === 0) this.done = true
  }

  private fail(): void {
    this.invalid = true
    this.ranges.clear()
    this.decoded.clear()
  }

  private reset(): void {
    this.cursor = 0
    this.started = false
    this.done = false
    this.invalid = false
    this.frames = []
    this.string = undefined
    this.primitiveStart = undefined
    this.ranges.clear()
    this.keys.clear()
    this.decoded.clear()
  }
}
