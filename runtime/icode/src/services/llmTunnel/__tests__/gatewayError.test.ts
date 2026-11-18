import { describe, expect, test } from 'bun:test'
import { APIConnectionError, APIError } from '@anthropic-ai/sdk'
import { Stream } from '@anthropic-ai/sdk/streaming.mjs'
import {
  isGatewayApiError,
  isGatewayRpcError,
  TUNNEL_GATEWAY_ERROR_TYPE,
  TUNNEL_GATEWAY_RPC_CODE,
} from '../gatewayError.js'
import { LlmTunnelRpcError, LlmTunnelUpstreamError } from '../tunnelClient.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'
import { TRUNCATED_STREAM_ERROR_TYPE } from '../truncation.js'

/**
 * 2026-08-01 事故形态（会话 cff8d9c5）：流式请求撞上 `-32051 llm gateway error`，客户端把它
 * 归进 fallbackCause='other' → 回落非流式 → 非流式必须等完整生成才有首字节（该轮 20000
 * output tokens 实测 529s），330s 窗口必然超时，重发仍非流式再赔 330s，turn 白等 11 分钟。
 *
 * 实测同上下文直连对照：stream=true 首字节 0.29s、19078 帧持续到达（看门狗每帧重置，跑多久
 * 都不超时）；stream=false 900s 零字节。故 gateway error 与看门狗 / 截断同属一类处置：重发流式。
 */
describe('gateway error（-32051）判定', () => {
  test('isGatewayRpcError 只认 -32051 的 LlmTunnelRpcError', () => {
    expect(isGatewayRpcError(new LlmTunnelRpcError(TUNNEL_GATEWAY_RPC_CODE, { reason: 'upstream_timeout' }, 'x'))).toBe(true)
    expect(isGatewayRpcError(new LlmTunnelRpcError(-32601, undefined, 'method not found'))).toBe(false)
    expect(isGatewayRpcError(new LlmTunnelRpcError(-32602, undefined, 'invalid params'))).toBe(false)
    expect(isGatewayRpcError(new LlmTunnelRpcError(undefined, undefined, 'no code'))).toBe(false)
    expect(isGatewayRpcError(new Error('[llmTunnel] rpc error -32051: llm gateway error'))).toBe(false)
    expect(isGatewayRpcError(null)).toBe(false)
  })

  test('auth_expired 的 -32051 不受影响：mapRpcError 已转成 401 上游错误，不判为 gateway', () => {
    // 鉴权失效走内核既有 401 链路（重新登录），重发流式对它毫无意义 —— 判定必须放过它
    expect(isGatewayRpcError(new LlmTunnelUpstreamError(401, { error: { message: 'auth expired' } }))).toBe(false)
    expect(isGatewayApiError(new LlmTunnelUpstreamError(401, { error: { message: 'auth expired' } }))).toBe(false)
  })

  test('isGatewayApiError 三种包装形态都认（实例 / cause / message 里的 type 片段）', () => {
    const rpc = new LlmTunnelRpcError(TUNNEL_GATEWAY_RPC_CODE, { reason: 'gateway_unreachable' }, 'boom')
    expect(isGatewayApiError(rpc)).toBe(true)
    // 首帧前失败：tunnelFetch 原样上抛 → SDK 包 APIConnectionError（cause 保真）
    expect(isGatewayApiError(new APIConnectionError({ message: 'Connection error.', cause: rpc }))).toBe(true)
    // 首帧后失败：错误经 SSE error 帧交给 SDK，实例身份已丢，只剩错误体 JSON 折进 message
    expect(isGatewayApiError(new Error(`{"type":"${TUNNEL_GATEWAY_ERROR_TYPE}","message":"llm gateway error"}`))).toBe(true)
  })

  test('isGatewayApiError 不误吞其它失败类（截断 / 普通 api_error）', () => {
    expect(isGatewayApiError(new Error(`{"type":"${TRUNCATED_STREAM_ERROR_TYPE}"}`))).toBe(false)
    expect(isGatewayApiError(new Error('{"type":"api_error","message":"socket closed"}'))).toBe(false)
    expect(isGatewayApiError(undefined)).toBe(false)
  })
})

describe('gateway error 跨 tunnelFetch → SDK 边界保真', () => {
  const makeTunnelFetch = (run: (body: any, o: any) => Promise<any>) =>
    wrapFetchWithLlmTunnel(
      async () => new Response('unused'),
      () =>
        ({
          available: async () => true,
          complete: (body: any, o: any) => run(body, o),
          cacheControlSupported: () => false,
          multimodalSupported: () => 'unknown' as const,
        }) as any,
    )

  const streamReq = () =>
    [
      'https://api.example/v1/messages',
      { method: 'POST', body: JSON.stringify({ model: 'm', stream: true }) },
    ] as const

  test('首帧后 -32051 → SSE error 帧带 gateway type，SDK 抛 APIError 且 isGatewayApiError 认得出', async () => {
    const f = makeTunnelFetch(async (_body, o) => {
      o.onChunk({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: '设计文档第一段' }, finish_reason: null }] })
      throw new LlmTunnelRpcError(TUNNEL_GATEWAY_RPC_CODE, { reason: 'upstream_timeout' }, '[llmTunnel] rpc error -32051: llm gateway error')
    })
    const res = await f(...streamReq())
    expect(res.status).toBe(200)
    const stream = Stream.fromSSEResponse<{ type: string }>(res, new AbortController())
    let thrown: unknown = null
    try {
      for await (const _ of stream) {
        /* consume */
      }
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(APIError)
    expect(isGatewayApiError(thrown)).toBe(true)
  })

  test('首帧前 -32051 → 原样上抛（形态未定不发帧），SDK 包 APIConnectionError 后仍认得出', async () => {
    const f = makeTunnelFetch(async () => {
      throw new LlmTunnelRpcError(TUNNEL_GATEWAY_RPC_CODE, { reason: 'gateway_unreachable' }, '[llmTunnel] rpc error -32051: llm gateway error')
    })
    const thrown = await f(...streamReq()).then(
      () => null,
      (e: unknown) => e,
    )
    expect(isGatewayRpcError(thrown)).toBe(true)
    // SDK fetch 失败路径的真实包装（core/error.js：castToError 后挂 cause）
    expect(isGatewayApiError(new APIConnectionError({ message: 'Connection error.', cause: thrown as Error }))).toBe(true)
  })

  test('首帧后普通连接错误仍是 api_error（不被 gateway 判定扩大化）', async () => {
    const f = makeTunnelFetch(async (_body, o) => {
      o.onChunk({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'He' }, finish_reason: null }] })
      throw new Error('llm tunnel socket closed')
    })
    const text = await (await f(...streamReq())).text()
    expect(text).toContain('"type":"api_error"')
    expect(text).not.toContain(TUNNEL_GATEWAY_ERROR_TYPE)
  })
})
