import {
  extractLlmTunnelInternalError,
  LLM_TUNNEL_INTERNAL_ERROR_TYPE,
  LLM_TUNNEL_INTERNAL_NOTICE_MESSAGE,
} from "../llmTunnel/internalError.js"
import {
  extractRoutingGuardError,
  routingGuardSuggestedAction,
} from "../llmTunnel/routingGuardError.js"
import { STREAM_REPETITION_ERROR_MESSAGE } from "./repetitionGuard.js"
import { queueSharedIdentityRevalidation } from '../../authStore/runtimeGuard.js'

export type ErrorNoticePayload = {
  error_code: string
  severity: string
  message: string
  suggested_action?: string
  terminal?: boolean
  diagnostic_id?: string
  retryable?: boolean
}

/**
 * API status → error_notice payload。pilot 仅认 401（登录失效）；
 * 403=已认证无权限，不算登录失效（对齐 isAuthExpiredText 既有语义）。null=不发。
 */
export function buildErrorNotice(status: number | undefined): ErrorNoticePayload | null {
  if (status === 401) {
    return {
      error_code: "auth_expired",
      severity: "critical",
      message: "登录已失效（鉴权返回 401），请重新登录。",
      suggested_action: "relogin",
    }
  }
  return null
}

export type ErrorNoticeFrame = ErrorNoticePayload & {
  type: "system"
  subtype: "error_notice"
}

export const CONTENT_FILTER_MESSAGE = '请求被内容安全策略拦截。请调整请求内容，或新建会话后重试。'

export function contentFilterNotice(): ErrorNoticeFrame {
  return {
    type: 'system',
    subtype: 'error_notice',
    error_code: 'content_filter',
    severity: 'warning',
    message: CONTENT_FILTER_MESSAGE,
    terminal: true,
    retryable: false,
  }
}

export function streamRepetitionNotice(): ErrorNoticeFrame {
  return {
    type: 'system',
    subtype: 'error_notice',
    error_code: 'stream_repetition_loop',
    severity: 'warning',
    message: STREAM_REPETITION_ERROR_MESSAGE,
    suggested_action: 'retry',
    terminal: true,
    retryable: true,
  }
}

/**
 * 隧道静默失效通知（spec 2026-07-31 workspace-id-spawn-race §4.3）。
 *
 * 隧道不可用时内核会静默回落老 SSE 接口 —— 请求照常成功、UI 与正常状态毫无区别，
 * 只在会话日志留一条 `llm_tunnel_disabled`。本帧把它变成用户可见信号。
 *
 * severity 取 warning 而非 critical：功能仍可用（回落路径能正常对话），只是没走隧道，
 * 不该像鉴权失效那样打断用户。宿主按 transient 提示渲染。
 *
 * ⚠️ 「用户显式关掉隧道」的两个 reason（disabled / endpoint missing）不该走这里 ——
 * 那是用户自己的选择，提示等于骚扰。调用方负责豁免，与 tunnelFetch 里兜底开关分支
 * 的判据同源。
 */
export function tunnelUnavailableNotice(reason: string): ErrorNoticeFrame {
  return {
    type: "system",
    subtype: "error_notice",
    error_code: "llm_tunnel_unavailable",
    severity: "warning",
    message: `未能启用 ACP 隧道通道（${reason}），本次会话已回落到兼容模式。`,
    suggested_action: "restart_session",
  }
}

/**
 * ADE 未配置多模态（spec 2026-08-04-multimodal-client-orchestration §7 行为矩阵）。
 *
 * severity=warning 而非 error：图已剥成占位、对话以纯文本继续，功能没断。用户需要知道的是
 * "为什么模型看不见我的图"，不是"出错了" —— 这正是改造前那条静默降级（服务端悄悄把图换成
 * "[图片]" 占位）要暴露出来的东西。
 */
export function multimodalNotConfiguredNotice(serverDetail?: string): ErrorNoticeFrame {
  return {
    type: "system",
    subtype: "error_notice",
    error_code: "multimodal_not_configured",
    severity: "warning",
    // 服务端 -32052 的 detail 是面向用户的中文引导（含"去个人设置改 ADE 配置或联系管理员"），
    // 比客户端本地文案更具体，有就优先用它。
    // 本地兜底文案不承诺"将以纯文本继续"：带图那一轮是以错误收尾的（422 不可重试），
    // 被剔除的是**后续**轮次的图（codex R1 P1）。
    message: serverDetail ?? "当前 ADE 未配置多模态模型，图片无法发送；后续对话会自动剔除图片。",
    suggested_action: "configure_multimodal",
  }
}

/**
 * 阶段一图片解析失败（spec 2026-08-05 §4.3）。
 *
 * 与 not_configured 分开两个 error_code，是因为用户动作完全不同：一个是去配 ADE，一个是重试。
 *
 * severity 取 warning 而非 "error"：webview 的 errorNoticeLevel 只区分 critical(fatal，不自动
 * 消失) 与其余(transient，10s 消失)，声明一个 UI 并不区分的档位只是自欺。也不取 critical ——
 * 「本轮已中止、需要重发」这条持久信息已由时间线里那条 assistant 消息承载，再挂一条不自动消失
 * 的横幅是重复打扰。
 */
export function multimodalParseFailedNotice(): ErrorNoticeFrame {
  return {
    type: "system",
    subtype: "error_notice",
    error_code: "multimodal_parse_failed",
    severity: "warning",
    message: "图片解析失败，本轮已中止；请重试，或移除图片后重新发送。",
    suggested_action: "retry",
  }
}

/**
 * 同一批图**第二次**解析失败：不再中止，改为剥成占位继续（spec §13.6）。
 *
 * 与 parse_failed 分开两个 error_code，因为它们说的是两件相反的事：一条是"本轮没发出去，
 * 你可以重试"，另一条是"已经放弃这批图、对话照常继续"。共用一个 code 还会被
 * notifyMultimodalOnce 的 per-turn 去重吃掉后一条。
 *
 * 刻意不给 suggested_action：重试同一批只会再走一遍已知失败的路，而"换一张图"不是宿主能代劳
 * 的动作（现有 suggested_action 值都对应一个 UI 按钮）。
 */
export function multimodalParseDegradedNotice(): ErrorNoticeFrame {
  return {
    type: "system",
    subtype: "error_notice",
    error_code: "multimodal_parse_degraded",
    severity: "warning",
    message: "这批图片连续两次解析失败，已按「模型看不到图」继续本轮对话；如需模型读图，请换一张或稍后重新发送。",
  }
}

/**
 * LOOM PATCH（2026-08-04）黑名单规则列表的**唯一**展示格式化点：主会话 error_notice、
 * 子代理转述文本、单条拦截 tool_result 三个用户/模型可见面共用（各自内联会在改分隔符/
 * 截断/去重语义时漂移出三种文案）。空串条目丢弃（服务端对缺字段兜底产空串——CR §3.2，
 * 直接内插会渲染出「规则：」空洞）；全空回落「未知规则」，拦截事实仍完整表达。
 */
export function formatBlacklistRules(rules: string[]): string {
  const unique = [...new Set(rules.filter(r => r !== ""))]
  return unique.length > 0 ? unique.join("、") : "未知规则"
}

/**
 * LOOM PATCH（2026-08-04）黑名单全部命中停止通知（spec docs/specs/2026-08-04-blacklist-verdict-
 * passthrough-design §5.5）。severity warning：turn 是被策略停止而非系统故障，不该按 critical
 * 打断式渲染。无 suggested_action——用户改写指令即可继续。只在主会话发（调用方以
 * !toolUseContext.agentId 门控，子代理内命中不弹全局告警——spec §5.4-4）。
 */
export function shellBlacklistBlockedNotice(rules: string[]): ErrorNoticeFrame {
  return {
    type: "system",
    subtype: "error_notice",
    error_code: "shell_blacklist_blocked",
    severity: "warning",
    message: `命中企业命令黑名单（规则：${formatBlacklistRules(rules)}），本轮已停止。可调整指令后继续。`,
  }
}

/** 构造完整 stdout 帧（无 session/uuid——SDK normalizer 不读这两个字段）。 */
export function errorNoticeFrame(status: number | undefined): ErrorNoticeFrame | null {
  const payload = buildErrorNotice(status)
  if (!payload) return null
  return { type: "system", subtype: "error_notice", ...payload }
}

/**
 * 在 API 错误浮现处 yield 一帧 error_notice（若适用）。
 * error 是被捕获/传入的错误对象；从中取 HTTP status。
 * 用鸭子类型取 .status，避免硬依赖 APIError import。
 */
export function* yieldErrorNotice(error: unknown): Generator<ErrorNoticeFrame, void, unknown> {
  const routingGuardError = extractRoutingGuardError(error)
  if (routingGuardError) {
    yield {
      type: "system",
      subtype: "error_notice",
      error_code: routingGuardError.type,
      severity: "warning",
      message: routingGuardError.message,
      suggested_action: routingGuardSuggestedAction(routingGuardError.type),
      terminal: true,
      retryable: routingGuardError.retryable,
    }
    return
  }
  const tunnelInternalError = extractLlmTunnelInternalError(error)
  if (tunnelInternalError) {
    yield {
      type: "system",
      subtype: "error_notice",
      error_code: LLM_TUNNEL_INTERNAL_ERROR_TYPE,
      severity: "critical",
      message: LLM_TUNNEL_INTERNAL_NOTICE_MESSAGE,
      suggested_action: "retry",
      terminal: true,
      ...(tunnelInternalError.diagnosticId
        ? { diagnostic_id: tunnelInternalError.diagnosticId }
        : {}),
    }
    return
  }
  const status =
    error && typeof error === "object" && "status" in error && typeof (error as { status?: unknown }).status === "number"
      ? (error as { status: number }).status
      : undefined
  const frame = errorNoticeFrame(status)
  if (frame) {
    queueSharedIdentityRevalidation()
    yield frame
  }
}
