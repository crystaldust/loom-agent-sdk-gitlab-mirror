import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import type { PermissionResult } from '../../utils/permissions/PermissionResult.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { logForDebugging } from '../../utils/debug.js'
import { createAssistantMessage, createUserMessage, normalizeMessages } from '../../utils/messages.js'
import { ADE_SUBSESSION_TOOL_NAME } from './constants.js'
import { isSubsessionEndpointUsable, normalizeSubsessionCreateMode } from './env.js'
import { runConfiguredSubsession, type ConfiguredSubsessionOptions, __setSocketFactoryForTest, __setTeardownLogForTest, __setTimeoutMsForTest, buildTraceId } from './configuredSubsession.js'
import type { SubsessionActivity } from './acpClient.js'
import type { AdeSubsessionResult, SubsessionRunMeta } from './types.js'

export { ADE_SUBSESSION_TOOL_NAME, __setSocketFactoryForTest, __setTeardownLogForTest, __setTimeoutMsForTest, buildTraceId }

const inputSchema = lazySchema(() =>
  z.strictObject({
    prompt: z.string().min(1).describe('要发给子会话的问题/指令'),
    title: z.string().optional().describe('子会话标题'),
    process_mode: z.string().optional().describe('处理模式，缺省 default'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
const outputSchema = lazySchema(() => z.object({}).loose())
type OutputSchema = ReturnType<typeof outputSchema>

/** 子会话活动 → 内核 Message（子 agent 同款帧形状，spec §5.6）。
 *  经 agent_progress 发出后由 queryHelpers 转带 parent_tool_use_id 的 assistant/user 帧，
 *  SubagentFolder 无感折叠 → subagent_update → webview 嵌套面板。 */
export function activityToMessage(a: SubsessionActivity): unknown {
  const source = a.sourceTruncated
    ? { sourceTruncated: true, ...(a.originalBytes !== undefined ? { originalBytes: a.originalBytes } : {}) }
    : {}
  const msg =
    a.kind === 'thinking'
      ? createAssistantMessage({ content: [{ type: 'thinking', thinking: a.text, signature: '' } as never] })
      : a.kind === 'text'
        ? createAssistantMessage({ content: a.text })
        : a.kind === 'tool_use'
          ? createAssistantMessage({ content: [{ type: 'tool_use', id: a.id, name: a.name, input: a.input ?? {} } as never] })
          : createUserMessage({ content: [{ type: 'tool_result', tool_use_id: a.id, content: a.content, is_error: a.isError }] })
  const message = normalizeMessages([msg])[0]
  if (!message || !Array.isArray(message.message.content)) return message
  const metadata = { ...source, ...(a.kind === 'tool_use' && a.inputPreview !== undefined ? { inputPreview: a.inputPreview } : {}) }
  return { ...message, message: { ...message.message, content: message.message.content.map(block => ({ ...block, ...metadata })) } }
}

/** 把子会话活动转为内核的 agent_progress 帧。 */
export function activityToProgressSink(
  onProgress?: (p: { toolUseID: string; data: Record<string, unknown> }) => void,
): ((activity: SubsessionActivity) => void) | undefined {
  if (!onProgress) return undefined
  let activitySeq = 0
  return activity => {
    try {
      const message = activityToMessage(activity)
      if (!message) return
      onProgress({ toolUseID: `subsession_${++activitySeq}`, data: { type: 'agent_progress', message } })
    } catch {
      /* 活动可视化失败不坏主流程 */
    }
  }
}

/** 调用方特化项透传给共享 runner。 */
export type OrchestrateOptions = Pick<ConfiguredSubsessionOptions, 'extraPromptBlocks' | 'deleteOnClose' | 'caller'>

export async function orchestrate(
  input: { prompt: string; title?: string; process_mode?: string },
  signal: AbortSignal,
  onProgress?: (p: { toolUseID: string; data: Record<string, unknown> }) => void,
  options?: OrchestrateOptions,
): Promise<{ result: AdeSubsessionResult; meta: SubsessionRunMeta }> {
  return runConfiguredSubsession(input, signal, { ...options, onActivity: activityToProgressSink(onProgress) })
}

export const AdeSubsessionTool = buildTool({
  name: ADE_SUBSESSION_TOOL_NAME,
  searchHint: 'create a server-side subsession via ACP and ask it a question',
  maxResultSizeChars: Infinity, // 自管预算（BUDGET_CHARS），禁用内核隐式落盘
  shouldDefer: true,
  async description() {
    return '创建服务端子会话（ACP）并提问；仅在技能明确指示需要时调用，普通任务不调用。'
  },
  userFacingName() {
    return 'Subsession'
  },
  isEnabled() {
    // 与 readSubsessionEnv 同一把尺（非空 + scheme 允许）：否则 http 部署派生的 ws:// 会让
    // 工具可见却恒返回 ENDPOINT_SCHEME_REASON
    return isSubsessionEndpointUsable()
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  toAutoClassifierInput(input) {
    return input.prompt
  },
  // 远端访问必须过权限门：buildTool 默认 checkPermissions=allow 会让 default/ask 模式
  // 不弹审批直接建服务端子会话；显式 passthrough → 权限链收敛为 ask（bypass 模式与
  // allow 规则照常放行），对齐 WebSearchTool 的远端只读工具基线。
  async checkPermissions(): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: `${ADE_SUBSESSION_TOOL_NAME} requires permission.`,
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: ADE_SUBSESSION_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    return '创建服务端子会话（ACP）并提问。仅在技能明确指示需要服务端子会话时调用。'
  },
  // call 是普通 async 函数，返回 Promise<ToolResult>（{ data }），非 generator（Tool.ts:379 签名）
  async call(input, context, _canUseTool, _parentMessage, onProgress) {
    const start = Date.now()
    const { result: res, meta } = await orchestrate(input, context.abortController.signal, onProgress)
    // 日志只记 metadata（不记正文）
    logForDebugging(
      `[ade_subsession] mode=${normalizeSubsessionCreateMode(process.env.LOOM_SUBSESSION_CREATE_MODE)} ms=${Date.now() - start} len=${res.content.length} truncated=${res.truncated} error=${res.error?.code ?? 'none'} tphase=${meta.timeoutPhase ?? '-'} frames=${meta.updateFrames} idleResets=${meta.idleResets} hb=${meta.heartbeatsSent} unknown=${meta.unknownUpdates} actDropped=${meta.activityDropped} foreign=${meta.foreignFrames} close=${meta.closeOutcome ?? '-'} del=${meta.deleteOutcome ?? '-'} trace=${meta.traceId ?? '-'}`,
    )
    return { data: res }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return { tool_use_id: toolUseID, type: 'tool_result', content: JSON.stringify(output), ...(output.error ? { is_error: true } : {}) }
  },
} satisfies ToolDef<InputSchema, AdeSubsessionResult>)
