export const ACTIVITY_SOURCE_MAX_BYTES = 50 * 1024
export const COLLECTOR_RETAINED_MAX_BYTES = 256 * 1024
export const COLLECTOR_MAX_STREAMS = 128
export const COLLECTOR_MAX_TOOL_CALLS = 128
export const SOURCE_ID_MAX_CHARS = 256

export type SourceTruncation = { sourceTruncated?: true; originalBytes?: number }
export type BoundedText = { value: string; bytes: number; originalBytes: number }

/** 只复制 UTF-8 字符边界内的前缀，释放大来源字符串的底层存储。 */
export function clipActivityText(value: string, maxBytes = ACTIVITY_SOURCE_MAX_BYTES): BoundedText {
  const originalBytes = Buffer.byteLength(value, 'utf8')
  if (originalBytes <= maxBytes) return { value, bytes: originalBytes, originalBytes }
  let bytes = 0
  let end = 0
  for (const character of value) {
    const width = Buffer.byteLength(character, 'utf8')
    if (bytes + width > maxBytes) break
    bytes += width
    end += character.length
  }
  return { value: Buffer.from(value.slice(0, end), 'utf8').toString('utf8'), bytes, originalBytes }
}

export function sourceTruncation(originalBytes: number, retainedBytes: number): SourceTruncation {
  return originalBytes > retainedBytes ? { sourceTruncated: true, originalBytes } : {}
}

export function activityRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** 累计来源大小，但不先把全部 block 拼接成无界字符串。 */
export function readActivityText(content: unknown, maxBytes = ACTIVITY_SOURCE_MAX_BYTES): BoundedText {
  const blocks = Array.isArray(content) ? content : [content]
  return readTextBlocks(blocks, maxBytes)
}

function readTextBlocks(blocks: Iterable<unknown>, maxBytes: number): BoundedText {
  let value = ''
  let bytes = 0
  let originalBytes = 0
  let clipped = false
  for (const block of blocks) {
    const record = activityRecord(block)
    if (record?.type !== 'text' || typeof record.text !== 'string') continue
    originalBytes += Buffer.byteLength(record.text, 'utf8')
    if (clipped) continue
    const next = clipActivityText(record.text, Math.max(0, maxBytes - bytes))
    value += next.value
    bytes += next.bytes
    clipped = next.bytes < next.originalBytes
  }
  return { value, bytes, originalBytes }
}

export function boundedActivityInput(input: unknown, maxBytes = ACTIVITY_SOURCE_MAX_BYTES): {
  input: unknown
  inputPreview?: string
} & SourceTruncation {
  let serialized: string
  try {
    serialized = JSON.stringify(input) ?? '{}'
  } catch {
    serialized = '"[unserializable input]"'
  }
  const clipped = clipActivityText(serialized, maxBytes)
  if (clipped.bytes < clipped.originalBytes) {
    return { input: clipped.value, inputPreview: clipped.value, ...sourceTruncation(clipped.originalBytes, clipped.bytes) }
  }
  // 复制已限制大小的 JSON，避免保留原对象中不可序列化或非 JSON 的大引用。
  return { input: JSON.parse(serialized) }
}

export function readToolResultText(update: Record<string, unknown>): BoundedText {
  const blocks = Array.isArray(update.content) ? update.content : []
  let hasText = false
  function* textBlocks(): Iterable<unknown> {
    for (const block of blocks) {
      const record = activityRecord(block)
      const content = record?.type === 'content' ? record.content : record
      const text = activityRecord(content)
      if (text?.type === 'text' && typeof text.text === 'string') {
        hasText = true
        yield text
      }
    }
  }
  const result = readTextBlocks(textBlocks(), ACTIVITY_SOURCE_MAX_BYTES)
  if (hasText) return result
  if (update.rawOutput !== undefined) {
    let output: string
    try {
      output = typeof update.rawOutput === 'string' ? update.rawOutput : JSON.stringify(update.rawOutput) ?? ''
    } catch {
      output = '[unserializable output]'
    }
    return clipActivityText(output)
  }
  return clipActivityText(typeof update.title === 'string' ? update.title : String(update.status ?? ''))
}
