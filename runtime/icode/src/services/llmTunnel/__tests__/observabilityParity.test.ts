import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  setKernelPayloadCaptureConfig,
  setKernelTraceHook,
  type KernelTraceEvent,
} from '../../../utils/traceableHttp.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'
import { setTunnelLogSinkForTest } from '../tunnelLog.js'

/**
 * 回归护栏：隧道路与 SSE 回退路产出的 LogEvent 类型集合必须等价。
 *
 * 本测试存在的理由 —— 隧道上线后 wrapFetchWithLlmTunnel 命中即合成 Response 返回、从不调用
 * inner，而 kernel trace 挂在 inner（installKernelTrace 换过的 globalThis.fetch）上，于是隧道
 * 生效时每次模型调用在会话日志里整条消失（trace_request / network_detail / stdout kernel_trace
 * 全零），而回退 SSE 反而照旧全采 ——「隧道越健康，日志越空」。任何让隧道路重新绕开采集的改动，
 * 本测试必红。修复设计：docs/specs/2026-07-22-llm-tunnel-observability-design.md
 */
const traces: KernelTraceEvent[] = []
const hook = { onTrace: (ev: KernelTraceEvent) => traces.push(ev) }

const BODY = JSON.stringify({ model: 'm', stream: false, messages: [{ role: 'user', content: 'q' }] })
const URL_ = 'https://api.example/v1/messages'
const INIT = { method: 'POST', body: BODY, headers: { 'x-client-request-id': 'rid-parity' } }

/** 模拟被 wrapFetchWithKernelTrace 包过的 inner（SSE 直连路）：主 trace + payloadOnly 报文各一。 */
const tracedInner = async (): Promise<Response> => {
  const startedAtMs = Date.now()
  const common = {
    traceId: 'sse-trace',
    method: 'POST',
    urlHost: 'api.example',
    urlPath: '/v1/messages',
    statusCode: 200,
    latencyMs: 1,
    attempt: 1,
    startedAtMs,
  }
  hook.onTrace(common)
  hook.onTrace({
    ...common,
    payloadOnly: true,
    payloadCapture: {
      policy: 'debug' as const,
      maxBytes: 8192,
      requestBody: BODY,
      requestHeaders: {},
      responseBody: '{"type":"message"}',
      responseHeaders: {},
    },
  })
  return new Response('{"type":"message"}', { status: 200 })
}

const completion = {
  choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
}

/** trace 事件 → 它最终落盘的 LogEvent 类型（与 emitKernelTrace 的分派规则一致）。 */
function logEventTypes(evs: KernelTraceEvent[]): string[] {
  const out: string[] = []
  for (const ev of evs) {
    if (ev.payloadOnly) out.push('network_detail')
    else {
      out.push('trace_request')
      if (ev.payloadCapture) out.push('network_detail')
    }
  }
  return out.sort()
}

beforeEach(() => {
  traces.length = 0
  setKernelTraceHook(hook)
  setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 })
  setTunnelLogSinkForTest(() => {})
})

afterEach(() => {
  setKernelTraceHook(null)
  setKernelPayloadCaptureConfig(null)
  setTunnelLogSinkForTest(null)
})

describe('隧道路 vs SSE 路 日志能力等价', () => {
  test('同一请求两路产出的 LogEvent 类型集合相同', async () => {
    const viaTunnel = wrapFetchWithLlmTunnel(tracedInner, () => ({
      available: async () => true,
      cacheControlSupported: () => false,
      multimodalSupported: () => 'unknown' as const,
      endpointForTrace: () => 'wss://gw.example.com/acp',
      platformSessionIdForTrace: () => 'psid-parity',
      complete: async () => completion,
    }))
    await viaTunnel(URL_, INIT)
    const tunnelTypes = logEventTypes(traces)

    traces.length = 0
    const viaSse = wrapFetchWithLlmTunnel(tracedInner, () => ({
      available: async () => false, // 隧道不可用 → 回退 inner（被 trace 包过的那层）
      cacheControlSupported: () => false,
      multimodalSupported: () => 'unknown' as const,
      complete: async () => completion,
    }))
    await viaSse(URL_, INIT)
    const sseTypes = logEventTypes(traces)

    expect(tunnelTypes).toEqual(['network_detail', 'trace_request'])
    expect(tunnelTypes).toEqual(sseTypes)
  })
})
