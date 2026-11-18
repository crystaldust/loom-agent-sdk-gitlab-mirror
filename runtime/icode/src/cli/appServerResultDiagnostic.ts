import { sanitizeErrorText } from '@loom/host-protocol'

/**
 * result 错误帧诊断落 stderr（daemon 出口专用）。
 *
 * 背景：QueryEngine 的 result(error_during_execution) 帧带 errors[]（首条是
 * "[ede_diagnostic] result_type=... last_content_type=... stop_reason=..." 诊断行），
 * 但 appServerNormalizer 映射 typed ResultEvent 时只保留 subtype/durationMs/isError/numTurns，
 * errors[] 不进 typed 事件（宿主红条只给归类文案，明细归日志）。宿主红条文案指引用户看
 * Output "Loom" 频道 —— 这里把明细写到 stderr，经三宿主既有 stderr 管道
 * （VSCode appServerClient 行缓冲 forwarder / IntelliJ onProcessStderr / VS OnErrorDataReceived）
 * 逐行落频道。
 *
 * 红线：stdout 是 NDJSON 协议通道，诊断只能走 stderr；文本先过 sanitizeErrorText
 * （secretPatterns 擦除 + 单条 512 截断）再落盘，与错误文本落盘统一口径。
 *
 * ⚠️ "result_diagnostic" 行标记是与 packages/icode-sdk/src/appServerClient.ts
 * createStderrLineForwarder 的字面契约（它据此把本行提到 error 级，绕过 VSCode
 * logLevel 门控，保证红条指引的日志在任何 logLevel 下都有明细）——改前缀须同步该处。
 */

/** 单行最多带的 errors 条数；超出部分只报数量（no silent caps）。 */
const MAX_ERROR_ENTRIES = 5
/** 拼接后明细总长上限。⏎ 展开会放大单条（512 上限的纯换行条目可膨胀到 ~1KB），此上限真实可达。 */
const MAX_DETAIL_CHARS = 4000

/** 插值进诊断行的标识字段（threadId/subtype）白名单化：换行/控制字符会破坏单行不变式，甚至伪造日志行。 */
function sanitizeToken(value: string): string {
  return value.replace(/[^\w.-]/g, '_')
}

/** 单条清洗：脱敏截断 + 压扁换行（sanitizeErrorText 保留 \x0A，stderr 管道按行消费必须归并）。 */
function toSingleLine(entry: unknown): string {
  const raw = String(entry)
  // 原文即纯空白（含纯换行）→ 空：否则 '\n\n' 会被压扁成 '⏎' 残留，绕过空明细过滤
  if (raw.trim().length === 0) return ''
  return sanitizeErrorText(raw)
    .replace(/\s*\n\s*/g, ' ⏎ ')
    .trim()
}

/**
 * 把 result 错误帧格式化为单行诊断文本；非 result / 非错误 / 清洗后无有效明细返回 null。
 * 导出供单测直接断言（不经 stderr）。
 */
export function formatResultErrorDiagnostic(
  threadId: string,
  frame: Record<string, unknown>,
): string | null {
  if (frame.type !== 'result' || !frame.is_error) return null
  const raw = Array.isArray(frame.errors) ? frame.errors : []
  // 先清洗再判空：全空白条目（如上游 logError('')）视同无明细，
  // 不输出 "errors[1]: " 这类看似有明细实则为空的行
  const cleaned = raw.map(toSingleLine).filter(s => s.length > 0)
  if (cleaned.length === 0) return null
  // subtype 兜底对齐 appServerNormalizer（缺失 → 'success'）：同一帧的 stdout typed 事件
  // 与 stderr 诊断行不能给出两种归类，否则排障时两个视图无法对账
  const subtype = sanitizeToken(typeof frame.subtype === 'string' ? frame.subtype : 'success')
  // errors[0] 是摘要（EDE 的 [ede_diagnostic] / turn_failed 的 errorMessage），其余按时间旧→新追加。
  // 超限时保摘要 + 取最新的尾部条目 —— in-memory 缓冲里最接近失败点的错误在末尾，截头会把致因裁掉
  const shown =
    cleaned.length <= MAX_ERROR_ENTRIES
      ? cleaned
      : [cleaned[0], ...cleaned.slice(-(MAX_ERROR_ENTRIES - 1))]
  const dropped = cleaned.length - shown.length
  let detail = shown.join(' | ')
  if (detail.length > MAX_DETAIL_CHARS) {
    let cut = detail.slice(0, MAX_DETAIL_CHARS)
    // slice 按 UTF-16 code unit 切割：若把代理对劈成孤立高位，stderr 编码时会渲染成 U+FFFD
    const last = cut.charCodeAt(cut.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
    detail = cut + '…'
  }
  const more = dropped > 0 ? ` (+${dropped} more)` : ''
  return `[app-server] result_diagnostic threadId=${sanitizeToken(threadId)} subtype=${subtype} errors[${cleaned.length}]${more}: ${detail}`
}

/** 诊断副作用 fail-safe：任何异常吞掉，不影响 turn 主链路。 */
export function logResultErrorDiagnostic(
  threadId: string,
  frame: Record<string, unknown>,
): void {
  try {
    const line = formatResultErrorDiagnostic(threadId, frame)
    if (line !== null) process.stderr.write(line + '\n')
  } catch {
    // 诊断不影响主链路
  }
}

/**
 * turn 抛错（无 result 帧收尾）的对位诊断：legacy print.ts 的 catch 会把 errorMessage +
 * in-memory 错误缓冲合成 result 帧带给宿主，daemon 路径只回 turn_failed RPC error——
 * 这里补一行同格式 stderr，让 thrown 失败类与 yielded 失败类同样可诊断。
 * inMemoryErrors 传 thunk 且在 try 内求值：内核 state 访问器抛错也不能打断 daemon
 * catch 的 fail() ack（本模块保持无内核依赖可单测）。
 */
export function logTurnFailureDiagnostic(
  threadId: string,
  message: string,
  inMemoryErrors: () => string[],
): void {
  try {
    const line = formatResultErrorDiagnostic(threadId, {
      type: 'result',
      is_error: true,
      subtype: 'turn_failed',
      errors: [message, ...inMemoryErrors()],
    })
    if (line !== null) process.stderr.write(line + '\n')
  } catch {
    // 诊断不影响主链路
  }
}
