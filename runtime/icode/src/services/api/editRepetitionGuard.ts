import type { StreamRepetitionDetection } from './repetitionGuard.js'
import { ToolInputStringTracker } from './toolInputStringTracker.js'
import { CodeRepetitionBoundary } from './codeRepetitionBoundary.js'

const MIN_REPEAT_CHARS = 16_384
const CHECK_STRIDE = 256
const MAX_PERIOD = 256
const MIN_REPEATS = 128
const CODE_FILE = /\.(?:[cm]?[jt]s|c|cc|cpp|cxx|h|hh|hpp|hxx|ino)$/i

// 仅认完整、独立的函数调用语句；数组、编码串、CSV 行和普通单词不满足此条件。
function repeatedCallStatement(unit: string): string | undefined {
  const lines = unit.repeat(3).split('\n').slice(1, -1).map(line => line.trim()).filter(Boolean)
  const statement = lines[0]
  return statement && /^[A-Za-z_$][\w$.:]*\([^;\r\n]*\);$/.test(statement) &&
    lines.every(line => line === statement) ? statement : undefined
}

function repeatedCallAtTail(text: string): StreamRepetitionDetection | null {
  if (text.length < MIN_REPEAT_CHARS) return null
  for (let period = 1; period <= MAX_PERIOD; period++) {
    const unit = text.slice(-period)
    if (!repeatedCallStatement(unit)) continue
    let matched = 0
    const limit = Math.min(text.length - period, MIN_REPEAT_CHARS + period)
    while (matched < limit &&
      text.charCodeAt(text.length - 1 - matched) ===
      text.charCodeAt(text.length - 1 - period - matched)) matched++
    const totalLen = matched + period
    const repeats = Math.floor(totalLen / period)
    if (totalLen >= MIN_REPEAT_CHARS && repeats >= MIN_REPEATS) {
      return { kind: 'tandem', period, repeats, totalLen, sample: unit.slice(0, 40) }
    }
  }
  return null
}

/**
 * 只观测未执行的 Edit.new_string，不修改参数。先取得完整 file_path/old_string，
 * 仅使用可靠完整快照中唯一匹配点之前的词法上下文，再在 new_string 内
 * 按固定步长检查。未知上下文不检测，不将局部替换默认视为代码。
 */
export class EditRepetitionTracker {
  private readonly fields = new ToolInputStringTracker()
  private nextCheck = MIN_REPEAT_CHARS
  private originalEnd = -1
  private originalRepeatedCalls = new Set<string>()
  private codeBoundary?: CodeRepetitionBoundary
  private fileContent?: string

  constructor(private readonly getFileContent?: (path: string) => string | undefined) {}

  check(text: string): StreamRepetitionDetection | null {
    const fields = this.fields.read(text)
    const path = fields.get('file_path')
    const original = fields.get('old_string')
    const replacement = fields.get('new_string')
    if (!path?.complete || !original?.complete || !replacement) return null
    let filePath: unknown
    try {
      filePath = JSON.parse('"' + text.slice(path.start, path.end) + '"')
    } catch {
      return null
    }
    if (typeof filePath !== 'string' || !CODE_FILE.test(filePath)) return null
    if (this.originalEnd !== original.end) {
      let decoded: string
      try {
        decoded = JSON.parse('"' + text.slice(original.start, original.end) + '"') as string
      } catch {
        return null
      }
      this.originalEnd = original.end
      try {
        this.fileContent = this.getFileContent?.(filePath)
      } catch {
        // Missing context cannot establish that this replacement is code.
        return null
      }
      const content = this.fileContent
      if (content === undefined) return null
      const offset = decoded === '' ? (content === '' ? 0 : -1) : content.indexOf(decoded)
      if (offset < 0 || (decoded !== '' && content.indexOf(decoded, offset + 1) !== -1)) return null
      this.codeBoundary = new CodeRepetitionBoundary(content.slice(0, offset))
      this.originalRepeatedCalls.clear()
      let previous = ''
      let count = 0
      for (const line of decoded.split(/\r?\n/)) {
        const statement = line.trim()
        count = statement === previous ? count + 1 : 1
        if (count >= 3) this.originalRepeatedCalls.add(statement)
        previous = statement
      }
    }
    if (!this.codeBoundary) return null
    const value = this.fields.readDecoded(text, 'new_string')
    if (value === undefined) return null
    while (this.nextCheck <= value.length) {
      const end = this.nextCheck
      const boundary = this.codeBoundary.read(value, end)
      this.nextCheck += CHECK_STRIDE
      if (boundary.insideData || end - boundary.start < MIN_REPEAT_CHARS) continue
      // 使用有界尾窗，避免旧字段长度或已生成文本放大每次匹配成本。
      const window = value.slice(Math.max(boundary.start, end - MIN_REPEAT_CHARS - MAX_PERIOD * 2), end)
      const hit = repeatedCallAtTail(window)
      if (hit) {
        const unit = window.slice(-hit.period)
        // 比较解码后的语句，避免 Unicode 转义和缩进差异造成原文保留误判。
        const statement = repeatedCallStatement(unit)
        if (statement && !this.originalRepeatedCalls.has(statement)) {
          // Streaming can outlive the snapshot: recheck only on a candidate hit,
          // not on every delta, before interrupting the user's operation.
          try {
            if (this.getFileContent?.(filePath) === this.fileContent) return hit
          } catch {
            // A stale/unavailable snapshot cannot justify interrupting the stream.
          }
          this.codeBoundary = undefined
          return null
        }
      }
    }
    return null
  }

}
