/**
 * 「流已出内容、但从未收到终结标记」这一失败类的共享标记与错误类型。
 *
 * 触发形态：服务端把上游 SSE 干净关掉（RPC 以正常 result 收口），却既没转发 finish_reason
 * 也没转发 [DONE] / usage —— 上游生成被截断，而服务端把它当成功处理了。客户端若按 OpenAI
 * 方言的宽容默认（缺失即 stop）把它归成 end_turn，就会把「半截回答」洗成「模型自己讲完了」，
 * 内核据此正常结束 turn，全链无一处报错（2026-07-30 loom-test 事故形态）。
 *
 * 与看门狗触发的「服务端半途停推」是同一失败类，只是触发点不同（干净关流 vs 空闲超时），
 * 故恢复路径共用 shouldRetryStreamAfterWatchdog 的流式重发预算，不回落非流式
 * （见 streamGuards.ts 该函数注释：非流式要等完整生成才有首字节）。
 */

import { matchesTunnelApiError } from './failureClass.js'

/**
 * SSE error 帧的 error.type 值 —— 机器可读标记。
 *
 * 走 type 字段而非 message 散文：流式路的错误经 SSE error 帧交给 SDK，SDK 抛 APIError 时
 * 实例身份已丢、只剩错误体 JSON 折进 message（与 withRetry.is529Error 对 overloaded_error
 * 的处置同款约束）。匹配 type 字段的 JSON 片段稳定，文案可随时改不影响判定。
 */
export const TRUNCATED_STREAM_ERROR_TYPE = 'tunnel_truncated_stream'

/** 隧道两路（流式 stream.ts / 非流式 chunkAccumulator.ts）对「无终结帧」的 fail-closed 出口 */
export class TruncatedStreamError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TruncatedStreamError'
  }
}

/** 进程内实例判定（tunnelFetch 用：决定 SSE error 帧的 error.type 写哪个值） */
export function isTruncatedStreamError(e: unknown): e is TruncatedStreamError {
  return e instanceof TruncatedStreamError
}

/**
 * SDK 侧回读（claude.ts 用）：流式路经 SSE error 帧后实例身份已丢，只能回读 message 里的
 * 标记；非流式路是原样上抛后被 SDK 包一层，故一并查 cause。三类失败共用同一份实现
 * （failureClass.matchesTunnelApiError），判据与 SDK 侧脆点说明都在那里。
 * ⚠️ 必须保持函数声明形态（不可写成 `export const … = 闭包`），理由见那里的 import 环告诫。
 */
export function isTruncatedStreamApiError(e: unknown): boolean {
  return matchesTunnelApiError(TRUNCATED_STREAM_ERROR_TYPE, isTruncatedStreamError, e)
}
