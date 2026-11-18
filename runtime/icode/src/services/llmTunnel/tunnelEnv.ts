import { getSessionId } from '../../bootstrap/state.js'
import { ENDPOINT_SCHEME_REASON, isEndpointAllowed, parseBearer, readAcpIdentity } from '../../tools/AdeSubsessionTool/env.js'
import type { SubsessionEnv } from '../../tools/AdeSubsessionTool/types.js'

export interface LlmTunnelEnv {
  endpoint: string
  bearer: string
  /** icode 会话 id（仅日志观测）；帧内 sessionId 用平台会话 id（connect 时经 session/new 建，alignment T3 改版） */
  sessionId: string
  workspaceId: string
  /** ADE 资源归属（仅 _meta 观测分组，best-effort；session/new 不依赖） */
  adeResourceId: string
  /** session/new 入参身份（workspace_id 必填校验在上层 gate；其余 best-effort），与 subsession env 同源 */
  identity: SubsessionEnv['identity']
  requireAutoModelRouting?: boolean
  modelRoutingRevision?: string
}

/** Loom 宿主强制 ACP；未设置时保留独立内核的 HTTP/SSE 实现。 */
export function isLlmTunnelRequired(): boolean {
  return process.env.LOOM_LLM_TUNNEL_REQUIRED === '1'
}

/**
 * REQUIRED 优先于旧降级开关，缺配置同样失败，不启用保留的 SSE 路径。
 *
 * 语义：`LOOM_LLM_TUNNEL_FALLBACK === '0'` = 隧道不可用时**不**回退 SSE，直接以可解释错误中止本次请求。
 * 联调 / 测试用 —— 静默回退让「隧道压根没生效」与「隧道正常工作」表现完全一致。
 *
 * 未要求 ACP 的独立内核继续读取 LOOM_LLM_TUNNEL_FALLBACK，保留原 SSE 降级能力。
 *
 * 每次读 env 而不缓存：与 readLlmTunnelEnv 的池级缓存不同，本值只在回退分支上被读到（低频），
 * 且测试改 env 后无需重置单例。
 */
export function isLlmTunnelFallbackDisabled(): boolean {
  return isLlmTunnelRequired() || process.env.LOOM_LLM_TUNNEL_FALLBACK === '0'
}

export function requireAutoModelRouting(): boolean {
  return process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING === '1'
}

export function modelRoutingRevision(): string | undefined {
  return process.env.LOOM_MODEL_ROUTING_REVISION?.trim() || undefined
}

/**
 * 「无终结帧」闸门是否被关闭（逃生口）。
 *
 * 语义：`LOOM_LLM_TUNNEL_ALLOW_TRUNCATED === '1'` = 流已出内容但没收到 finish_reason 时，
 * 退回本闸门之前的行为（按 OpenAI 方言宽容默认归 end_turn）而不是 fail-closed 报错。
 *
 * 存在理由：判据「服务端必发终结帧」来自当前 adeworker 实现（\_do\_stream 恒 yield final_chunk），
 * 不是 OpenAI 方言的强制约定。若某个网关版本合法地不发终结帧，硬闸会让该用户**每条消息**都失败，
 * 且只能等新 binary 发版才能解封 —— 逃生口把「等发版」降级成「改一个 env」。与
 * LOOM_LLM_TUNNEL_FALLBACK 同款定位：联调 / 应急用，不是产品配置。
 *
 * ⚠️ 开启后隧道退回**静默截断**：半截回答会被当成模型正常收尾，无任何报错。故降级路径必须落
 * llm_tunnel_truncated_stream 观测日志（tunnelFetch 负责），否则等于把根因重新藏起来。
 *
 * 每次读 env 不缓存：只在流收尾这一处低频路径被读到，且测试改 env 后无需重置单例
 * （与 isLlmTunnelFallbackDisabled 同口径）。
 */
export function isTruncationGateDisabled(): boolean {
  return process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED === '1'
}

/** 两路状态机的构造入参（一处求值，流式 / 非流式同口径，防两路逃生口语义漂移） */
export function truncationGateOptions(): { allowMissingFinishReason: boolean } {
  return { allowMissingFinishReason: isTruncationGateDisabled() }
}

/**
 * 「用户显式关掉了隧道」的两个配置门 reason —— 语义等同 llmTunnelEnabled=false。
 *
 * 提成常量而非在消费点写字面量：tunnelFetch 的兜底开关豁免要靠它们判别，改文案时若两边不同步，
 * 后果是关掉兜底的用户在「隧道本就没配」的正常状态下每条消息硬失败（客户端不可用）。
 * 导出常量让这条耦合显式、可被重命名跟踪。
 */
export const TUNNEL_DISABLED_REASON = 'disabled'
export const TUNNEL_ENDPOINT_MISSING_REASON = 'endpoint missing'

/**
 * 兜底闸门（LOOM_LLM_TUNNEL_FALLBACK=0）的豁免判据：这些 reason 下**不**硬失败，照常回落 SSE。
 *
 * 只豁免「用户显式关掉了隧道」这两条 —— 一边禁隧道一边禁兜底 = 客户端不可用。
 *
 * ⚠️ ENDPOINT_SCHEME_REASON **不在**豁免里，这是评审后回退的一个决定。它一度被加进来，理由是
 * 「http 私有化部署 + 关兜底会每条消息硬失败」（improvement#43 第 5 条）；但那条风险的根因已由
 * isEndpointAllowed 的同源放行消掉 —— http 部署根本不再产生这个 reason。剩下还能走到它的只有
 * 真配置错误：https 部署把 endpoint 误配成 ws、ws 指向别的 host、loom-cli 手工 export endpoint
 * 却没带 LOOM_SERVER_URL。这些恰恰是关兜底的用户想看见的东西，豁免掉等于把开关的唯一职责废掉。
 * 与 notifyTunnelUnavailableOnce 对该 reason「要提示」的取向现在也一致了。
 *
 * 收成谓词而不是让消费点枚举字面量：判据只此一处，改豁免范围不用去 tunnelFetch 找散落的比较。
 *
 * 函数声明而非箭头常量：本目录处在多条 import 环里，见 failureClass.ts 顶部的 TDZ 说明。
 */
export function isFallbackGateExempt(reason: string | undefined): boolean {
  if (isLlmTunnelRequired() || requireAutoModelRouting()) return false
  return reason === TUNNEL_DISABLED_REASON || reason === TUNNEL_ENDPOINT_MISSING_REASON
}

/** LLM 隧道配置门（spec §2/§10 + alignment T3 改版）：endpoint 缺失 / DISABLE=1 / scheme 不被 isEndpointAllowed 放行则不启用；
 *  建会话走同连接内 session/new，硬依赖收敛为 bearer（wss 网关鉴权）+ workspace_id（session/new 必填），
 *  任缺即配置不完整，不启用（回退现状 SSE）。 */
export function readLlmTunnelEnv(): { ok: true; env: LlmTunnelEnv } | { ok: false; reason: string } {
  if (process.env.LOOM_LLM_TUNNEL_DISABLE === '1') return { ok: false, reason: TUNNEL_DISABLED_REASON }
  const endpoint = (process.env.LOOM_LLM_TUNNEL_ENDPOINT ?? '').trim()
  if (!endpoint) return { ok: false, reason: TUNNEL_ENDPOINT_MISSING_REASON }
  if (!isEndpointAllowed(endpoint)) return { ok: false, reason: ENDPOINT_SCHEME_REASON }
  const bearer = parseBearer(process.env.LOOM_API_CUSTOM_HEADERS)
  if (!bearer) return { ok: false, reason: 'bearer missing (wss auth required)' }
  const workspaceId = (process.env.LOOM_WORKSPACE_ID ?? '').trim()
  if (!workspaceId) return { ok: false, reason: 'LOOM_WORKSPACE_ID missing (session/new required)' }
  return {
    ok: true,
    env: {
      endpoint,
      bearer,
      sessionId: getSessionId(),
      workspaceId,
      adeResourceId: (process.env.LOOM_ADE_RESOURCE_ID ?? '').trim(),
      identity: readAcpIdentity(workspaceId),
      requireAutoModelRouting: requireAutoModelRouting(),
      modelRoutingRevision: modelRoutingRevision(),
    },
  }
}
