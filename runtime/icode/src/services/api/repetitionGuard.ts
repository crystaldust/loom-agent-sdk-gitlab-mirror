/**
 * 默认开启的流式复读保护，限定主对话/agent 的正文、思考和未执行的 Edit 替换字段。
 * 不修改工具参数或历史消息；检测是启发式保护，可通过开关显式关闭。
 */

import { isEnvDefinedFalsy } from '../../utils/envUtils.js'
import { matchesTunnelApiError } from '../llmTunnel/failureClass.js'
import { EditRepetitionTracker } from './editRepetitionGuard.js'
import { StreamTextBoundary } from './streamTextBoundary.js'

export const STREAM_REPETITION_ERROR_TYPE = 'stream_repetition_loop'

export const STREAM_REPETITION_ERROR_MESSAGE =
  '模型出现重复生成并已自动终止；请重试或使用 /compact 压缩上下文后继续。 (Model output entered a repetition loop and was automatically terminated. Please retry or run /compact to compact the context.)'

export type StreamRepetitionKind = 'tandem' | 'ngram_collapse'

export interface StreamRepetitionDetection {
  kind: StreamRepetitionKind
  period: number
  repeats: number
  totalLen: number
  sample: string
}

export interface StreamRepetitionContext {
  blockType?: string
  toolName?: string
}

const MIN_DETECTION_LEN = 4096
const MIN_BENIGN_TANDEM_LEN = 120
const INITIAL_TRACKER_CHECK_LEN = MIN_DETECTION_LEN
const TRACKER_CHECK_STRIDE = 128
const MAX_TANDEM_PERIOD = 256
const MAX_TANDEM_SCAN_CHARS = 8192

const NGRAM_WINDOW_CHARS = 4096
const NGRAM_SIZE = 4
const NGRAM_MAX_UNIQUE_RATIO = 0.06
const NGRAM_MIN_TOP_REPEATS = 128
const NGRAM_MIN_NON_FILLER_RATIO = 0.6

const FILLER_UNIT_RE = /^[\s\-=_*~─━═.|+#0\\/]+$/
const FILLER_CHAR_RE = /[\s\-=_*~─━═.|+#0\\/]/
const STRUCTURED_KEYWORDS_RE =
  /\b(?:null|true|false|None|True|False|NaN|Infinity|undefined)\b/g
const HEX_OR_ESCAPE_RE = /(?:0x[0-9a-fA-F]+|\\[xu][0-9a-fA-F]+|\\[nrtbf"'\\])/g
const NUMERIC_PUNCT_STRIP_RE = /[\s0-9,.:;'"`[\]{}()\-+*/\\|_~=!@#$%^&<>?]+/g
const BASE64_RUN_RE = /^[A-Za-z0-9+/=_-]+$/
const CODE_STATEMENT_SYNTAX_RE = /[;{}()]/
const SENTENCE_END_PUNCT_RE = /[.!?。！？；]$/
const DATA_LITERAL_CELL_RE =
  /^(?:[+-]?\d+(?:\.\d+)?|0x[0-9a-fA-F]+|true|false|null|None|NaN|\d{4}[-/]\d{2}[-/]\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?)$/i

function isFillerUnit(unit: string): boolean {
  return FILLER_UNIT_RE.test(unit)
}

/**
 * 解析单行 CSV / TSV（支持双引号包裹字段与 "" 转义引号）。
 * 引号未闭合时返回 null。
 */
function parseDelimitedRow(
  line: string,
  delimiter: ',' | '\t',
): string[] | null {
  const cells: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '""'
        i++
      } else {
        inQuotes = !inQuotes
        current += ch
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }

  if (inQuotes) {
    return null
  }
  cells.push(current.trim())
  return cells
}

function isStructuredTableOrCsvLine(rawLine: string): boolean {
  const line = rawLine.trim()
  if (!line || CODE_STATEMENT_SYNTAX_RE.test(line)) {
    return false
  }

  // 1. Markdown / ASCII 管道表格行（如 `| 待处理 | 0 |`、`|---|---|`）
  if (line.includes('|')) {
    const isFramedPipeRow = line.startsWith('|') && line.endsWith('|')
    const pipeCells = line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map(c => c.trim())
    if (
      pipeCells.length >= 2 &&
      pipeCells.every(
        c =>
          c.length <= 80 &&
          (isFramedPipeRow || !SENTENCE_END_PUNCT_RE.test(c)),
      )
    ) {
      return true
    }
  }

  // 2. CSV / TSV 数据行（支持中文单元格与带引号逗号 `"Smith, John",0`）
  const delimiter: ',' | '\t' | null = line.includes('\t')
    ? '\t'
    : line.includes(',')
      ? ','
      : null
  if (!delimiter) {
    return false
  }

  const cells = parseDelimitedRow(line, delimiter)
  if (!cells || cells.length < 2) {
    return false
  }

  // 区分双列逗号自然语言短语（如 `I will check, then try again`）与真实 CSV 数据行：
  // 真实 CSV 行满足：制表符分隔、>=3 列、含引号包裹列、含数字/布尔/日期等数据字面量列、
  // 或逗号紧邻无散文空格且各列均为紧凑单 token。
  const hasQuotedOrLiteralCell = cells.some(
    c =>
      (c.startsWith('"') && c.endsWith('"') && c.length >= 2) ||
      DATA_LITERAL_CELL_RE.test(c),
  )
  // 有明确数据列时，不用自然语言词数或中文助词判断单元格是否合法。
  if (delimiter === '\t' || hasQuotedOrLiteralCell) return true
  if (SENTENCE_END_PUNCT_RE.test(line)) return false
  const hasUnquotedCommaSpace =
    delimiter === ',' &&
    line.replace(/"(?:[^"]|"")*"/g, '""').includes(', ')
  // 无散文逗号空格或至少三列时保守视作数据，不按语言/词数猜测单元格合法性。
  return cells.length >= 3 || !hasUnquotedCommaSpace
}

/**
 * 判断串联重复单元是否为合法结构化数据（数组字面量、数字/布尔/空值序列、
 * 单 ASCII 字符填充、Base64/Hex 编码块、CSV/TSV/Markdown 表格行）。
 */
function isBenignRepeatingUnit(
  unit: string,
  tailSegment: string,
  context?: StreamRepetitionContext,
): boolean {
  if (isFillerUnit(unit)) {
    return true
  }

  // 正文可包含表格或编码数据；思考块保持较严格的重复检查。
  if (context?.blockType === 'thinking') {
    return false
  }

  // 单 ASCII 字符重复（如 Base64 零字节 'AAAA...'、十六进制 '0000...'、缩进或分隔符）
  if (unit.length === 1 && unit.charCodeAt(0) < 0x80) {
    return true
  }

  // 纯数字 / 布尔 / null / 转义符 + 结构分隔符（如 [0,0,0,...]、[null,null,...]、0x00,0x00）
  const stripped = unit
    .replace(HEX_OR_ESCAPE_RE, '')
    .replace(STRUCTURED_KEYWORDS_RE, '')
    .replace(NUMERIC_PUNCT_STRIP_RE, '')
  if (stripped.length === 0) {
    return true
  }

  // 无空白 ASCII 词串与 Base64 存在不可消除的歧义，正文优先保留数据。思考块已在上方单独处理。
  if (BASE64_RUN_RE.test(tailSegment)) {
    return true
  }

  // CSV / TSV / 管道表格行（支持中文、双引号内逗号、原始换行与 JSON 字符串内的 \n / \" 转义，以及任意流式旋转偏移）
  const tripledNormalized = unit
    .repeat(3)
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
  if (tripledNormalized.includes('\n')) {
    const lines = tripledNormalized.split(/\r?\n/).slice(1, -1)
    const nonEmptyLines = lines.filter(line => line.trim().length > 0)
    if (
      nonEmptyLines.length > 0 &&
      nonEmptyLines.every(isStructuredTableOrCsvLine)
    ) {
      return true
    }
  }

  return false
}

function minRepeatsForPeriod(period: number): number {
  if (period <= 2) return 60
  if (period <= 6) return 48
  if (period <= 15) return 24
  return 20
}

type TandemRepeatScanResult =
  | { status: 'detected'; detection: StreamRepetitionDetection }
  | { status: 'benign' }
  | null

function scanTandemRepeatAtTail(
  text: string,
  context?: StreamRepetitionContext,
): TandemRepeatScanResult {
  const len = text.length
  if (len < MIN_BENIGN_TANDEM_LEN) return null

  const maxPeriod = Math.min(MAX_TANDEM_PERIOD, Math.floor(len / 6))
  for (let p = 1; p <= maxPeriod; p++) {
    if (text.charCodeAt(len - 1) !== text.charCodeAt(len - 1 - p)) {
      continue
    }
    let match = 0
    const maxScan = Math.min(len - p, MAX_TANDEM_SCAN_CHARS)
    while (
      match < maxScan &&
      text.charCodeAt(len - 1 - match) === text.charCodeAt(len - 1 - p - match)
    ) {
      match++
    }
    const totalLen = match + p
    const repeats = Math.floor(totalLen / p)
    if (repeats < 6 || totalLen < MIN_BENIGN_TANDEM_LEN) {
      continue
    }
    const unit = text.slice(len - p)
    const tailSegment = text.slice(len - totalLen)
    if (isBenignRepeatingUnit(unit, tailSegment, context)) {
      return { status: 'benign' }
    }
    if (
      len >= MIN_DETECTION_LEN &&
      repeats >= minRepeatsForPeriod(p) &&
      totalLen >= MIN_DETECTION_LEN
    ) {
      return {
        status: 'detected',
        detection: {
          kind: 'tandem',
          period: p,
          repeats,
          totalLen,
          sample: unit.slice(0, 40),
        },
      }
    }
  }
  return null
}

function detectNgramCollapseAtTail(
  text: string,
  context?: StreamRepetitionContext,
): StreamRepetitionDetection | null {
  if (text.length < NGRAM_WINDOW_CHARS) return null
  const win = text.slice(text.length - NGRAM_WINDOW_CHARS)

  if (isBenignRepeatingUnit(win.slice(-32), win, context)) {
    return null
  }

  let nonFillerChars = 0
  for (let i = 0; i < win.length; i++) {
    if (!FILLER_CHAR_RE.test(win[i]!)) {
      nonFillerChars++
    }
  }
  if (nonFillerChars / win.length < NGRAM_MIN_NON_FILLER_RATIO) {
    return null
  }

  const counts = new Map<string, number>()
  const totalGrams = win.length - NGRAM_SIZE + 1
  let maxFreq = 0
  let topGram = ''
  for (let i = 0; i < totalGrams; i++) {
    const gram = win.slice(i, i + NGRAM_SIZE)
    const next = (counts.get(gram) ?? 0) + 1
    counts.set(gram, next)
    if (next > maxFreq) {
      maxFreq = next
      topGram = gram
    }
  }

  const uniqueRatio = counts.size / totalGrams
  if (uniqueRatio <= NGRAM_MAX_UNIQUE_RATIO && maxFreq >= NGRAM_MIN_TOP_REPEATS) {
    // 若窗口内部主体是合法结构化重复（如 CSV / 数组 / Base64），仅因末尾刚拼上 JSON 闭合字段
    // 导致窗口最末字节不再周期对齐，在窗口内部采样点（75% / 50% / 25%）复核并豁免。
    for (const ratio of [0.75, 0.5, 0.25]) {
      const probe = scanTandemRepeatAtTail(
        win.slice(0, Math.floor(win.length * ratio)),
        context,
      )
      if (probe?.status === 'benign') {
        return null
      }
    }
    return {
      kind: 'ngram_collapse',
      period: NGRAM_SIZE,
      repeats: maxFreq,
      totalLen: NGRAM_WINDOW_CHARS,
      sample: topGram,
    }
  }
  return null
}

/** 只检查最近一个已关闭代码围栏之后的正文，打开的围栏保持原文。 */
function unfencedTail(text: string): string {
  const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm
  let open: string | undefined
  let start = 0
  for (const match of text.matchAll(fences)) {
    const marker = match[1]!
    if (!open) open = marker
    else if (marker[0] === open[0] && marker.length >= open.length && !match[2]!.trim()) {
      open = undefined
      start = match.index! + match[0].length
    }
  }
  return open ? '' : text.slice(start)
}

/**
 * 检测文本尾部是否进入重复生成死循环（支持精确串联重复与句式微变 4-gram 坍缩）。
 */
export function detectStreamRepetition(
  text: string,
  context?: StreamRepetitionContext,
): StreamRepetitionDetection | null {
  // 不对不透明数据或供应商专用内容做语义猜测；未指定类型仅供纯文本检测。
  if (context?.blockType && context.blockType !== 'text' && context.blockType !== 'thinking') {
    return null
  }
  if (context?.blockType !== 'thinking') text = unfencedTail(text)
  return detectAtTail(text, context)
}

function detectAtTail(text: string, context?: StreamRepetitionContext): StreamRepetitionDetection | null {
  const tandem = scanTandemRepeatAtTail(text, context)
  if (tandem?.status === 'benign') {
    return null
  }
  if (tandem?.status === 'detected') {
    return tandem.detection
  }
  return detectNgramCollapseAtTail(text, context)
}

/**
 * 按内容块索引维护检查游标。工具 JSON 与正文围栏增量解析，匹配窗口有界。
 */
export class StreamRepetitionTracker {
  constructor(private readonly getEditFileContent?: (path: string) => string | undefined) {}
  private readonly nextCheckLenByBlock = new Map<number, number>()
  private readonly editsByBlock = new Map<number, EditRepetitionTracker>()
  private readonly boundariesByBlock = new Map<number, StreamTextBoundary>()

  check(
    blockIndex: number,
    text: string,
    context?: StreamRepetitionContext,
  ): StreamRepetitionDetection | null {
    if (context?.blockType === 'tool_use' && context.toolName === 'Edit') {
      let edit = this.editsByBlock.get(blockIndex)
      if (!edit) {
        edit = new EditRepetitionTracker(this.getEditFileContent)
        this.editsByBlock.set(blockIndex, edit)
      }
      return edit.check(text)
    }
    const nextCheckLen =
      this.nextCheckLenByBlock.get(blockIndex) ?? INITIAL_TRACKER_CHECK_LEN
    if (text.length < nextCheckLen) {
      return null
    }
    this.nextCheckLenByBlock.set(
      blockIndex,
      text.length + TRACKER_CHECK_STRIDE,
    )
    if (context?.blockType && context.blockType !== 'text' && context.blockType !== 'thinking') return null
    if (context?.blockType !== 'thinking') {
      let boundary = this.boundariesByBlock.get(blockIndex)
      if (!boundary) {
        boundary = new StreamTextBoundary()
        this.boundariesByBlock.set(blockIndex, boundary)
      }
      const range = boundary.read(text)
      if (range.insideFence) return null
      return detectAtTail(text.slice(range.start), context)
    }
    return detectAtTail(text, context)
  }
}

export class StreamRepetitionError extends Error {
  readonly blockType: string
  readonly detection: StreamRepetitionDetection

  constructor(blockType: string, detection: StreamRepetitionDetection) {
    super(
      `Stream aborted due to repetitive generation ({"type":"${STREAM_REPETITION_ERROR_TYPE}"}) [block=${blockType}, kind=${detection.kind}, period=${detection.period}, repeats=${detection.repeats}, len=${detection.totalLen}]`,
    )
    this.name = 'StreamRepetitionError'
    this.blockType = blockType
    this.detection = detection
  }
}

export function isStreamRepetitionError(e: unknown): e is StreamRepetitionError {
  return e instanceof StreamRepetitionError
}

export function isStreamRepetitionApiError(e: unknown): boolean {
  if (
    matchesTunnelApiError(
      STREAM_REPETITION_ERROR_TYPE,
      isStreamRepetitionError,
      e,
    )
  ) {
    return true
  }
  const msg = (e as { message?: unknown } | null)?.message
  return typeof msg === 'string' && msg.includes(STREAM_REPETITION_ERROR_TYPE)
}

/**
 * 默认生效，显式 0/false/no/off 可关闭。辅助请求不参与，避免摘要和 compact 再次触发恢复链。
 * 该开关作用于当前进程，不根据模型名字猜测供应商能力。
 */
export function isStreamRepetitionGuardEnabled(
  env: NodeJS.ProcessEnv = process.env,
  querySource = 'sdk',
): boolean {
  if (isEnvDefinedFalsy(env.LOOM_ENABLE_STREAM_REPETITION_GUARD)) return false
  return (
    querySource === 'sdk' ||
    querySource === 'repl_main_thread' ||
    querySource.startsWith('repl_main_thread:') ||
    querySource.startsWith('agent:')
  )
}
