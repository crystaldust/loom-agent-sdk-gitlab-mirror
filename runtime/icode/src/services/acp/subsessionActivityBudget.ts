import type { SubsessionActivity } from './adeTurnCollector.js'
import { ACTIVITY_SOURCE_MAX_BYTES, boundedActivityInput, clipActivityText, SOURCE_ID_MAX_CHARS } from './activityPayloadBudget.js'

const MAX_ACTIVITIES = 200
const MAX_ACTIVITY_BYTES = 256 * 1024
const RESULT_RESERVE_BYTES = 2 * 1024
const FINAL_TEXT_BYTES = 4 * 1024
const FOOTER_RESERVE_BYTES = FINAL_TEXT_BYTES + 2 * 1024
const UNKNOWN_RESULT = '未观察到工具结果，实际执行状态未知。请核对原调用，勿自动重复执行。'

/** 给已展示工具预留结果和收尾空间；计数和字节预算属于一次子会话。 */
export class SubsessionActivityBudget {
  private readonly maxActivities: number
  private readonly maxBytes: number
  private readonly openTools = new Set<string>()
  private readonly observedTools = new Set<string>()
  private deferredText: Extract<SubsessionActivity, { kind: 'text' }> | undefined
  private finished = false
  private delivered = 0
  private bytes = 0
  private dropped = 0

  constructor(options: { maxActivities?: number; maxBytes?: number } = {}) {
    this.maxActivities = options.maxActivities ?? MAX_ACTIVITIES
    this.maxBytes = options.maxBytes ?? MAX_ACTIVITY_BYTES
    if (this.maxActivities < 4 || this.maxBytes < 8 * 1024) {
      throw new Error('Subsession activity budget requires at least 4 entries and 8 KiB')
    }
  }

  get droppedCount(): number { return this.dropped }
  get emittedCount(): number { return this.delivered }
  get emittedBytes(): number { return this.bytes }

  push(activity: SubsessionActivity): SubsessionActivity[] {
    if (this.finished) return []
    if (activity.kind === 'tool_result') {
      if (!this.openTools.delete(activity.id)) {
        if (!this.observedTools.has(activity.id)) this.dropped++
        return []
      }
      return this.deliver(activity, this.room())
    }
    if (activity.kind === 'tool_use') {
      if (this.observedTools.has(activity.id)) return []
      if (!activity.id || activity.id.length > SOURCE_ID_MAX_CHARS
        || this.delivered + this.openTools.size + 4 > this.maxActivities
        || this.room() < RESULT_RESERVE_BYTES * 2) {
        this.dropped++
        return []
      }
      const delivered = this.deliver(activity, this.room() - RESULT_RESERVE_BYTES)
      if (delivered.length === 0) {
        this.dropped++
        return []
      }
      this.observedTools.add(activity.id)
      this.openTools.add(activity.id)
      return delivered
    }
    if (this.delivered + this.openTools.size + 3 <= this.maxActivities && this.room() >= 512) {
      const delivered = this.deliver(activity, this.room())
      if (delivered.length > 0) {
        if (activity.kind === 'text' && !activity.isOmissionNotice && this.deferredText) {
          this.dropped++
          this.deferredText = undefined
        }
        return delivered
      }
    }
    if (activity.kind === 'text') {
      if (activity.isOmissionNotice) {
        this.dropped++
      } else {
        if (this.deferredText) this.dropped++
        this.deferredText = clipActivity(activity, FINAL_TEXT_BYTES)
      }
    } else {
      this.dropped++
    }
    return []
  }

  /** 幂等收尾。补帧仅表示观察链路没有结果，不宣称远端操作失败。 */
  finish(): SubsessionActivity[] {
    if (this.finished) return []
    this.finished = true
    const output: SubsessionActivity[] = []
    for (const id of this.openTools) {
      this.openTools.delete(id)
      output.push(...this.deliver({ kind: 'tool_result', id, content: UNKNOWN_RESULT, isError: true }, this.room()))
    }
    if (this.dropped > 0) {
      output.push(...this.deliver({ kind: 'text', text: `[已省略 ${this.dropped} 条子会话活动]` }, 1024))
    }
    if (this.deferredText) {
      const final = this.deferredText
      this.deferredText = undefined
      output.push(...this.deliver(final, FINAL_TEXT_BYTES + 512))
    }
    return output
  }

  private room(): number {
    return Math.max(0, this.maxBytes - this.bytes - this.openTools.size * RESULT_RESERVE_BYTES - FOOTER_RESERVE_BYTES)
  }

  private deliver(activity: SubsessionActivity, maxBytes: number): SubsessionActivity[] {
    if (this.delivered >= this.maxActivities) return []
    let sourceBudget = Math.max(0, Math.min(ACTIVITY_SOURCE_MAX_BYTES, maxBytes - 512))
    let output = clipActivity(activity, sourceBudget)
    let bytes = Buffer.byteLength(JSON.stringify(output), 'utf8')
    // JSON 字符串转义及 input/inputPreview 两个字段也计入传输预算。
    while (bytes > maxBytes && sourceBudget > 0) {
      sourceBudget = Math.floor(sourceBudget / 2)
      output = clipActivity(activity, sourceBudget)
      bytes = Buffer.byteLength(JSON.stringify(output), 'utf8')
    }
    if (bytes > maxBytes || this.bytes + bytes > this.maxBytes) return []
    this.bytes += bytes
    this.delivered++
    return [output]
  }
}

function clipActivity<T extends SubsessionActivity>(activity: T, maxBytes: number): T {
  if (activity.kind === 'tool_use') {
    const input = boundedActivityInput(activity.input, maxBytes)
    return { ...activity, ...input, ...mergeTruncation(activity, input.originalBytes) }
  }
  const text = activity.kind === 'tool_result' ? activity.content : activity.text
  const clipped = clipActivityText(text, maxBytes)
  const metadata = mergeTruncation(activity, clipped.bytes < clipped.originalBytes ? clipped.originalBytes : undefined)
  return activity.kind === 'tool_result'
    ? { ...activity, content: clipped.value, ...metadata }
    : { ...activity, text: clipped.value, ...metadata }
}

function mergeTruncation(activity: SubsessionActivity, originalBytes: number | undefined): {
  sourceTruncated?: true
  originalBytes?: number
} {
  return activity.sourceTruncated || originalBytes !== undefined
    ? { sourceTruncated: true, originalBytes: Math.max(activity.originalBytes ?? 0, originalBytes ?? 0) }
    : {}
}
