import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import type { PermissionResult } from '../../utils/permissions/PermissionResult.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { logForDebugging } from '../../utils/debug.js'
// ⚠️ 复用子会话的两条建会话路（REST httpCreate / ACP acpClient），所以**知识库查询会话也落
// session_type=A2A(2)**（口径一致：都是 agent 自建、非用户直接发起）。按 session_type 统计
// 「子会话数量」时它包含 KB 会话 —— 取值口径见 services/loomSessionType.ts。
import { activityToProgressSink } from '../AdeSubsessionTool/AdeSubsessionTool.js'
import { runConfiguredSubsession } from '../AdeSubsessionTool/configuredSubsession.js'
import { isSubsessionEndpointUsable } from '../AdeSubsessionTool/env.js'
import type { SubsessionRunMeta } from '../AdeSubsessionTool/types.js'
import { ASK_KNOWLEDGE_BASE_TOOL_NAME } from './constants.js'
import { buildKnowledgeQueryPrompt } from './queryPrompt.js'
import { KNOWLEDGE_MANAGEMENT_SKILL_NAME, buildSkillResourceLink } from './skillLink.js'

export { ASK_KNOWLEDGE_BASE_TOOL_NAME }

/** v1 返回扁平检索证据文本（content）。
 *  链路复用子会话（2026-07-07 对照 adeworker feat/acp_lqs 收敛）：同一 ACP connect 端点 +
 *  配置化建会话 runner（默认 session/new，显式 http 时 REST 预建）；知识库发送固定检索提示
 *  和 skill resource_link（skill:knowledge-management），服务端把引用拼成 <use_skill> 标记
 *  由 agent 按技能规则处理。独立 LOOM_RAG_ENDPOINT 已退役。 */
export type AskKnowledgeBaseErrorCode = 'unavailable' | 'timeout' | 'protocol_error' | 'backend_error' | 'cancelled' | 'empty'

export interface AskKnowledgeBaseResult {
  query: string
  /** 检索证据正文（预算截断后）；由当前模型阅读综合，不是服务端答案 */
  content: string
  truncated: boolean
  error?: { code: AskKnowledgeBaseErrorCode; message: string; retryable: boolean }
}

const inputSchema = lazySchema(() =>
  z.strictObject({
    query: z.string().min(1).describe('知识库检索问题（用户问题原文或其检索式改写）'),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>
const outputSchema = lazySchema(() => z.object({}).loose())
type OutputSchema = ReturnType<typeof outputSchema>

export async function orchestrate(
  input: { query: string },
  signal: AbortSignal,
  onProgress?: (p: { toolUseID: string; data: Record<string, unknown> }) => void,
): Promise<{ result: AskKnowledgeBaseResult; meta: SubsessionRunMeta }> {
  // 复用子会话全链（env 门控 / ACP 或显式 REST 建会话 / 方言终态 / 预算截断都在链内），
  // 发送固定检索提示与 skill resource_link 双 block 载荷；不新增能力协商或 user_scenario。
  // deleteOnClose：知识库是一问一会话，服务端记录对用户无价值 —— 收尾 close 后显式 delete 回收
  // （服务端 close 只 _handle_cancel 取消任务、不删会话，spec 2026-07-09）
  const { result, meta } = await runConfiguredSubsession(
    { prompt: buildKnowledgeQueryPrompt(input.query), title: '知识库检索' },
    signal,
    {
      onActivity: activityToProgressSink(onProgress),
      extraPromptBlocks: [buildSkillResourceLink(KNOWLEDGE_MANAGEMENT_SKILL_NAME)],
      deleteOnClose: true,
      caller: ASK_KNOWLEDGE_BASE_TOOL_NAME,
    },
  )
  const mapped: AskKnowledgeBaseResult = { query: input.query, content: result.content, truncated: result.truncated, error: result.error }
  // 空命中显式化（基线 spec §5.2）：正常收口但零证据 → empty，模型不得声称查到依据
  if (!mapped.error && mapped.content.trim() === '') {
    mapped.error = { code: 'empty', message: 'knowledge base returned no evidence', retryable: false }
  }
  return { result: mapped, meta }
}

export const AskKnowledgeBaseTool = buildTool({
  name: ASK_KNOWLEDGE_BASE_TOOL_NAME,
  searchHint: 'search the private knowledge base for internal or enterprise context',
  maxResultSizeChars: Infinity, // 预算由子会话链自管（BUDGET_CHARS），禁用内核隐式落盘（知识内容默认不落盘红线）
  // 恒 false（codex R1 P1，spec 2026-08-04 §2.1 修订）：本工具被「每个新问题先调一次」的
  // 指令点名，而 defer 意味着首个请求里没有它的 schema —— 模型只能先花一轮 ToolSearch 加载，
  // 「首个工具调用为 ask_knowledge_base」直接不可达。tool search 并非只在运维显式
  // ENABLE_TOOL_SEARCH 时才开：proxy 启发式禁用只覆盖「provider=firstParty 且 base_url 非
  // 一方 host」，Bedrock / Vertex / Foundry 部署不进该分支，默认就是开的。
  // 用恒常量而非 `!isExpertMode()`（tiering spec 的老写法）：默认模式下工具本就不可见，
  // 该值无影响，无需读 env —— 也就不会重蹈 exclusive-gating §3.3 指出的「shouldDefer 在
  // import 期求值、isEnabled 逐次读 env」的时机不对称。
  shouldDefer: false,
  async description() {
    // 专家模式 = 默认优先查库（spec 2026-08-04 kb-default-first §3.2，bugs#1318）：
    // 工具只在专家模式可见，故文案无需再分级；「按需调用」的保守措辞已被推翻——
    // 它会让「帮我查一下 X 测试用例」这类问题被判为本地文件检索而绕开知识库。
    return '查询企业/个人知识库（专家模式）。专家模式已开启——用户提出新问题时都应先调用本工具检索知识库，再结合检索证据作答；后台任务（压缩对话 / 提取记忆 / 提示词建议 / 禁用工具的 side question）不调用。'
  },
  userFacingName() {
    return 'Knowledge Base'
  },
  isEnabled() {
    // 合取门控（spec 2026-07-09 expert-mode-kb-exclusive-gating §3.1）：
    // ① 专家模式才有知识库 —— 默认模式下工具不可见，模型无从发起任何 adeworker KB 调用（产品硬需求）；
    // ② endpoint 可用（未登录 / subsessionEnabled=false / 宿主未接线时为空；http 部署派生出的
    //    ws:// 也不算可用）—— 专家模式也不暴露一调用就 unavailable 的死工具。
    if (process.env.LOOM_EXPERT_MODE !== '1') return false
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
    return input.query
  },
  // 私有知识库是远端访问，必须过权限门：buildTool 默认 checkPermissions=allow 会让
  // default/ask 模式不弹审批直接查库；显式 passthrough → 权限链收敛为 ask（bypass 模式
  // 与 allow 规则照常放行），对齐 WebSearchTool 的远端只读工具基线。
  async checkPermissions(): Promise<PermissionResult> {
    return {
      behavior: 'passthrough',
      message: `${ASK_KNOWLEDGE_BASE_TOOL_NAME} requires permission.`,
      suggestions: [
        {
          type: 'addRules',
          rules: [{ toolName: ASK_KNOWLEDGE_BASE_TOOL_NAME }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ],
    }
  },
  async prompt() {
    // 首行是工具介绍，其后 5 行逐条对齐 spec 2026-08-04 §3.2 的 5 条要点；
    // 末两条（失败明示 / 只返回证据）是 2026-06-25 基线红线，历次改版不动。
    return [
      '查询企业/个人知识库并返回检索证据（专家模式工具）。',
      '用户在对话中提出新问题 / 交待新任务时，默认先调用一次本工具（query 用用户问题原文或其检索式改写），再结合检索证据作答。',
      // codex R3：工具 schema 与 system prompt 一样被后台 fork 继承，豁免必须两处同步。
      // compact fork 是 maxTurns:1 —— 那一轮若花在必被拒的 KB 调用上，摘要直接失败降级。
      '你在执行后台任务而非回答用户时一律不要调用：压缩 / 总结对话、提取记忆、生成或预测提示词建议、以及工具被禁用的 side question。',
      '不要因为问题看起来像本地代码 / 文件检索就跳过：团队的测试用例、规范、方案文档常只存在于知识库，当前 workspace 里搜不到。',
      '纯续行 / 确认类消息（"继续"、"ok"）与同一问题的后续工具回合不重复查。',
      '检索失败或无命中时继续正常作答，但必须明确说明未获得知识库依据，不得伪装查到。',
      '工具只返回检索证据（不是答案）：你必须自行阅读并综合作答。',
    ].join('\n')
  },
  async call(input, context, _canUseTool, _parentMessage, onProgress) {
    const start = Date.now()
    const { result: res, meta } = await orchestrate(input, context.abortController.signal, onProgress)
    // 日志只记 metadata（不记检索内容原文，知识内容低敏红线）
    logForDebugging(
      `[ask_knowledge_base] ms=${Date.now() - start} len=${res.content.length} truncated=${res.truncated} error=${res.error?.code ?? 'none'} tphase=${meta.timeoutPhase ?? '-'} frames=${meta.updateFrames} idleResets=${meta.idleResets} hb=${meta.heartbeatsSent} unknown=${meta.unknownUpdates} foreign=${meta.foreignFrames} close=${meta.closeOutcome ?? '-'} del=${meta.deleteOutcome ?? '-'} trace=${meta.traceId ?? '-'}`,
    )
    return { data: res }
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return { tool_use_id: toolUseID, type: 'tool_result', content: JSON.stringify(output), ...(output.error ? { is_error: true } : {}) }
  },
} satisfies ToolDef<InputSchema, AskKnowledgeBaseResult>)
