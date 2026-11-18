/**
 * 「隧道网关自身故障」（JSON-RPC -32051）这一失败类的共享标记与判定。
 *
 * 触发形态：服务端把上游调用判负，以 `{code:-32051, message:'llm gateway error',
 * data:{reason, message}}` 收口 —— 网关不可达 / 上游超时 / 网关内部错，都是**服务端瞬态故障**，
 * 与本次请求的形状无关。
 *
 * 为什么必须与看门狗 / 截断同处置（2026-08-01 会话 cff8d9c5 卡死 11 分钟）：
 * gateway error 此前落进 claude.ts 的 fallbackCause='other' → 回落非流式，而非流式必须等
 * **完整生成**才有第一个字节。实测同一份上下文、max_tokens=20000：流式首字节 0.29s、19078 帧
 * 持续到达（看门狗每帧重置，529s 也不超时）；非流式 900s 零字节。客户端非流式窗口 330s ⇒
 * 必然超时，且重发仍是非流式，再赔一个 330s —— 回落恰是最坏路径。现场 4 次 gateway error
 * 里 3 次重发流式即恢复（77.0s / 93.6s / 110.1s 触发，81.0s / 96.9s / 118.2s 成功）。
 *
 * ⚠️ 不包含 auth_expired：该 reason 已在 tunnelClient.mapRpcError 转成 401
 * LlmTunnelUpstreamError 走内核既有鉴权失效链路（重新登录），根本到不了这里 —— 重发流式对
 * 过期凭证毫无意义。判定以「是不是 -32051 的 LlmTunnelRpcError」为准，天然把它排除在外。
 */

import { matchesTunnelApiError } from './failureClass.js'
import { LlmTunnelRpcError } from './tunnelClient.js'

/** 服务端网关故障的 JSON-RPC code（spec §6；auth_expired 由 mapRpcError 先行转 401 上游错误） */
export const TUNNEL_GATEWAY_RPC_CODE = -32051

/**
 * SSE error 帧的 error.type 值 —— 机器可读标记。
 *
 * 与 TRUNCATED_STREAM_ERROR_TYPE 同款约束：流式路的错误经 SSE error 帧交给 SDK，SDK 抛
 * APIError 时实例身份已丢、只剩错误体 JSON 折进 message。匹配 type 字段的 JSON 片段稳定，
 * 文案可随时改不影响判定。
 */
export const TUNNEL_GATEWAY_ERROR_TYPE = 'tunnel_gateway_error'

/** 进程内实例判定（tunnelFetch 用：决定 SSE error 帧的 error.type 写哪个值） */
export function isGatewayRpcError(e: unknown): e is LlmTunnelRpcError {
  return e instanceof LlmTunnelRpcError && e.rpcCode === TUNNEL_GATEWAY_RPC_CODE
}

/**
 * SDK 侧回读（claude.ts 用）：三类失败共用同一份实现
 * （failureClass.matchesTunnelApiError，三种包装形态与 SDK 侧脆点的说明都在那里）。
 * ⚠️ 必须保持函数声明形态（不可写成 `export const … = 闭包`），理由见那里的 import 环告诫。
 *
 * ⚠️ 本类特有的前提：那个 `/timed? ?out/i` 脆点对 gateway 不生效，靠的是当前服务端顶层
 * `error.message` 恒为 'llm gateway error'（reason/upstream 文案在 data 里，不进 message），
 * 故走的是 `APIConnectionError({cause})` 分支。这条前提由 tunnelClient.test.ts 的
 * 「-32051 非 auth reason」用例钉住：改 mapRpcError 的 message 模板、或服务端换文案后更新 fixture，
 * 都会先把那条断言打红。**纯服务端改文案而 fixture 未跟进则拦不住**——真出现要按本注释处置。
 */
export function isGatewayApiError(e: unknown): boolean {
  return matchesTunnelApiError(TUNNEL_GATEWAY_ERROR_TYPE, isGatewayRpcError, e)
}
