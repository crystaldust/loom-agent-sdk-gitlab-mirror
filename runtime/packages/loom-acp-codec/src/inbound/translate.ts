/**
 * InboundTranslator：ACP v2 session/update → v1 ServerEvent[] + RuntimeEffect[]。
 *
 * spec §7.1 矩阵的实现主体。有状态（消息/工具聚合、turn 计时、config 缓存），
 * 每个 AcpSession 持有一个实例；纯映射表在 lifecycle.ts / errors.ts。
 */
import type { AppServerV1 } from "@loom/host-protocol"
import {
  parseSessionUpdate,
  type AvailableCommand,
  type ContentBlock,
  type ParsedSessionUpdate,
  type PlanEntry,
  type SessionConfigOption,
  triState,
} from "../wire/schemas"
import {
  MessageAggregator,
  ToolCallAggregator,
  contentBlocksText,
  capText,
  type MessageRole,
  type MessageState,
} from "./aggregator"
import { stopReasonToResult, idleUsageToApiUsage } from "./lifecycle"
import { MODE_VALUE_IDS } from "../modeMapping"

type ServerEvent = AppServerV1.ServerEvent

export type RuntimeEffect =
  | { kind: "commandsUpdated"; commands: AvailableCommand[] }
  | { kind: "modeChanged"; mode: string }
  | { kind: "titleChanged"; title: string | null }
  | { kind: "historyReplay"; entry: { role: "user"; text: string; messageId?: string } }

export interface InboundOutput {
  events: ServerEvent[]
  effects: RuntimeEffect[]
}

const EMPTY: InboundOutput = { events: [], effects: [] }

/** TodoWrite 认识的状态集；ACP 侧未知/扩展状态回落 pending */
const KNOWN_PLAN_STATUSES = new Set(["pending", "in_progress", "completed"])

export class InboundTranslator {
  private readonly now: () => number
  private readonly messages = new MessageAggregator()
  private readonly toolCalls = new ToolCallAggregator()
  private turnActive = false
  private turnStartedAt = 0
  private configOptions: SessionConfigOption[] = []
  private currentMode: string | undefined
  private readonly stats = { unknownDropped: 0 }

  constructor(opts?: { now?: () => number }) {
    this.now = opts?.now ?? Date.now
  }

  /** 内部计数器只读快照（AcpSession 在 turn 收尾落日志用；接线见 Task 14） */
  getStats(): { unknownDropped: number } {
    return { ...this.stats }
  }

  /** AcpSession 在发出 session/prompt 时调用（turn 计时起点；state_update running 是兜底起点） */
  markTurnStart(): void {
    this.turnActive = true
    this.turnStartedAt = this.now()
    // tool call 表按 turn 有界：上一 turn 的终态（含 idle 合成的终态）已收口，
    // 新 turn 开始即可清空，为迟到 update 保留的窗口到此结束（spec 见 aggregator.reset）
    this.toolCalls.reset()
  }

  get isTurnActive(): boolean {
    return this.turnActive
  }

  /** 当前 config options 缓存（session/new 响应种子化 + config_option_update 维护） */
  seedConfigOptions(options: SessionConfigOption[] | undefined): RuntimeEffect[] {
    if (!options) return []
    return this.applyConfigOptions(options)
  }

  /** session/update notification 的 params.update 入口 */
  handleSessionUpdate(rawUpdate: unknown): InboundOutput {
    const update = parseSessionUpdate(rawUpdate)
    return this.dispatch(update)
  }

  private dispatch(u: ParsedSessionUpdate): InboundOutput {
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        return this.onChunk("assistant", u.messageId, u.content)
      case "agent_thought_chunk":
        return this.onChunk("thought", u.messageId, u.content)
      case "agent_message":
        return this.onWhole("assistant", u.messageId, u.content)
      case "agent_thought":
        return this.onWhole("thought", u.messageId, u.content)
      case "user_message_chunk":
        return {
          events: [],
          effects: [
            {
              kind: "historyReplay",
              entry: { role: "user", text: capText(contentBlocksText(u.content)), messageId: u.messageId },
            },
          ],
        }
      case "user_message": {
        if (triState(u.content) !== "value") return EMPTY
        return {
          events: [],
          effects: [
            {
              kind: "historyReplay",
              entry: {
                role: "user",
                text: capText(contentBlocksText(u.content as ContentBlock[])),
                messageId: u.messageId,
              },
            },
          ],
        }
      }
      case "state_update":
        return this.onStateUpdate(u.state, u.stopReason, u.usage)
      case "tool_call_update":
        return this.onToolCallUpdate(u)
      case "tool_call_content_chunk": {
        const state = this.toolCalls.appendContentChunk(u.toolCallId, u.content)
        const events: ServerEvent[] = []
        if (!state.emitted) {
          state.emitted = true
          events.push(this.toolUseEvent(state))
        }
        const delta = this.toolCalls.takeProgressDelta(state)
        if (delta) events.push({ type: "tool_progress", toolUseId: state.toolCallId, chunk: delta })
        return { events, effects: [] }
      }
      case "plan_update":
        return this.onPlanUpdate(u.plan)
      case "available_commands_update":
        return { events: [], effects: [{ kind: "commandsUpdated", commands: u.availableCommands }] }
      case "config_option_update":
        return { events: [], effects: this.applyConfigOptions(u.configOptions) }
      case "session_info_update": {
        const t = triState(u.title)
        if (t === "absent") return EMPTY
        return {
          events: [],
          effects: [{ kind: "titleChanged", title: t === "null" ? null : (u.title as string) }],
        }
      }
      case "usage_update": {
        const data: Record<string, unknown> = { current: u.used, threshold: u.size }
        if (u.cost && typeof u.cost.amount === "number") data.costUsd = u.cost.amount
        return { events: [{ type: "token_usage", data }], effects: [] }
      }
      case "__unknown__":
        this.stats.unknownDropped++
        return EMPTY
    }
  }

  // ─── 消息 ──────────────────────────────────────────────────────

  private onChunk(
    role: MessageRole,
    rawMessageId: string | undefined,
    content: ContentBlock[],
  ): InboundOutput {
    const text = contentBlocksText(content)
    if (!text) return EMPTY
    const messageId = this.messages.resolveMessageId(role, rawMessageId)
    const { state, toFinalize } = this.messages.appendChunk(role, messageId, text)
    const events: ServerEvent[] = []
    if (toFinalize) events.push(this.terminalEvent(toFinalize))
    events.push({
      type: role === "assistant" ? "partial_assistant_text" : "partial_assistant_thinking",
      messageId,
      blockIndex: 0,
      delta: text,
      accumulated: state.accumulated,
    })
    return { events, effects: [] }
  }

  private onWhole(
    role: MessageRole,
    messageId: string,
    content: ContentBlock[] | null | undefined,
  ): InboundOutput {
    if (content === undefined) {
      // 三态"省略"= content 不变：无内容变化就不重发终态（_meta-only 更新）
      return EMPTY
    }
    const state = this.messages.upsertWhole(role, messageId, content)
    return { events: [this.terminalEvent(state)], effects: [] }
  }

  private terminalEvent(state: MessageState): ServerEvent {
    return state.role === "assistant"
      ? { type: "assistant_text", text: state.accumulated, messageId: state.messageId }
      : {
          type: "assistant_thinking",
          text: state.accumulated,
          messageId: state.messageId,
          blockIndex: 0,
        }
  }

  // ─── state_update ─────────────────────────────────────────────

  private onStateUpdate(
    state: string,
    stopReason: string | null | undefined,
    usage: unknown,
  ): InboundOutput {
    switch (state) {
      case "running":
        if (!this.turnActive) this.markTurnStart()
        return EMPTY
      case "requires_action":
        // 等用户动作的信号与 permission_request 流重复（spec §7.1 DROP 行）
        return EMPTY
      case "idle": {
        const events: ServerEvent[] = []
        // 先 flush 未终态化消息，再 result（spec §7.1 idle 行）
        for (const msg of this.messages.flushUnfinalized()) events.push(this.terminalEvent(msg))
        // turn 收尾清空消息聚合表（内存有界；tool call 表保留到下一 turn 开始——迟到 update 命中 finalizedByIdle 守卫，见 onToolCallUpdate）
        this.messages.reset()
        // v1 不变式护栏：tool_result 必达（内核路径由 daemon 保证，ACP 路径服务端漏发终态时由此收敛，卡片不再永久转圈）
        for (const call of this.toolCalls.flushNonTerminal()) {
          call.finalizedByIdle = true
          const cancelled = stopReason === "cancelled"
          events.push({
            type: "tool_result",
            toolUseId: call.toolCallId,
            result: cancelled
              ? "cancelled before completion"
              : `no terminal update from agent (stop_reason=${stopReason ?? "unknown"})`,
            isError: !cancelled,
          })
        }
        const apiUsage = idleUsageToApiUsage(usage as Parameters<typeof idleUsageToApiUsage>[0])
        if (apiUsage) events.push(apiUsage)
        if (this.turnActive) {
          events.push(stopReasonToResult(stopReason, this.now() - this.turnStartedAt))
          this.turnActive = false
        }
        // turn 外 idle（如 load 完成 / 启动静置）不合成 result，防伪终态
        return { events, effects: [] }
      }
      default:
        this.stats.unknownDropped++
        return EMPTY
    }
  }

  // ─── tool call ────────────────────────────────────────────────

  private onToolCallUpdate(u: ParsedSessionUpdate & { sessionUpdate: "tool_call_update" }): InboundOutput {
    const { state, statusChanged } = this.toolCalls.applyUpdate(u)
    const events: ServerEvent[] = []
    if (!state.emitted) {
      state.emitted = true
      events.push(this.toolUseEvent(state))
    }
    const isTerminal = state.status === "completed" || state.status === "failed"
    if (!isTerminal) {
      const delta = this.toolCalls.takeProgressDelta(state)
      if (delta) events.push({ type: "tool_progress", toolUseId: state.toolCallId, chunk: delta })
    } else if (statusChanged && state.resultStatus !== state.status && !state.finalizedByIdle) {
      state.resultStatus = state.status
      const rendered = this.toolCalls.renderedTextOf(state)
      const fallback =
        state.rawOutput !== undefined ? capText(safeStringify(state.rawOutput)) : ""
      events.push({
        type: "tool_result",
        toolUseId: state.toolCallId,
        result: rendered || fallback,
        isError: state.status === "failed",
      })
    }
    return { events, effects: [] }
  }

  private toolUseEvent(state: {
    toolCallId: string
    name: string
    rawInput?: unknown
    title?: string
    kind?: string
    locations?: { path: string; line?: number | null }[]
    content?: { type: string; path?: string; oldText?: string | null; newText?: string }[]
  }): ServerEvent {
    const input =
      typeof state.rawInput === "object" && state.rawInput !== null && !Array.isArray(state.rawInput)
        ? (state.rawInput as Record<string, unknown>)
        : state.rawInput !== undefined
          ? { value: state.rawInput }
          : {}
    // ACP 富展示透传（spec §4 子方案 b2）：首见快照（后到的 diff/locations 不回填重发，DEGRADED 记录在案）
    const presentation: Record<string, unknown> = {}
    if (state.title) presentation.title = state.title
    if (state.kind) presentation.kind = state.kind
    if (state.locations && state.locations.length > 0) presentation.locations = state.locations
    const diff = state.content?.find((c) => c.type === "diff")
    if (diff && typeof diff.path === "string" && typeof diff.newText === "string") {
      presentation.diff = { path: diff.path, oldText: diff.oldText ?? null, newText: diff.newText }
    }
    return {
      type: "tool_use",
      toolUseId: state.toolCallId,
      name: state.name,
      input,
      ...(Object.keys(presentation).length > 0 ? { presentation } : {}),
    }
  }

  // ─── plan / config ────────────────────────────────────────────

  private onPlanUpdate(plan: {
    type: string
    planId?: string
    entries?: PlanEntry[]
  }): InboundOutput {
    const toolUseId = `acp-plan-${plan.planId ?? "default"}`
    if (plan.type === "items" && Array.isArray(plan.entries)) {
      // items → TodoWrite 形状（webview 现有 TodoWrite 卡零改动，spec §7.1 DEGRADED 行）
      const todos = plan.entries.map((e) => ({
        content: e.content,
        status: KNOWN_PLAN_STATUSES.has(e.status) ? e.status : "pending",
        activeForm: e.content,
      }))
      return {
        events: [
          { type: "tool_use", toolUseId, name: "TodoWrite", input: { todos } },
          { type: "tool_result", toolUseId, result: "", isError: false },
        ],
        effects: [],
      }
    }
    // 未知 plan 内容型：通用降级卡
    return {
      events: [
        { type: "tool_use", toolUseId, name: "acp_plan", input: { raw: plan } },
        { type: "tool_result", toolUseId, result: capText(safeStringify(plan)), isError: false },
      ],
      effects: [],
    }
  }

  private applyConfigOptions(options: SessionConfigOption[]): RuntimeEffect[] {
    this.configOptions = options
    const modeOption = options.find((o) => o.category === "mode" && typeof o.currentValue === "string")
    if (!modeOption) return []
    const mapped = MODE_VALUE_IDS[modeOption.currentValue as string]
    if (!mapped || mapped === this.currentMode) return []
    this.currentMode = mapped
    return [{ kind: "modeChanged", mode: mapped }]
  }

  getConfigOptions(): SessionConfigOption[] {
    return this.configOptions
  }

  /** 当前模型名（category=model 的 currentValue，system_init 合成用，spec §7.3 start 行） */
  getModelName(): string | undefined {
    const opt = this.configOptions.find((o) => o.category === "model")
    return typeof opt?.currentValue === "string" ? opt.currentValue : undefined
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}
