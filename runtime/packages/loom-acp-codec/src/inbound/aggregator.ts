/**
 * 入站聚合器状态：消息（keyed by messageId）与 tool call（keyed by toolCallId）。
 *
 * v2 语义（spec §6/§7.1）：
 * - chunk = append；整条 upsert 的 content = 整体替换（含此前 chunk 累积）；null = 清空
 * - tool_call_update 是唯一 upsert，「首见即创建」；patch 字段三态合并；集合字段整体替换
 * - tool_call_content_chunk = append 单个 content
 */
import {
  triState,
  type ContentBlock,
  type ToolCallContent,
  type ToolCallLocation,
  type ToolCallUpdate,
  parseToolCallContent,
} from "../wire/schemas"

/**
 * 工具结果 / 消息文本的软上限（大结果预算化 fail-safe；内核路径由 kernel 自身兜，ACP 路径在 codec 兜）。
 * 口径是 UTF-16 码元数（`string.length` / `slice` 的度量单位），不是字节——CJK 文本下
 * 64K 码元 ≈ 192KB UTF-8，命名曾误用 BYTES 与实际截断口径不符，已更名对齐。
 */
export const TEXT_BUDGET_CHARS = 64 * 1024
const TRUNCATION_MARKER = "\n[truncated by acp-codec budget]"

export function capText(text: string): string {
  if (text.length <= TEXT_BUDGET_CHARS) return text
  return text.slice(0, TEXT_BUDGET_CHARS) + TRUNCATION_MARKER
}

/** ContentBlock → 纯文本视图（v1 assistant_text 为纯文本，非 text 块降级为占位符，spec §7.1 DEGRADED 行） */
export function contentBlockText(block: ContentBlock): string {
  switch (block.type) {
    case "text":
      return (block as { text: string }).text
    case "image":
      return `[image:${(block as { mimeType?: string }).mimeType || "unknown"}]`
    case "audio":
      return "[audio]"
    case "resource_link": {
      const b = block as { uri: string; name?: string }
      return `[resource: ${b.name || b.uri}]`
    }
    case "resource":
      return "[resource]"
    default:
      return ""
  }
}

export function contentBlocksText(blocks: ContentBlock[]): string {
  return blocks.map(contentBlockText).join("")
}

// ─── 消息聚合 ────────────────────────────────────────────────────

export type MessageRole = "assistant" | "thought"

export interface MessageState {
  messageId: string
  role: MessageRole
  accumulated: string
  /** 已发过终态（整条 upsert 或 idle flush）；后续 chunk 会重新置 false，idle 再补终态 */
  finalized: boolean
}

export class MessageAggregator {
  private readonly messages = new Map<string, MessageState>()
  private currentIdByRole = new Map<MessageRole, string>()

  /**
   * 内部 Map 键。ACP v2 允许 agent_thought 与 agent_message 共用同一 messageId
   * （spec §6/§7.1），裸 messageId 作键会让后写 role 覆盖前者（thinking 串进正文或反之）。
   * MessageState.messageId 对外仍保持裸 id，事件字段不受影响。
   */
  private key(role: MessageRole, messageId: string): string {
    return `${role}:${messageId}`
  }

  /** chunk 缺 messageId 时的合成 id（规范必填，宽进兜底：沿用该 role 当前消息，否则固定 noid 桶） */
  resolveMessageId(role: MessageRole, messageId: string | undefined): string {
    if (messageId !== undefined) return messageId
    return this.currentIdByRole.get(role) ?? `acp-${role}-noid`
  }

  private getOrCreate(role: MessageRole, messageId: string): MessageState {
    const k = this.key(role, messageId)
    let state = this.messages.get(k)
    if (!state) {
      state = { messageId, role, accumulated: "", finalized: false }
      this.messages.set(k, state)
    }
    return state
  }

  /**
   * append 一个 chunk。返回：本消息状态 + 若切换了 messageId、且前一条未终态化，给出需要 flush 的前一条。
   */
  appendChunk(
    role: MessageRole,
    messageId: string,
    text: string,
  ): { state: MessageState; toFinalize: MessageState | null } {
    let toFinalize: MessageState | null = null
    const currentId = this.currentIdByRole.get(role)
    if (currentId !== undefined && currentId !== messageId) {
      const prev = this.messages.get(this.key(role, currentId))
      if (prev && !prev.finalized) {
        prev.finalized = true
        toFinalize = prev
      }
    }
    this.currentIdByRole.set(role, messageId)
    const state = this.getOrCreate(role, messageId)
    state.accumulated = capText(state.accumulated + text)
    state.finalized = false
    return { state, toFinalize }
  }

  /** 整条 upsert：content 数组=整体替换，null=清空。返回终态化后的状态。 */
  upsertWhole(role: MessageRole, messageId: string, content: ContentBlock[] | null): MessageState {
    const state = this.getOrCreate(role, messageId)
    this.currentIdByRole.set(role, messageId)
    state.accumulated = content === null ? "" : capText(contentBlocksText(content))
    state.finalized = true
    return state
  }

  /** idle flush：返回所有未终态化的消息并标记终态（spec §7.1 state_update:idle 行） */
  flushUnfinalized(): MessageState[] {
    const out: MessageState[] = []
    for (const state of this.messages.values()) {
      if (!state.finalized && state.accumulated.length > 0) {
        state.finalized = true
        out.push(state)
      }
    }
    return out
  }

  /** turn 收尾清空聚合状态（内存有界：长会话不无限积累消息表）。后续同 id upsert 按新消息处理，replace 语义不受影响。 */
  reset(): void {
    this.messages.clear()
    this.currentIdByRole.clear()
  }
}

// ─── tool call 聚合 ──────────────────────────────────────────────

export interface ToolCallState {
  toolCallId: string
  /** v1 tool_use.name（_meta 扩展工具名 ?? kind 合成名 ?? title ?? "tool"） */
  name: string
  title?: string
  kind?: string
  status: string
  content: ToolCallContent[]
  locations: ToolCallLocation[]
  rawInput?: unknown
  rawOutput?: unknown
  /** tool_use 已发（首见即创建） */
  emitted: boolean
  /** 已发终态 tool_result 的 status（completed/failed），防重复 result */
  resultStatus?: string
  /** 增量渲染游标：已渲染进 renderedText 的 content 前缀长度（chunk 流 O(N) 而非每帧全量重渲染） */
  renderedPartCount: number
  /** 截至游标的渲染文本（tool_progress 增量基线；tool_result 直接复用，免二次全量渲染） */
  renderedText: string
  /** idle 收敛已为此 tool call 合成终态 tool_result（防迟到的真实终态 update 重复 emit，spec 见 translate.ts idle 分支） */
  finalizedByIdle?: boolean
}

/** _meta["aicoda.tech"].toolName 扩展（spec §8 注册表）→ kind 合成名 → title */
export function deriveToolName(update: ToolCallUpdate): string {
  const meta = update._meta as Record<string, unknown> | null | undefined
  const ns = meta?.["aicoda.tech"]
  if (typeof ns === "object" && ns !== null) {
    const toolName = (ns as { toolName?: unknown }).toolName
    if (typeof toolName === "string" && toolName) return toolName
  }
  if (typeof update.kind === "string" && update.kind && update.kind !== "other") {
    return `acp_${update.kind}`
  }
  if (typeof update.title === "string" && update.title) return update.title
  return "acp_tool"
}

function renderToolPart(part: ToolCallContent): string {
  if (part.type === "content") return contentBlockText(part.content)
  if (part.type === "diff") return `[diff] ${part.path}`
  return ""
}

export class ToolCallAggregator {
  private readonly calls = new Map<string, ToolCallState>()

  get(toolCallId: string): ToolCallState | undefined {
    return this.calls.get(toolCallId)
  }

  private getOrCreate(toolCallId: string, name: string): ToolCallState {
    let state = this.calls.get(toolCallId)
    if (!state) {
      state = {
        toolCallId,
        name,
        status: "pending",
        content: [],
        locations: [],
        emitted: false,
        renderedPartCount: 0,
        renderedText: "",
      }
      this.calls.set(toolCallId, state)
    }
    return state
  }

  /**
   * 合并一次 tool_call_update（三态 patch）。返回 { state, created, statusChanged }。
   */
  applyUpdate(update: ToolCallUpdate): {
    state: ToolCallState
    created: boolean
    statusChanged: boolean
  } {
    const created = !this.calls.has(update.toolCallId)
    const state = this.getOrCreate(update.toolCallId, deriveToolName(update))

    const titleTri = triState(update.title)
    if (titleTri === "value") state.title = update.title as string
    else if (titleTri === "null") state.title = undefined
    const kindTri = triState(update.kind)
    if (kindTri === "value") state.kind = update.kind as string
    else if (kindTri === "null") state.kind = undefined

    const prevStatus = state.status
    if (triState(update.status) === "value") state.status = update.status as string

    const contentTri = triState(update.content)
    if (contentTri === "value") {
      // 集合字段整体替换（含此前 content chunk 累积）→ 重置增量渲染游标
      state.content = (update.content as unknown[]).map(parseToolCallContent)
      state.renderedPartCount = 0
      state.renderedText = ""
    } else if (contentTri === "null") {
      state.content = []
      state.renderedPartCount = 0
      state.renderedText = ""
    }
    const locationsTri = triState(update.locations)
    if (locationsTri === "value") state.locations = update.locations as ToolCallLocation[]
    else if (locationsTri === "null") state.locations = []

    // 三态：null=清空（置回 undefined），值=替换，缺席=不变（MaybeUndefined 语义）
    if ("rawInput" in update && update.rawInput !== undefined) {
      state.rawInput = update.rawInput === null ? undefined : update.rawInput
    }
    if ("rawOutput" in update && update.rawOutput !== undefined) {
      state.rawOutput = update.rawOutput === null ? undefined : update.rawOutput
    }

    return { state, created, statusChanged: state.status !== prevStatus }
  }

  appendContentChunk(toolCallId: string, content: ToolCallContent): ToolCallState {
    // content chunk 先于任何 update 到达时合成占位（首见即创建的对偶兜底）
    const state = this.getOrCreate(toolCallId, "acp_tool")
    state.content.push(content)
    return state
  }

  /**
   * 渲染游标之后新增的 content → 文本增量（webview tool_progress.chunk 语义是 append）。
   * 增量式：每个 part 只渲染一次（O(N) 总量），替换/清空由 applyUpdate 重置游标后全量重发
   * （webview 端会重复少量文本，可接受的降级）。达到预算上限后停止产出增量。
   */
  takeProgressDelta(state: ToolCallState): string {
    if (state.renderedText.length >= TEXT_BUDGET_CHARS) {
      state.renderedPartCount = state.content.length
      return ""
    }
    let delta = ""
    for (let i = state.renderedPartCount; i < state.content.length; i++) {
      const piece = renderToolPart(state.content[i])
      if (!piece) continue
      delta += (state.renderedText.length > 0 || delta.length > 0 ? "\n" : "") + piece
    }
    state.renderedPartCount = state.content.length
    if (!delta) return ""
    const before = state.renderedText
    state.renderedText = capText(before + delta)
    return state.renderedText.slice(before.length)
  }

  /** 同步游标后的完整渲染文本（tool_result 用；复用增量产物，免二次全量渲染） */
  renderedTextOf(state: ToolCallState): string {
    this.takeProgressDelta(state)
    return state.renderedText
  }

  /**
   * idle 收敛用：已发 tool_use 但从未收到终态（completed/failed）、且尚未被本方法处理过的 call。
   * v1 不变式护栏——远程 agent 漏发终态时，靠这个兜底避免 webview 工具卡永久转圈。
   */
  flushNonTerminal(): ToolCallState[] {
    const out: ToolCallState[] = []
    for (const state of this.calls.values()) {
      if (
        state.emitted &&
        state.status !== "completed" &&
        state.status !== "failed" &&
        state.resultStatus === undefined &&
        !state.finalizedByIdle
      ) {
        out.push(state)
      }
    }
    return out
  }

  /** turn 收尾清空 tool call 表（按 turn 有界；替换此前「永不清理」——终态后到下一 turn 开始前仍保留迟到 update 的窗口）。 */
  reset(): void {
    this.calls.clear()
  }
}
