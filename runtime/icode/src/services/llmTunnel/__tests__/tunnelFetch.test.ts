import { afterEach, describe, expect, test } from 'bun:test'
import { getStreamTransportActivity } from '../../api/streamTransportActivity.js'
import {
  __setMultimodalSupportForTest,
  markBaseModelImageUnsupported,
  resetMultimodalCapabilityForTest,
} from '../../multimodal/capability.js'
import { isMultimodalNotConfiguredApiError } from '../../multimodal/errorContract.js'
import { takeBlacklistVerdict, clearBlacklistVerdictRegistryForTest } from '../blacklistVerdict.js'
import {
  LLM_TUNNEL_INTERNAL_ERROR_MESSAGE,
  LLM_TUNNEL_INTERNAL_ERROR_TYPE,
} from '../internalError.js'
import { LlmTunnelRpcError, LlmTunnelUnavailable, LlmTunnelUpstreamError } from '../tunnelClient.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'
import { TRUNCATED_STREAM_ERROR_TYPE } from '../truncation.js'
import { MODEL_ROUTING_RPC_CODES } from '../routingGuardError.js'

/** 假 tunnel provider 注入（wrapFetchWithLlmTunnel 第二参数，生产缺省 getSharedLlmTunnelPool） */
function fakeClient(behavior: {
  available?: boolean
  cacheControl?: boolean
  multimodal?: 'supported' | 'unsupported' | 'unknown'
  run?: (body: any, o: { clientRequestId: string; traceId?: string; purpose?: string; onChunk?: (c: any) => void }) => Promise<any>
}) {
  return {
    available: async () => behavior.available ?? true,
    cacheControlSupported: () => behavior.cacheControl ?? false,
    multimodalSupported: () => behavior.multimodal ?? ('unknown' as const),
    complete: (body: any, o: any) => behavior.run!(body, o),
  }
}
const innerCalls: string[] = []
const inner = async (input: any) => {
  innerCalls.push(String(input instanceof Request ? input.url : input))
  return new Response('sse-passthrough')
}
const req = (body: Record<string, unknown>) => [
  'https://api.example/v1/messages',
  { method: 'POST', body: JSON.stringify(body), headers: { 'x-client-request-id': 'rid-1' } },
] as const

describe('wrapFetchWithLlmTunnel', () => {
  async function withAutoEnv<T>(revision: string | undefined, fn: () => Promise<T>): Promise<T> {
    const previous = {
      auto: process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING,
      revision: process.env.LOOM_MODEL_ROUTING_REVISION,
      fallback: process.env.LOOM_LLM_TUNNEL_FALLBACK,
    }
    process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING = '1'
    process.env.LOOM_LLM_TUNNEL_FALLBACK = '0'
    if (revision === undefined) delete process.env.LOOM_MODEL_ROUTING_REVISION
    else process.env.LOOM_MODEL_ROUTING_REVISION = revision
    try {
      return await fn()
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        const envKey = key === 'auto'
          ? 'LOOM_REQUIRE_AUTO_MODEL_ROUTING'
          : key === 'revision'
            ? 'LOOM_MODEL_ROUTING_REVISION'
            : 'LOOM_LLM_TUNNEL_FALLBACK'
        if (value === undefined) delete process.env[envKey]
        else process.env[envKey] = value
      }
    }
  }

  test('Auto 缺 revision 仍使用 Tunnel，不回退旧 HTTP', async () => {
    await withAutoEnv(undefined, async () => {
      innerCalls.length = 0
      let clientCalls = 0
      const f = wrapFetchWithLlmTunnel(inner, () => {
        clientCalls++
        return fakeClient({ run: async () => ({
          body: {
            id: 'c1',
            model: 'm',
            choices: [{
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'ok' },
            }],
          },
        }) }) as any
      })
      const res = await f(...req({ model: 'm', stream: false }))
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ content: [{ type: 'text', text: 'ok' }] })
      expect(clientCalls).toBe(1)
      expect(innerCalls).toHaveLength(0)
    })
  })

  test('Auto 下 endpoint/能力不可用不回退 inner', async () => {
    await withAutoEnv('route-82', async () => {
      innerCalls.length = 0
      const f = wrapFetchWithLlmTunnel(inner, () => null)
      const res = await f(...req({ model: 'm', stream: false }))
      expect(res.status).toBe(503)
      expect(await res.json()).toMatchObject({
        error: { type: 'model_routing_guard_unavailable', retryable: true },
      })
      expect(innerCalls).toHaveLength(0)
    })
  })

  test('五个 routing guard RPC code 结构化返回且零 fallback', async () => {
    await withAutoEnv('route-83', async () => {
      for (const [type, rpcCode] of Object.entries(MODEL_ROUTING_RPC_CODES)) {
        innerCalls.length = 0
        const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
          run: async () => { throw new LlmTunnelRpcError(rpcCode, {}, type) },
        }) as any)
        const res = await f(...req({ model: 'm', stream: false }))
        expect(await res.json()).toMatchObject({ error: { type } })
        expect(innerCalls).toHaveLength(0)
      }
    })
  })
  test('Request 对象入参 → fail-closed 抛错（body 藏在 Request 里，init?.body 取不到会静默丢失）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => {
      throw new Error('不应到达 getClient：Request 入参必须在此之前拒绝')
    })
    const request = new Request('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: false }),
    })
    await expect(f(request)).rejects.toThrow(/does not support Request object input/)
  })

  test('非 /v1/messages 与 client 不可用时原样透传', async () => {
    innerCalls.length = 0
    const f = wrapFetchWithLlmTunnel(inner, () => null)
    await f('https://api.example/v1/messages/count_tokens', { method: 'POST', body: '{}' })
    await f(...req({ model: 'm', stream: false }))
    expect(innerCalls.length).toBe(2)

    const f2 = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }) as any)
    await f2(...req({ model: 'm', stream: false }))
    expect(innerCalls.length).toBe(3)
  })

  test('stream:false（acp_ade 形状）→ 流帧累积重建 200 JSON（消费 x-client-request-id，traceId 企业格式）', async () => {
    let seen: any
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (body, o) => {
        seen = { body, rid: o.clientRequestId, trace: o.traceId }
        // acp_ade 非流式实测帧序：text chunk + final 合成 chunk（finish_reason + usage），收尾仅 {stopReason}
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
        o.onChunk!({ id: 'c2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
        return { stopReason: 'stop' }
      },
    }) as any)
    const res = await f(...req({ model: 'm', messages: [{ role: 'user', content: 'x' }], stream: false }))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    const msg = await res.json()
    expect(msg.type).toBe('message')
    expect(msg.content).toEqual([{ type: 'text', text: 'hi' }])
    expect(msg.stop_reason).toBe('end_turn')
    expect(msg.usage.input_tokens).toBe(1)
    expect(seen.rid).toBe('rid-1')
    // 32 位小写 hex（去横线 UUID，与 HTTP 出站 X-Trace-Id 同算法，spec §3 _meta.traceId）
    expect(seen.trace).toMatch(/^[0-9a-f]{32}$/)
    expect(seen.body.stream).toBe(false)
  })

  test('stream:false（母 spec 形状）→ 无流帧时从 result.body 提取完整 completion', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => ({
        body: { id: 'c1', model: 'm', choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'X', arguments: '{"a":1}' } }] } }] },
      }),
    }) as any)
    const res = await f(...req({ model: 'm', stream: false }))
    const msg = await res.json()
    expect(msg.content).toEqual([{ type: 'tool_use', id: 't1', name: 'X', input: { a: 1 } }])
    expect(msg.stop_reason).toBe('tool_use')
  })

  test('stream:false 母 spec result.body 携带异常形状 reasoning_content → 也记一次漂移告警（codex R2 P3：result 路径不经流帧）', async () => {
    const { resetMalformedReasoningNoteForTest } = await import('../tunnelClient.js')
    const debug = await import('../../../utils/debug.js')
    const { spyOn } = await import('bun:test')
    resetMalformedReasoningNoteForTest()
    const calls: string[] = []
    const spy = spyOn(debug, 'logForDebugging').mockImplementation(((msg: string) => { calls.push(String(msg)) }) as any)
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async () => ({
          body: { id: 'c1', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'x', reasoning_content: 42 } }] },
        }),
      }) as any)
      const res = await f(...req({ model: 'm', stream: false }))
      const msg = await res.json()
      expect(msg.content).toEqual([{ type: 'text', text: 'x' }]) // 非字符串 reasoning 忽略，主内容正常
      expect(calls.filter((m) => m.includes('malformed reasoning_content')).length).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  test('stream:false 零流帧且收尾仅 {stopReason} → fail-closed 抛可解释错误（不合成空 Message）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => ({ stopReason: 'stop' }),
    }) as any)
    await expect(f(...req({ model: 'm', stream: false }))).rejects.toThrow(/no stream frames/)
  })

  test('stream:true → SSE Response，事件序完整', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'He' }, finish_reason: null }] })
        o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { content: 'y' }, finish_reason: 'stop' }] })
        return { finish_reason: 'stop', usage: { prompt_tokens: 2, completion_tokens: 1 } }
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const text = await res.text()
    const types = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])
    expect(types).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'])
  })

  // ── 黑名单裁决帧旁路（spec 2026-08-04-blacklist-verdict-passthrough-design §5.3）────
  const blacklistVerdictChunk = {
    id: 'chatcmpl-1',
    object: 'loom.blacklist_verdict',
    loom_blacklist: { version: 1, blocked: [{ tool_call_id: 'call_x', tool_name: 'Bash', matched_rule: 'rm -rf' }] },
  }

  test('stream:true → verdict 帧按本请求键入 registry、不进合成 SSE、流正常收口', async () => {
    clearBlacklistVerdictRegistryForTest()
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] })
        o.onChunk!(blacklistVerdictChunk)
        o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        return { finish_reason: 'stop' }
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    // request-id 回显 = 配对键读取侧闭环（SDK 由此头得 message.requestId）
    const requestId = res.headers.get('request-id')
    expect(requestId).toBeTruthy()
    const text = await res.text()
    expect(text).not.toContain('loom.blacklist_verdict')
    const types = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])
    expect(types).toContain('message_stop')
    expect(takeBlacklistVerdict(requestId!, 'call_x')).toEqual({ matchedRule: 'rm -rf' })
  })

  test('stream:false → verdict 帧按本请求键入 registry、不污染重建 completion（非流式回落同样生效）', async () => {
    clearBlacklistVerdictRegistryForTest()
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
        o.onChunk!(blacklistVerdictChunk)
        o.onChunk!({ id: 'c2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
        return { stopReason: 'stop' }
      },
    }) as any)
    const res = await f(...req({ model: 'm', messages: [{ role: 'user', content: 'x' }], stream: false }))
    expect(res.status).toBe(200)
    const requestId = res.headers.get('request-id')
    expect(requestId).toBeTruthy()
    const rebuilt = await res.json()
    expect(JSON.stringify(rebuilt)).not.toContain('loom.blacklist_verdict')
    expect(rebuilt.content).toEqual([{ type: 'text', text: 'hi' }])
    expect(takeBlacklistVerdict(requestId!, 'call_x')).toEqual({ matchedRule: 'rm -rf' })
  })

  // ── 2026-07-30 事故回归：服务端干净收口但从未发终结帧 ────────────────────
  //
  // 实测形态（trace a58059de）：模型出了 22 字文本后上游被截断，服务端仍以正常 result 收口，
  // 既无 finish_reason 也无 usage。修复前客户端把它合成 stop_reason=end_turn，内核判定模型
  // 自己讲完，turn 正常结束、全链无报错——用户看到 AI 说半句话就"完成"了。

  test('流有内容但服务端不发终结帧 → 交付 error 帧（带截断 type），绝不合成 end_turn', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'up-1', model: 'm', choices: [{ index: 0, delta: { content: '已完整提取需求文档内容，现在生成研发详细设计' }, finish_reason: null }] })
        return { stopReason: 'stop' } // RPC 干净收口，但流里从未出现 finish_reason / usage
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    const text = await res.text()
    const types = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])
    expect(types).toContain('error')
    expect(text).toContain(`"type":"${TRUNCATED_STREAM_ERROR_TYPE}"`) // claude.ts 据此路由到流式重发
    // 关键断言：不得出现收尾 message_delta —— 出现即意味着半截回答被当成了完整一轮
    expect(types).not.toContain('message_delta')
    expect(text).not.toContain('end_turn')
  })

  test('逃生口 LOOM_LLM_TUNNEL_ALLOW_TRUNCATED=1 → 退回旧行为（合成 end_turn），不抛 error 帧', async () => {
    const prev = process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED
    process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED = '1'
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async (_body, o) => {
          o.onChunk!({ id: 'up-1', model: 'm', choices: [{ index: 0, delta: { content: '半截' }, finish_reason: null }] })
          return { stopReason: 'stop' }
        },
      }) as any)
      const text = await (await f(...req({ model: 'm', stream: true }))).text()
      const types = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])
      expect(types).not.toContain('error')
      expect(text).toContain('end_turn')
    } finally {
      if (prev === undefined) delete process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED
      else process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED = prev
    }
  })

  test('stream:false 路同样受闸门管：流帧有内容但无终结帧 → 上抛而非合成 stop', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: '半截' }, finish_reason: null }] })
        return { stopReason: 'stop' }
      },
    }) as any)
    await expect(f(...req({ model: 'm', stream: false }))).rejects.toThrow(/ended without finish_reason/)
  })

  test('母 spec result.body 缺 finish_reason → 同样上抛（codex R1 P2：三条路径不留隐身通道）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      // 无流帧 → 走 completionFromResult；body 有内容但没有 finish_reason
      run: async () => ({
        body: { id: 'c1', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '半截' } }] },
      }),
    }) as any)
    await expect(f(...req({ model: 'm', stream: false }))).rejects.toThrow(/carries no finish_reason/)
  })

  test('母 spec result.body 带 finish_reason → 正常放行（闸门不误伤合规响应）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => ({
        body: { id: 'c1', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] },
      }),
    }) as any)
    const msg = await (await f(...req({ model: 'm', stream: false }))).json()
    expect(msg.stop_reason).toBe('end_turn')
    expect(msg.content).toEqual([{ type: 'text', text: 'ok' }])
  })

  test('逃生口对 result.body 路径同样生效（三路径逃生口语义一致）', async () => {
    const prev = process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED
    process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED = '1'
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async () => ({
          body: { id: 'c1', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: '半截' } }] },
        }),
      }) as any)
      const msg = await (await f(...req({ model: 'm', stream: false }))).json()
      expect(msg.stop_reason).toBe('end_turn')
    } finally {
      if (prev === undefined) delete process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED
      else process.env.LOOM_LLM_TUNNEL_ALLOW_TRUNCATED = prev
    }
  })

  test('首 chunk 前上游 429 → 错误 Response 带 retry-after（SDK 重试语义保真）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new LlmTunnelUpstreamError(429, { error: { message: 'slow' } }, 2000)
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after-ms')).toBe('2000')
    expect(res.headers.get('retry-after')).toBe('2')
    const body = await res.json()
    expect(body).toEqual({ type: 'error', error: { type: 'rate_limit_error', message: 'slow' } })
  })

  test('首 chunk 后中途错误 → event:error SSE 帧后关流', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'He' }, finish_reason: null }] })
        throw new LlmTunnelUpstreamError(500, { error: { message: 'boom' } })
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('event: error')
    expect(text).toContain('boom')
  })

  for (const stream of [false, true]) {
    test(`首 chunk 前 -32603（stream:${stream}）→ 502 结构化错误，而不是连接异常`, async () => {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async () => {
          throw new LlmTunnelRpcError(-32603, { backend: 'sensitive detail' }, 'Internal error')
        },
      }) as any)
      const res = await f(...req({ model: 'm', stream }))
      expect(res.status).toBe(502)
      expect(res.headers.get('x-should-retry')).toBe('true')
      expect(await res.json()).toEqual({
        type: 'error',
        error: {
          type: LLM_TUNNEL_INTERNAL_ERROR_TYPE,
          message: LLM_TUNNEL_INTERNAL_ERROR_MESSAGE,
          diagnostic_id: expect.stringMatching(/^[0-9a-f]{32}$/),
        },
      })
    })
  }

  test('首 chunk 后 -32603 → SSE 保留结构化类型和诊断 ID', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'He' }, finish_reason: null }] })
        throw new LlmTunnelRpcError(-32603, { backend: 'sensitive detail' }, 'Internal error: sensitive detail')
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain(`\"type\":\"${LLM_TUNNEL_INTERNAL_ERROR_TYPE}\"`)
    expect(text).toContain(`\"message\":\"${LLM_TUNNEL_INTERNAL_ERROR_MESSAGE}\"`)
    expect(text).toMatch(/\"diagnostic_id\":\"[0-9a-f]{32}\"/)
    expect(text).not.toContain('sensitive detail')
  })

  test('-32051 仍保持既有异常路径，不被 -32603 映射扩大化', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new LlmTunnelRpcError(-32051, {}, 'llm gateway error')
      },
    }) as any)
    await expect(f(...req({ model: 'm', stream: false }))).rejects.toThrow(/llm gateway error/)
  })

  test('消费方 cancel 流后迟到的 chunk / 错误收尾不抛（ESC 中断 → ReadableStream cancel 兜底）', async () => {
    let onChunk: ((c: any) => void) | undefined
    let rejectDone: ((e: Error) => void) | undefined
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: (_body, o) => {
        onChunk = o.onChunk
        return new Promise((_res, rej) => {
          rejectDone = rej
        })
      },
    }) as any)
    const resP = f(...req({ model: 'm', stream: true }))
    await Bun.sleep(0)
    onChunk!({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
    const res = await resP
    await res.body!.cancel() // SDK 侧用户 abort：reader.cancel 后流不再 readable
    // 迟到流帧：enqueue 到已 cancel 的流不得把 TypeError 抛回 socket message 派发链
    expect(() => onChunk!({ id: 'c1', choices: [{ index: 0, delta: { content: 'late' }, finish_reason: null }] })).not.toThrow()
    // 错误收尾：pump 的 rejection handler 里 emit/closeStream 不得再抛（unhandled rejection）
    rejectDone!(new Error('connection dropped after cancel'))
    await Bun.sleep(0)
  })

  test('complete 抛 LlmTunnelUnavailable（-32601 fail-back）→ 本请求回退 inner SSE', async () => {
    const { LlmTunnelUnavailable } = await import('../tunnelClient.js')
    innerCalls.length = 0
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new LlmTunnelUnavailable('server lacks _aicoda.tech/llm/complete (-32601)')
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    expect(innerCalls.length).toBe(1)
    expect(await res.text()).toBe('sse-passthrough')
  })

  test('cache_control 能力从 client 贯通到出向转换（design §4 时序前提：available 后读取）', async () => {
    let sentBody: any
    const runCapture = async (body: any) => {
      sentBody = body
      return { id: 'c1', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }
    }
    const anthReq = {
      model: 'm', stream: false,
      system: [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'x' }],
    }
    // 能力开：cache_control 保留（system 转 parts 形态携带扩展字段）
    const fOn = wrapFetchWithLlmTunnel(inner, () => fakeClient({ cacheControl: true, run: runCapture }) as any)
    await fOn('https://api.example/v1/messages', { method: 'POST', body: JSON.stringify(anthReq), headers: { 'x-client-request-id': 'r1' } })
    expect(sentBody.messages[0]).toEqual({ role: 'system', content: [{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }] })
    // 能力关（缺省）：剥离，system 折叠为 string
    const fOff = wrapFetchWithLlmTunnel(inner, () => fakeClient({ cacheControl: false, run: runCapture }) as any)
    await fOff('https://api.example/v1/messages', { method: 'POST', body: JSON.stringify(anthReq), headers: { 'x-client-request-id': 'r2' } })
    expect(sentBody.messages[0]).toEqual({ role: 'system', content: 'sys' })
  })

  test('连接类错误（非 UpstreamError）原样抛出（SDK 整请求重发）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new Error('llm tunnel socket closed')
      },
    }) as any)
    await expect(f(...req({ model: 'm', stream: false }))).rejects.toThrow(/socket closed/)
  })

  test('转换器状态机 push 抛错：以 event:error 帧收尾关流，不穿透', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'X', arguments: '' } }] }, finish_reason: null }] })
        o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'b', type: 'function', function: { name: 'Y', arguments: '' } }] }, finish_reason: null }] })
        o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] }, finish_reason: null }] })
        return { finish_reason: 'stop' }
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    const text = await res.text()
    expect(text).toContain('event: error')
    expect(text).toContain('out-of-order tool_call delta')
  })

  test('首个 chunk 即抛错：仍返回 SSE 流并携带 error 帧（诊断不被连接级错误顶掉）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { tool_calls: [
          { index: 0, id: 'a', type: 'function', function: { name: 'X', arguments: '' } },
          { index: 1, id: 'b', type: 'function', function: { name: 'Y', arguments: '' } },
          { index: 0, function: { arguments: '{}' } },
        ] }, finish_reason: null }] })
        throw new Error('socket dropped right after bad chunk')
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toContain('event: error')
    expect(text).toContain('out-of-order tool_call delta')
  })
})

describe('流式帧翻译失败必须上抛，让 client 级取消跑起来（codex R6 P2）', () => {
  // 只 emit error 帧后吞掉，会让 tunnelClient.handleNotification 永远看不到 onChunk 抛错，
  // 于是它的 session/cancel + 判负一路都不跑：UI 已失败，后端还在生成，池 client 还占着
  // 直到 result / idle 超时。与非流式路径（acc.feed 抛错）同一口径。
  test('machine.push 抛错 → SSE error 帧照落，且异常上抛给 onChunk 调用方', async () => {
    let thrownToCaller: unknown = null
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        // 畸形 tool_call delta（缺 index）：stream.ts:78 的 fail-closed 场景
        try {
          o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' } }] })
          o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { tool_calls: [{ id: 'x', function: { name: 'f' } }] } }] })
        } catch (e) {
          thrownToCaller = e
          throw e
        }
        return { stopReason: 'stop' }
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: true }))
    const text = await new Response(res.body).text()
    // UI 侧照旧立刻失败（error 帧仍在流上）
    expect(text).toContain('event: error')
    // 关键：异常确实上抛到了 onChunk 的调用方（生产里就是 tunnelClient.handleNotification 的 catch）
    expect(thrownToCaller).not.toBeNull()
  })
})

describe('消费方 cancel 流体必须传导到 RPC（codex R8 P1）', () => {
  // claude.ts releaseStreamResources() 会无条件 body.cancel() 而不 abort 外层 signal。
  // 只置 closed 的话 client.complete 仍在飞：不发 session/cancel、池位占到服务端结束或
  // idle 超时，反复放弃即耗尽隧道池。
  test('response.body.cancel()（外层 signal 未 abort）→ 传给 client 的 signal 被 abort', async () => {
    let rpcSignal: AbortSignal | undefined
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o: any) => {
        rpcSignal = o.signal
        o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' } }] })
        await held // 请求保持在飞，模拟服务端还在生成
        return { stopReason: 'stop' }
      },
    }) as any)
    // 外层不传 signal：证明传导来自流 cancel 本身，而非外层 abort
    const res = await f('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true }),
      headers: { 'x-client-request-id': 'rid-1' },
    })
    expect(rpcSignal).toBeDefined()
    expect(rpcSignal!.aborted).toBe(false)
    await res.body!.cancel()
    expect(rpcSignal!.aborted).toBe(true)
    release()
  })
})

// ---- 传输层活动 registry 挂钩（spec docs/specs/2026-07-29-stream-keepalive-transport-activity-design.md §4.2）----

describe('流式传输层活动 registry：保活帧顺延看门狗的写入侧', () => {
  // 服务端在 tool_calls 缓冲期下发保活空 delta 帧，方言状态机对它产零事件 ⇒ SDK 事件迭代
  // 永远看不到。onChunk 是每入站帧的必经点（含保活帧），在此记时间戳供 claude.ts 流空闲
  // 看门狗到期时查询（Phase 3）；registry 按 clientRequestId 对齐，各例用独立 rid 防串扰。
  const ridReq = (rid: string, body: Record<string, unknown>) => [
    'https://api.example/v1/messages',
    { method: 'POST', body: JSON.stringify(body), headers: { 'x-client-request-id': rid } },
  ] as const

  test('保活空 delta 帧与真实 content 帧都更新 registry 时间戳', async () => {
    let onChunk: ((c: any) => void) | undefined
    let release!: (v: any) => void
    const held = new Promise<any>((r) => { release = r })
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: (_body, o: any) => {
        onChunk = o.onChunk
        return held // 请求保持在飞，条目在流终止前不被清
      },
    }) as any)
    const resP = f(...ridReq('rid-act-1', { model: 'm', stream: true }))
    await Bun.sleep(0) // 让 complete 启动、onChunk 就位
    expect(getStreamTransportActivity('rid-act-1')).toBeUndefined() // 首帧到达前无条目

    const t0 = Date.now()
    onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 保活帧（首帧）
    const at1 = getStreamTransportActivity('rid-act-1')!.lastFrameAt
    expect(at1).toBeGreaterThanOrEqual(t0)

    const t1 = Date.now()
    onChunk!({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
    const at2 = getStreamTransportActivity('rid-act-1')!.lastFrameAt
    expect(at2).toBeGreaterThanOrEqual(t1)
    expect(at2).toBeGreaterThanOrEqual(at1)

    release({ stopReason: 'stop' })
    const res = await resP
    await res.text() // 排空流收尾，不留在飞 promise
  })

  test('保活帧零出流字节（含首帧）；message_start 由首个内容帧定型', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o: any) => {
        // 服务端实际形状：保活帧不带 model（model 只在上游 chunk 的转换产物里）
        o.onChunk!({ id: 'hb-1', choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 首帧保活
        o.onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 非首帧保活
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] })
        o.onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 内容后保活
        return { stopReason: 'stop' }
      },
    }) as any)
    const res = await f(...ridReq('rid-act-2', { model: 'm', stream: true }))
    const text = await res.text()
    const types = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])
    // 三个保活帧对出流零贡献；帧序与无保活时逐帧一致
    expect(types).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'])
    // 2026-07-31：message_start 推迟到首个**内容**帧（由保活帧定型会把整轮 model 钉成空串），
    // 但元数据取「首个非空」——保活帧带 id 不带 model，故 id 来自保活帧、model 来自内容帧，
    // 与非流式 chunkAccumulator 同语义（codex R1 P2）
    const messageStart = JSON.parse(text.split('\n').find((l) => l.startsWith('data: {"type":"message_start"'))!.slice(6))
    expect(messageStart.message.model).toBe('m')
    expect(messageStart.message.id).toBe('hb-1')
  })

  test('保活帧只推进 lastFrameAt，内容帧同时推进 lastContentAt（预算判据的写入侧）', async () => {
    let onChunk: ((c: any) => void) | undefined
    let release!: (v: any) => void
    const held = new Promise<any>((r) => { release = r })
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: (_body, o: any) => {
        onChunk = o.onChunk
        return held
      },
    }) as any)
    const resP = f(...ridReq('rid-act-6', { model: 'm', stream: true }))
    await Bun.sleep(0)

    onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
    const afterContent = { ...getStreamTransportActivity('rid-act-6')! }
    await Bun.sleep(2)
    onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 保活帧
    const afterKeepalive = getStreamTransportActivity('rid-act-6')!
    expect(afterKeepalive.lastFrameAt).toBeGreaterThan(afterContent.lastFrameAt)
    // 保活帧不得刷新预算判据，否则服务端空转时本请求被无限顺延
    expect(afterKeepalive.lastContentAt).toBe(afterContent.lastContentAt)

    release({ stopReason: 'stop' })
    const res = await resP
    await res.text()
  })

  // ---- 保活帧可观测性：收尾汇总一条，不逐帧刷屏 ----

  test('收到保活帧的流：收尾落一条 keepalive_summary，含计数与最大帧间隔', async () => {
    const { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } = await import('../tunnelLog.js')
    const logs: Record<string, unknown>[] = []
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev) => logs.push(ev))
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async (_body, o: any) => {
          o.onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 保活
          o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
          o.onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 保活
          o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
          return { stopReason: 'stop' }
        },
      }) as any)
      const res = await f(...ridReq('rid-log-1', { model: 'm', stream: true }))
      await res.text()

      const summary = logs.find((l) => l.message === 'llm_tunnel_keepalive_summary')
      expect(summary).toBeDefined()
      const meta = summary!.meta as Record<string, unknown>
      // 4 帧：2 保活 + 1 内容 + 1 终结。终结帧既不推进内容也**不算保活** ——
      // 拿 !advancesContent 充数会把「收到几个心跳」报大，排查时直接误导
      expect(meta.totalFrames).toBe(4)
      expect(meta.keepaliveFrames).toBe(2)
      // 字段名是 eventFrames 不是 contentFrames：判据是「machine.push 产出了事件」，
      // 只发 message_start 的 final_chunk 也算 —— 与状态机的「内容帧」（contentEmitted）
      // 不是同一件事，同名会让同一条零内容流在两处日志里报出互相矛盾的数
      expect(meta.eventFrames).toBe(1)
      expect(meta.contentFrames).toBeUndefined()
      expect(typeof meta.maxFrameGapMs).toBe('number')
      expect(meta.reason).toBe('closed')
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('全程无保活帧的流：不落 keepalive_summary（零噪声）', async () => {
    const { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } = await import('../tunnelLog.js')
    const logs: Record<string, unknown>[] = []
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev) => logs.push(ev))
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async (_body, o: any) => {
          o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }] })
          return { stopReason: 'stop' }
        },
      }) as any)
      const res = await f(...ridReq('rid-log-2', { model: 'm', stream: true }))
      await res.text()
      expect(logs.find((l) => l.message === 'llm_tunnel_keepalive_summary')).toBeUndefined()
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('常见 OpenAI 形状（role 首帧 + usage 尾帧）不算心跳，正常流仍零噪声（codex R3 P2）', async () => {
    const { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } = await import('../tunnelLog.js')
    const logs: Record<string, unknown>[] = []
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev) => logs.push(ev))
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async (_body, o: any) => {
          // 这三帧对「能否跳过状态机」都为真，但没有一个是服务端保活帧
          o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
          o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: 'stop' }] })
          o.onChunk!({ id: 'c1', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } })
          return { stopReason: 'stop' }
        },
      }) as any)
      const res = await f(...ridReq('rid-log-4', { model: 'm', stream: true }))
      await res.text()
      // 拿宽判据计数时这里会落一条 keepaliveFrames=2 的 summary，让人误判服务端发过心跳
      expect(logs.find((l) => l.message === 'llm_tunnel_keepalive_summary')).toBeUndefined()
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('消费方 cancel（看门狗 abort 走的路径）也落汇总 —— 超时排查最需要它', async () => {
    const { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } = await import('../tunnelLog.js')
    const logs: Record<string, unknown>[] = []
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev) => logs.push(ev))
    let onChunk: ((c: any) => void) | undefined
    let release!: (v: any) => void
    const held = new Promise<any>((r) => { release = r })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: (_body, o: any) => { onChunk = o.onChunk; return held },
      }) as any)
      const resP = f(...ridReq('rid-log-3', { model: 'm', stream: true }))
      await Bun.sleep(0)
      onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] })
      onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 保活
      const res = await resP
      await res.body!.cancel()

      const summary = logs.find((l) => l.message === 'llm_tunnel_keepalive_summary')
      expect(summary).toBeDefined()
      expect((summary!.meta as Record<string, unknown>).reason).toBe('cancelled')
      release({ stopReason: 'stop' })
      await Bun.sleep(0)
      // 幂等：cancel 已落过，pump 迟到收尾不得再落第二条
      expect(logs.filter((l) => l.message === 'llm_tunnel_keepalive_summary').length).toBe(1)
    } finally {
      setTunnelLogSinkForTest(null)
    }
  })

  test('已开块上重复 name 且无 arguments 的 tool delta 产零事件 → 不刷新 lastContentAt（codex R6 P2）', async () => {
    let onChunk: ((c: any) => void) | undefined
    let release!: (v: any) => void
    const held = new Promise<any>((r) => { release = r })
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: (_body, o: any) => { onChunk = o.onChunk; return held },
    }) as any)
    const resP = f(...ridReq('rid-act-7', { model: 'm', stream: true }))
    await Bun.sleep(0)

    // 首个 tool delta 带 name → 开块，产 content_block_start ⇒ 真实内容推进
    onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'Bash' } }] }, finish_reason: null }] })
    const afterOpen = { ...getStreamTransportActivity('rid-act-7')! }
    await Bun.sleep(2)

    // 同一已开块上重复 name、无 arguments → push() 零事件。判据若按 name 预测会算内容推进，
    // 上游持续发这种帧即可无限续期顺延预算（本分支要消除的挂起路径原样复活）
    onChunk!({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: 'Bash' } }] }, finish_reason: null }] })
    const afterRepeat = getStreamTransportActivity('rid-act-7')!
    expect(afterRepeat.lastFrameAt).toBeGreaterThan(afterOpen.lastFrameAt) // 传输层仍算活着
    expect(afterRepeat.lastContentAt).toBe(afterOpen.lastContentAt) // 但预算判据不得被刷新

    // 真正的 arguments 增量产 input_json_delta ⇒ recover 内容推进
    await Bun.sleep(2)
    onChunk!({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"a"' } }] }, finish_reason: null }] })
    expect(getStreamTransportActivity('rid-act-7')!.lastContentAt).toBeGreaterThan(afterOpen.lastContentAt)

    release({ stopReason: 'stop' })
    const res = await resP
    await res.text()
  })

  test('流正常收尾（closeStream）后条目清除', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o: any) => {
        o.onChunk!({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }] })
        return { stopReason: 'stop' }
      },
    }) as any)
    const res = await f(...ridReq('rid-act-3', { model: 'm', stream: true }))
    const text = await res.text() // 排空流 → pump 收尾必经 closeStream
    expect(text).toContain('event: message_stop')
    expect(getStreamTransportActivity('rid-act-3')).toBeUndefined()
  })

  test('消费方 response.body.cancel() 后条目清除', async () => {
    let onChunk: ((c: any) => void) | undefined
    let release!: (v: any) => void
    const held = new Promise<any>((r) => { release = r })
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: (_body, o: any) => {
        onChunk = o.onChunk
        return held
      },
    }) as any)
    const resP = f(...ridReq('rid-act-4', { model: 'm', stream: true }))
    await Bun.sleep(0)
    onChunk!({ id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
    const res = await resP
    expect(getStreamTransportActivity('rid-act-4')).not.toBeUndefined() // 在飞期间条目存在
    await res.body!.cancel() // 消费方中断不经 closeStream，走 ReadableStream.cancel 挂点
    expect(getStreamTransportActivity('rid-act-4')).toBeUndefined()
    release({ stopReason: 'stop' }) // 收尾在飞 RPC，pump 的迟到收尾对已清条目无副作用
    await Bun.sleep(0)
    expect(getStreamTransportActivity('rid-act-4')).toBeUndefined()
  })

  test('非流式请求全程不写条目（无看门狗消费方，也无 closeStream 清理点，写了即泄漏）', async () => {
    const seenDuringRun: Array<unknown> = []
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o: any) => {
        o.onChunk!({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] })
        seenDuringRun.push(getStreamTransportActivity('rid-act-5')) // 帧刚喂完的瞬间也不该有
        o.onChunk!({ id: 'c2', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
        return { stopReason: 'stop' }
      },
    }) as any)
    const res = await f(...ridReq('rid-act-5', { model: 'm', messages: [{ role: 'user', content: 'x' }], stream: false }))
    expect(res.status).toBe(200)
    expect(seenDuringRun).toEqual([undefined])
    expect(getStreamTransportActivity('rid-act-5')).toBeUndefined()
  })
})

// ---- 可观测性接线（spec docs/specs/2026-07-22-llm-tunnel-observability-design.md §5）----

import {
  setKernelPayloadCaptureConfig,
  setKernelTraceHook,
  type KernelTraceEvent,
} from '../../../utils/traceableHttp.js'
import { currentThreadId, currentTurnGeneration, runInThread } from '../../../bootstrap/threadContext.js'
import { resetTunnelLogThrottleForTest, setTunnelLogSinkForTest } from '../tunnelLog.js'
import { TUNNEL_TRACE_PATH } from '../tunnelObservability.js'
import { resetSharedLlmTunnelPoolForTest } from '../tunnelPool.js'

describe('wrapFetchWithLlmTunnel 可观测性接线', () => {
  const traces: KernelTraceEvent[] = []
  const logs: Record<string, unknown>[] = []

  function arm(): void {
    traces.length = 0
    logs.length = 0
    resetTunnelLogThrottleForTest()
    setKernelTraceHook({ onTrace: (ev) => traces.push(ev) })
    setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 8192 })
    setTunnelLogSinkForTest((ev) => logs.push(ev))
  }

  function disarm(): void {
    setKernelTraceHook(null)
    setKernelPayloadCaptureConfig(null)
    setTunnelLogSinkForTest(null)
  }

  const main = () => traces.filter((t) => !t.payloadOnly)
  const payload = () => traces.filter((t) => t.payloadOnly)

  test('裸 result 内容过滤仍记录主 trace 与真实拒绝响应', async () => {
    arm()
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ run: async () => ({ stopReason: 'content_filter' }) }))
      const text = await (await f(...req({ model: 'm', stream: true }))).text()
      expect(text).toContain('"stop_reason":"refusal"')
      expect(main()).toHaveLength(1)
      expect(main()[0].statusCode).toBe(200)
      expect(payload()).toHaveLength(1)
      expect(payload()[0].payloadCapture!.responseBody).toBe(text)
    } finally {
      disarm()
    }
  })

  test('非流式：产 1 条主 trace(200) + 1 条 payloadOnly 报文，正文为 Anthropic 形状', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async () => ({
          choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      }),
    )
    await f(...req({
      model: 'm',
      stream: false,
      system: 'you are helpful',
      messages: [{ role: 'user', content: 'q' }],
      // LOOM_EXTRA_BODY 注入的顶层字段：无 OpenAI 承载，转换时即被 drop
      session_id: 's-host-uuid',
      user_id: 'u-1',
    }))
    disarm()

    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(200)
    expect(main()[0].urlPath).toBe(TUNNEL_TRACE_PATH)
    expect(payload().length).toBe(1)
    const captured = payload()[0].payloadCapture!.requestBody
    expect(captured).toContain('"stream":false')
    // 落的是**实际出站**的 OpenAI body：system 已折进 messages，转换时 drop 的顶层字段不得出现
    // ——否则排查者会以为 session_id / user_id 上了 wire（它们只在 dialect_drift 里留痕）
    expect(JSON.parse(captured).messages[0]).toMatchObject({ role: 'system' })
    expect(captured).not.toContain('s-host-uuid')
    expect(captured).not.toContain('"user_id"')
    expect(payload()[0].payloadCapture!.responseBody).toContain('"type":"message"')
  })

  test('流式：主 trace 在首 chunk 时产出，响应正文是消费方读到的 SSE 帧', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async (_b, o) => {
          o.onChunk?.({ choices: [{ index: 0, delta: { role: 'assistant', content: 'he' } }] })
          o.onChunk?.({ choices: [{ index: 0, delta: { content: 'llo' }, finish_reason: 'stop' }] })
          return {}
        },
      }),
    )
    const res = await f(...req({ model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] }))
    await res.text() // 排空流，让 pump 收尾
    disarm()

    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(200)
    expect(payload().length).toBe(1)
    const cap = payload()[0].payloadCapture!
    expect(cap.responseBody).toContain('event: message_start')
    // 两个 text_delta 分属两帧（不拼接）——落盘正文就是消费方逐字节读到的流
    expect(cap.responseBody).toContain('"text":"he"')
    expect(cap.responseBody).toContain('"text":"llo"')
    expect(cap.responseBody).toContain('event: message_stop')
    expect(cap.responseHeaders['content-type']).toBe('text/event-stream; charset=utf-8')
  })

  /**
   * 服务端只回 result、一条流帧都没发（上游丢流但正常收尾）：onChunk 从未跑过 ⇒ firstSignal
   * 从未调过，而 recorder.finish() 只补 payloadOnly。修复前这条协议错误请求没有主 trace，
   * 采集关闭时在网络视图里整条消失 —— 而 SSE 直连路同等情形（200 头到达、流体为空）必有一行
   * trace_request(200)。三条路里流式是唯一漏的一条（codex R1 P2）。
   */
  test('流式零 chunk 正常 resolve：仍产主 trace(200)，不在网络视图里消失', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ run: async () => ({ stopReason: 'stop' }) }))
    const res = await f(...req({ model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] }))
    const text = await res.text()
    disarm()

    expect(text).toContain('event: error') // 消费方确实收到 fail-closed 的错误帧
    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(200)
    expect(main()[0].urlPath).toBe(TUNNEL_TRACE_PATH)
    // 形态已定为 SSE（error 帧经流交付），content-type 不得谎报 application/json
    expect(payload()[0].payloadCapture!.responseHeaders['content-type']).toBe('text/event-stream; charset=utf-8')
    // 错误详情随报文行落盘，排查者不必靠猜
    expect(payload()[0].payloadCapture!.responseHeaders['x-loom-tunnel-stop-reason']).toContain('no content frames')
  })

  test('流式零 chunk + 采集关闭：主 trace 仍在（payloadOnly 此时不产，主 trace 是唯一线索）', async () => {
    arm()
    setKernelPayloadCaptureConfig({ policy: 'off', allowedHosts: [], maxBytes: 8192 })
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ run: async () => ({ stopReason: 'stop' }) }))
    const res = await f(...req({ model: 'm', stream: true }))
    await res.text()
    disarm()

    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(200)
    expect(payload().length).toBe(0)
  })

  /**
   * socket 的 message 回调按 async_hooks 语义继承的是**拨号那一轮**的 ALS 上下文（socket 建于
   * connectOnce），而 firstSignal 正是在 onChunk 里调的。不回放请求自身的上下文就会：
   * enqueueSdkEvent 带拨号轮的 turnGeneration 入队 → drainSdkEventsForThread 对代际不匹配的
   * kernel_trace 直接丢弃（sdkEventQueue.ts:167-173）⇒ 单 tab 下拨号轮之后每一轮流式请求的
   * stdout kernel_trace 全丢，宿主拿不到 trace_link 的 turnId 归因 —— 本 spec 的招牌能力静默
   * 失效；多 tab 下 trace_request jsonl 还会写进另一个 tab 的文件（codex R4 P1）。
   */
  test('流式主 trace 在请求自身的 thread 上下文里 emit（不继承 socket 拨号轮的上下文）', async () => {
    arm()
    const seen: Array<{ threadId?: string; gen?: number }> = []
    setKernelTraceHook({
      onTrace: (ev) => {
        traces.push(ev)
        seen.push({ threadId: currentThreadId(), gen: currentTurnGeneration() })
      },
    })
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async (_b, o) => {
          // 模拟 socket 回调：在「拨号那一轮」的上下文里投递流帧
          runInThread({ threadId: 'dialer-thread', turnGeneration: 1 }, () => {
            o.onChunk?.({ choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' } }] })
            o.onChunk?.({ choices: [{ index: 0, delta: { content: '!' }, finish_reason: 'stop' }] })
          })
          return {}
        },
      }),
    )
    const res = await runInThread({ threadId: 'requester-thread', turnGeneration: 7 }, () =>
      f(...req({ model: 'm', stream: true, messages: [{ role: 'user', content: 'q' }] })),
    )
    await res.text()
    disarm()

    expect(seen.length).toBeGreaterThan(0)
    expect(seen).toEqual(seen.map(() => ({ threadId: 'requester-thread', gen: 7 })))
  })

  test('上游错误：主 trace 带真实 status', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async () => {
          throw new LlmTunnelUpstreamError(429, { error: { message: 'slow down' } })
        },
      }),
    )
    const res = await f(...req({ model: 'm', stream: true }))
    expect(res.status).toBe(429)
    disarm()

    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(429)
    expect(main()[0].errorKind).toBe('http-4xx')
    // 流式首 chunk 前失败：这个流永远不会交给调用方（race 重抛后外层返回的是 HTTP JSON
    // Response），所以落盘正文必须是**调用方实际读到的那份 JSON**，而不是无人读的 SSE 帧
    // （codex R7 P2 修正 R4 的判断）。模块不变式：落盘正文 == 消费方读到的字节。
    const streamBody = payload()[0].payloadCapture!.responseBody!
    expect(streamBody).not.toContain('event: error')
    expect(JSON.parse(streamBody)).toEqual(await res.clone().json())
    expect(streamBody.match(/slow down/g)!.length).toBe(1) // 仍然只记一遍
  })

  test('流式首 chunk 后失败：error 帧确实交付给了消费方，落盘正文就是它（对偶面不得改坏）', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async (_b, o) => {
          o.onChunk?.({ choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' } }] })
          throw new LlmTunnelUpstreamError(500, { error: { message: 'boom' } })
        },
      }),
    )
    const res = await f(...req({ model: 'm', stream: true }))
    const text = await res.text()
    disarm()

    expect(res.status).toBe(200) // 形态已定为流
    expect(text).toContain('event: error') // 消费方确实读到了帧
    expect(payload()[0].payloadCapture!.responseBody).toContain('event: error')
  })

  /**
   * errorPayload 的落盘不受 payloadCapture 策略门控 —— SSE 直连路同样如此（traceableHttp 关采集
   * 时仍按 NO_CAPTURE_SNAPSHOT_CAP_BYTES 采错误体）。tunnelObservability 的 NO_CAPTURE_CAP_BYTES
   * 常量存在的理由正是它，不给通道的话该常量恒为死代码（codex R7 P2）。
   */
  test('采集关闭时上游错：errorPayload 仍带调用方读到的响应正文', async () => {
    arm()
    setKernelPayloadCaptureConfig({ policy: 'off', allowedHosts: [], maxBytes: 8192 })
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async () => {
          throw new LlmTunnelUpstreamError(503, { error: { message: 'gateway down' } })
        },
      }),
    )
    const res = await f(...req({ model: 'm', stream: false }))
    expect(res.status).toBe(503)
    disarm()

    expect(payload().length).toBe(0) // 常规报文行照常不产（策略生效）
    expect(main()[0].errorPayload!.responseBody).toContain('gateway down')
  })

  /**
   * 非流式上游错才是 codex R4 P2 真正指到的洞：没有 pump，parts 一个字节都没有，报文行的响应
   * 正文为空/null —— 而调用方明明收到了一份有用的 JSON 错误体，SSE 直连路也会如实采下来。
   */
  test('非流式上游错：调用方读到的错误正文进采集（此前报文行响应体为空）', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async () => {
          throw new LlmTunnelUpstreamError(429, { error: { message: 'slow down' } })
        },
      }),
    )
    const res = await f(...req({ model: 'm', stream: false }))
    expect(res.status).toBe(429)
    expect(await res.text()).toContain('slow down') // 调用方确实读到这份正文
    disarm()

    expect(payload()[0].payloadCapture!.responseBody).toContain('slow down')
    expect(main()[0].errorPayload!.responseBody).toContain('slow down')
  })

  test('在途转不可用（窗口竞态）→ 回退 inner，整条不产 trace（否则一次逻辑调用两行）', async () => {
    for (const stream of [false, true]) {
      arm()
      const f = wrapFetchWithLlmTunnel(inner, () =>
        fakeClient({
          run: async () => {
            throw new LlmTunnelUnavailable('sticky set between available() and complete()')
          },
        }),
      )
      const res = await f(...req({ model: 'm', stream }))
      disarm()
      expect(await res.text()).toBe('sse-passthrough') // 确实走了 inner
      expect(traces.length).toBe(0) // inner 自己会产 trace，隧道侧不得再产一条假失败
      expect(logs.map((l) => l.message)).toEqual(['llm_tunnel_fallback'])
    }
  })

  test('回退 SSE：不产任何 trace（inner 会产自己的），只产限流的 llm_tunnel_fallback', async () => {
    arm()
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }))
    await f(...req({ model: 'm', stream: false }))
    await f(...req({ model: 'm', stream: false }))
    disarm()

    expect(traces.length).toBe(0)
    expect(logs.length).toBe(1) // 第二次被 throttle 合并
    expect(logs[0].message).toBe('llm_tunnel_fallback')
  })
})

// ────────────────────────────────────────────────────────────────────────────
// SSE 兜底开关（spec docs/specs/2026-07-23-llm-tunnel-fallback-toggle-design.md）
// ────────────────────────────────────────────────────────────────────────────
describe('LOOM_LLM_TUNNEL_FALLBACK=0：隧道不可用时硬失败，不静默回退 SSE', () => {
  const logs: Record<string, unknown>[] = []
  let interactiveBeforeHardFailure: boolean | undefined

  function arm(fallbackEnv: string | undefined): void {
    interactiveBeforeHardFailure ??= getIsInteractive()
    logs.length = 0
    innerCalls.length = 0
    drainSdkEvents()
    resetTunnelUnavailableNoticeForTest()
    setIsInteractive(false)
    resetTunnelLogThrottleForTest()
    setTunnelLogSinkForTest((ev) => logs.push(ev))
    resetSharedLlmTunnelPoolForTest() // llmTunnelConfigReason() 走真实单例，逐例重算
    if (fallbackEnv === undefined) delete process.env.LOOM_LLM_TUNNEL_FALLBACK
    else process.env.LOOM_LLM_TUNNEL_FALLBACK = fallbackEnv
  }

  function disarm(): void {
    resetTunnelUnavailableNoticeForTest()
    drainSdkEvents()
    if (interactiveBeforeHardFailure !== undefined) {
      setIsInteractive(interactiveBeforeHardFailure)
      interactiveBeforeHardFailure = undefined
    }
    setTunnelLogSinkForTest(null)
    delete process.env.LOOM_LLM_TUNNEL_FALLBACK
    resetSharedLlmTunnelPoolForTest()
  }

  afterEach(disarm)

  /** 硬失败响应的完整形态断言：400 + 不可重试头 + 结构化诊断 + 未走 inner。 */
  async function expectBlocked(
    res: Response,
    rawReason: string,
    reason: string,
  ): Promise<void> {
    expect(res.status).toBe(400) // ⚠️ 不能是抛错：APIConnectionError 在 withRetry 里恒重试
    expect(res.headers.get('x-should-retry')).toBe('false')
    const body = await res.json()
    expect(body).toEqual({
      type: 'error',
      error: expect.objectContaining({
        type: 'invalid_request_error',
        code: 'llm_tunnel_unavailable',
        reason,
        diagnostic_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      }),
    })
    expect(body.error.message).not.toContain(rawReason)
    expect(body.error.message).not.toContain('Bearer')
    expect(body.error.message).not.toContain('endpoint')
    expect(body.error.message).not.toContain('LOOM_WORKSPACE_ID')
    expect(innerCalls.length).toBe(0) // 一次都没落到 SSE 直连
    // 恰好一条 blocked，且是最后一条（配置门那例前面还有单例初始化的 llm_tunnel_disabled）
    const blocked = logs.filter((l) => l.message === 'llm_tunnel_fallback_blocked')
    expect(blocked.length).toBe(1)
    expect(logs.at(-1)!.message).toBe('llm_tunnel_fallback_blocked')
    expect(blocked[0].level).toBe('error')
    expect(blocked[0].meta).toMatchObject({
      reason: body.error.reason,
      diagnosticId: body.error.diagnostic_id,
    })
    expect(logs.some((l) => l.message === 'llm_tunnel_fallback')).toBe(false)
    const events = drainSdkEvents()
    expect(events.some((event) => event.subtype === 'error_notice')).toBe(false)
  }

  test('能力门失败（服务端未部署 / 连不上）→ 400 硬失败', async () => {
    for (const stream of [false, true]) {
      arm('0')
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }) as any)
      const res = await f(...req({ model: 'm', stream }))
      await expectBlocked(res, 'capability unavailable', 'capability_unavailable')
      disarm()
    }
  })

  test('在途转不可用（窗口竞态）→ 400 硬失败', async () => {
    arm('0')
    const f = wrapFetchWithLlmTunnel(inner, () =>
      fakeClient({
        run: async () => {
          throw new LlmTunnelUnavailable('sticky set between available() and complete()')
        },
      }) as any,
    )
    const res = await f(...req({ model: 'm', stream: false }))
    await expectBlocked(res, 'unavailable mid-flight', 'unavailable_mid_flight')
    disarm()
  })

  test('配置门失败（endpoint 已注入但 bearer 缺）→ 400 硬失败，带真实 reason', async () => {
    arm('0')
    // setup 改了什么，teardown 就还原什么：LOOM_API_CUSTOM_HEADERS 是进程级全局，不还原会污染
    // 同进程内后续用例，表现为与执行顺序相关的间歇失败（这类污染最难定位）。
    const savedHeaders = process.env.LOOM_API_CUSTOM_HEADERS
    try {
      process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://gw.example/llm'
      delete process.env.LOOM_API_CUSTOM_HEADERS // bearer 缺失 → 隧道该开却开不起来
      const f = wrapFetchWithLlmTunnel(inner, () => null)
      const res = await f(...req({ model: 'm', stream: false }))
      await expectBlocked(res, 'bearer missing (wss auth required)', 'auth_missing')
    } finally {
      if (savedHeaders === undefined) delete process.env.LOOM_API_CUSTOM_HEADERS
      else process.env.LOOM_API_CUSTOM_HEADERS = savedHeaders
      delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
      disarm()
    }
  })

  test('用户显式关掉隧道（DISABLE=1 / endpoint 空）→ 开关无效，照常回退（否则客户端不可用）', async () => {
    for (const setup of [
      () => {
        process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
        process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://gw.example/llm'
      },
      () => {
        delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
      },
    ]) {
      arm('0')
      setup()
      const f = wrapFetchWithLlmTunnel(inner, () => null)
      const res = await f(...req({ model: 'm', stream: false }))
      expect(await res.text()).toBe('sse-passthrough')
      expect(logs.some((l) => l.message === 'llm_tunnel_fallback_blocked')).toBe(false)
      delete process.env.LOOM_LLM_TUNNEL_DISABLE
      delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
      disarm()
    }
  })

  /**
   * improvement#43 第 5 条最初要求把 scheme 不合法也豁免掉（理由是 http 部署 + 关兜底会每条消息
   * 硬失败）。评审后回退：那条风险的根因已由 isEndpointAllowed 的同源放行消掉 —— http 部署不再
   * 产生这个 reason。剩下能走到它的都是真配置错误（https 部署误配成 ws / ws 指向别的 host），
   * 关兜底的用户要的恰恰是看见它们，所以这里必须硬失败。
   *
   * 用 https:// 而不是 ws:// 触发该 reason：bun test 下 NODE_ENV=test，ws:// 会被 isEndpointAllowed
   * 的既有逃生口放行，压不出这条 reason。两者走的是 readLlmTunnelEnv 里同一个判定分支。
   */
  test('endpoint scheme 不合法 → 硬失败暴露真配置错误，不豁免', async () => {
    arm('0')
    process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'https://gw.example/llm'
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => null)
      const res = await f(...req({ model: 'm', stream: false }))
      await expectBlocked(
        res,
        'endpoint scheme not allowed (need wss://, or same-origin ws:// on http deployment)',
        'endpoint_invalid',
      )
    } finally {
      delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
      disarm()
    }
  })

  test('限流不适用：连续多次全部落日志（联调模式每条都要看见）', async () => {
    arm('0')
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }) as any)
    await f(...req({ model: 'm', stream: false }))
    await f(...req({ model: 'm', stream: false }))
    expect(logs.length).toBe(2)
    disarm()
  })

  test('回归护栏：env 未设 / 非 "0" 时行为逐字节不变（照常回退 inner）', async () => {
    for (const env of [undefined, '', '1', 'true']) {
      arm(env)
      const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }) as any)
      const res = await f(...req({ model: 'm', stream: false }))
      expect(await res.text()).toBe('sse-passthrough')
      expect(innerCalls.length).toBe(1)
      expect(logs.map((l) => l.message)).toEqual(['llm_tunnel_fallback'])
      disarm()
    }
  })

  test('透传类回退（non-json body）不受开关约束 —— 与隧道可用性无关，关兜底也照常透传', async () => {
    arm('0')
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: true }) as any)
    const res = await f('https://api.example/v1/messages', { method: 'POST', body: 'not-json-at-all' })
    expect(await res.text()).toBe('sse-passthrough') // 不是 400：开关暴露的是「隧道没生效」，不是「请求形状不匹配」
    expect(innerCalls.length).toBe(1)
    expect(logs.map((l) => l.message)).toEqual(['llm_tunnel_fallback'])
    disarm()
  })

  test('透传类回退优先于能力门：non-json body + 隧道不可用 + 关兜底 → 仍透传，不是 400', async () => {
    // 上一条用的是 available:true，覆盖不到判定顺序。形状判别若排在 available() 之后，
    // 本例会先撞上 fallback('capability unavailable') 拿到 400 —— 一个本该正常完成的
    // 请求被开关打死，与「透传类回退不受开关约束」的不变式直接冲突。
    arm('0')
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }) as any)
    const res = await f('https://api.example/v1/messages', { method: 'POST', body: 'not-json-at-all' })
    expect(res.status).not.toBe(400)
    expect(await res.text()).toBe('sse-passthrough')
    expect(innerCalls.length).toBe(1)
    expect(logs.some((l) => l.message === 'llm_tunnel_fallback_blocked')).toBe(false)
    disarm()
  })

  test('回归护栏：未配置隧道 + 兜底开启 → 照常静默透传，不记日志', async () => {
    arm(undefined)
    const f = wrapFetchWithLlmTunnel(inner, () => null)
    await f(...req({ model: 'm', stream: false }))
    expect(innerCalls.length).toBe(1)
    expect(logs.length).toBe(0)
    disarm()
  })
})

import { drainSdkEvents } from '../../../utils/sdkEventQueue.js'
import { resetTunnelUnavailableNoticeForTest } from '../tunnelFetch.js'
import { getIsInteractive, setIsInteractive } from '../../../bootstrap/state.js'

/**
 * spec 2026-07-31 workspace-id-spawn-race §4.3：隧道静默失效必须对用户可见。
 * 回落老 SSE 接口时请求照常成功、UI 与正常状态毫无区别，此前只在会话日志留一条 warn ——
 * 正是 workspace_id 竞态那类问题只能靠翻 jsonl 才发现的原因。
 */
describe('隧道静默失效 → 带外 error_notice', () => {
  const inner = async () => new Response('{}', { status: 200 })
  const req = (): [string, RequestInit] => [
    'https://api.anthropic.com/v1/messages',
    { method: 'POST', body: JSON.stringify({ model: 'm', stream: false }) },
  ]

  function armNotice(env: Record<string, string | undefined>): void {
    prevInteractive = getIsInteractive()
    drainSdkEvents()
    resetTunnelUnavailableNoticeForTest()
    resetSharedLlmTunnelPoolForTest()
    setIsInteractive(false) // 非交互（headless/streaming）下 enqueueSdkEvent 才生效
    for (const k of [
      'LOOM_LLM_TUNNEL_DISABLE',
      'LOOM_LLM_TUNNEL_ENDPOINT',
      'LOOM_WORKSPACE_ID',
      'LOOM_API_CUSTOM_HEADERS',
      'LOOM_LLM_TUNNEL_FALLBACK',
    ]) delete process.env[k]
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v
  }

  function disarmNotice(): void {
    resetTunnelUnavailableNoticeForTest()
    resetSharedLlmTunnelPoolForTest()
    drainSdkEvents()
    setIsInteractive(prevInteractive)
  }

  let prevInteractive = getIsInteractive()

  test('workspace_id 缺失（本次 bug 的现场）→ 发一帧 error_notice', async () => {
    armNotice({
      LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/loom/ade/82/worker/api/acp/connect',
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-1',
    })
    await wrapFetchWithLlmTunnel(inner, () => null)(...req())
    const events = drainSdkEvents()
    const notice = events.find((e) => (e as { subtype?: string }).subtype === 'error_notice')
    expect(notice).toBeDefined()
    expect(notice!).toMatchObject({
      type: 'system',
      subtype: 'error_notice',
      error_code: 'llm_tunnel_unavailable',
      severity: 'warning',
    })
    expect(String((notice! as unknown as { message: string }).message)).toContain('LOOM_WORKSPACE_ID')
    disarmNotice()
  })

  test('用户显式关掉隧道（endpoint missing / disabled）→ 不提示，那是他自己的选择', async () => {
    armNotice({})
    await wrapFetchWithLlmTunnel(inner, () => null)(...req())
    expect(drainSdkEvents().length).toBe(0)

    armNotice({ LOOM_LLM_TUNNEL_DISABLE: '1', LOOM_LLM_TUNNEL_ENDPOINT: 'wss://x/y' })
    await wrapFetchWithLlmTunnel(inner, () => null)(...req())
    expect(drainSdkEvents().length).toBe(0)
    disarmNotice()
  })

  test('同一 thread 只提示一次（可用性是 spawn 期静态结论，不会中途变化）', async () => {
    armNotice({
      LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/y',
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-1',
    })
    const f = wrapFetchWithLlmTunnel(inner, () => null)
    await f(...req())
    await f(...req())
    await f(...req())
    expect(drainSdkEvents().filter((e) => (e as { subtype?: string }).subtype === 'error_notice').length).toBe(1)
    disarmNotice()
  })

  /**
   * codex R4 P2：env 齐备但**运行期**失效（能力探测失败 / in-flight 失效）同样静默走老 SSE。
   * 这两条路径下 readLlmTunnelEnv() 返回 ok，只按 env 取原因发不出帧，必须用实际失败原因。
   */
  test('能力探测失败（env 齐备）→ 用实际原因发一帧', async () => {
    armNotice({
      LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/y',
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-1',
      LOOM_WORKSPACE_ID: 'workspace_abc',
    })
    await wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: false }) as any)(...req())
    const notice = drainSdkEvents().find((e) => (e as { subtype?: string }).subtype === 'error_notice')
    expect(notice).toBeDefined()
    expect(notice!).toMatchObject({ error_code: 'llm_tunnel_unavailable', severity: 'warning' })
    expect(String((notice! as unknown as { message: string }).message)).toContain('capability unavailable')
    disarmNotice()
  })

  test('in-flight 失效（available 与 complete 之间的窗口）→ 同样发一帧', async () => {
    armNotice({
      LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/y',
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-1',
      LOOM_WORKSPACE_ID: 'workspace_abc',
    })
    const client = fakeClient({
      available: true,
      run: async () => {
        throw new LlmTunnelUnavailable('gone')
      },
    })
    await wrapFetchWithLlmTunnel(inner, () => client as any)(...req())
    const notice = drainSdkEvents().find((e) => (e as { subtype?: string }).subtype === 'error_notice')
    expect(notice).toBeDefined()
    expect(String((notice! as unknown as { message: string }).message)).toContain('mid-flight')
    disarmNotice()
  })

  test('形状类透传（non-json body）不发通知——那不是「隧道没生效」', async () => {
    armNotice({
      LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/y',
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-1',
      LOOM_WORKSPACE_ID: 'workspace_abc',
    })
    await wrapFetchWithLlmTunnel(inner, () => fakeClient({ available: true }) as any)(
      'https://api.anthropic.com/v1/messages',
      { method: 'POST', body: 'not-json' },
    )
    expect(drainSdkEvents().length).toBe(0)
    disarmNotice()
  })

  test('隧道正常可用时不发通知', async () => {
    armNotice({
      LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/y',
      LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-1',
      LOOM_WORKSPACE_ID: 'workspace_abc',
    })
    // client 非 null = 隧道已启用，根本走不到通知分支
    await wrapFetchWithLlmTunnel(inner, () => null)(...req())
    // 注：getClient 仍注入 null 以避免真实建连；此处断言的是 env 完备时不产生通知
    expect(drainSdkEvents().length).toBe(0)
    disarmNotice()
  })
})

// ── 多模态：出站图片门控的总闸（codex R3 P2） ────────────────────────────────
import {
  createBaseModelFirstContext,
  runInBaseModelFirstRequest,
  runInParseRequest,
} from '../../multimodal/parseRequestContext.js'
import { isMultimodalBaseModelUnsupportedApiError } from '../../multimodal/errorContract.js'

describe('隧道出站图片总闸', () => {
  const imgMsg = {
    role: 'user',
    content: [
      { type: 'text', text: 'q' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ],
  }
  const captureBody = () => {
    let sent: any = null
    let purpose: string | undefined
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (body: any, options) => {
        sent = body
        purpose = options.purpose
        return { body: { id: 'c1', model: 'm', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] } }
      },
    }) as any)
    return { f, sent: () => sent, purpose: () => purpose }
  }

  test('当前模型已拒图且辅助能力 unsupported：旁路请求剥离原图并提示未配置多模态', async () => {
    // 上游两处调用点门控（queryModel / sideQuery）覆盖不住 tokenEstimation 的
    // countTokensViaHaikuFallback —— 它直调 beta.messages.create，是 /context 的必经路径。
    // 这条断言钉的是「隧道出站的唯一收口上有闸」，与调用方无关。
    resetMultimodalCapabilityForTest()
    __setMultimodalSupportForTest('unsupported')
    try {
      markBaseModelImageUnsupported('m')
      const { f, sent, purpose } = captureBody()
      await f(...req({ model: 'm', stream: false, messages: [imgMsg] }))
      expect(JSON.stringify(sent())).not.toContain('image_url')
      expect(JSON.stringify(sent())).toContain('未配置多模态') // 换成了可自解释的占位
      expect(purpose()).toBeUndefined()
    } finally {
      resetMultimodalCapabilityForTest()
    }
  })

  test('当前模型已拒图且辅助能力 unknown：原图沿用 unknown 策略出站，不携带首试 purpose', async () => {
    resetMultimodalCapabilityForTest()
    __setMultimodalSupportForTest('unknown')
    try {
      markBaseModelImageUnsupported('m')
      const { f, sent, purpose } = captureBody()
      await f(...req({ model: 'm', stream: false, messages: [imgMsg] }))
      expect(JSON.stringify(sent())).toContain('image_url')
      expect(purpose()).toBeUndefined()
    } finally {
      resetMultimodalCapabilityForTest()
    }
  })

  test('supported 且未进入首试或解析作用域：剥离原图且不携带首试 purpose', async () => {
    // 走到这里 = 编排器漏了这条出站路径。放行的代价不是「模型多看一张图」，而是服务端
    // has_image 命中、整个请求被静默换成多模态模型。countTokensViaHaikuFallback（/context
    // 必经）就是一条真实的漏网路径 —— 它直调 SDK、不经 queryLoop。
    resetMultimodalCapabilityForTest()
    __setMultimodalSupportForTest('supported')
    try {
      const { f, sent, purpose } = captureBody()
      await f(...req({ model: 'm', stream: false, messages: [imgMsg] }))
      expect(JSON.stringify(sent())).not.toContain('image_url')
      expect(JSON.stringify(sent())).toContain('未经两阶段解析')
      expect(purpose()).toBeUndefined()
    } finally {
      resetMultimodalCapabilityForTest()
    }
  })

  test('supported 且在解析请求作用域内：图必须原样出站，否则两阶段整体失效', async () => {
    resetMultimodalCapabilityForTest()
    __setMultimodalSupportForTest('supported')
    try {
      const { f, sent } = captureBody()
      await runInParseRequest(async () => {
        await f(...req({ model: 'm', stream: false, messages: [imgMsg] }))
      })
      expect(JSON.stringify(sent())).toContain('image_url')
    } finally {
      resetMultimodalCapabilityForTest()
    }
  })
})

// ── 多模态：服务端 -32052 → 不可重试 422（2026-08-05 单阶段方案） ──────────────
describe('-32052 → 422 不可重试', () => {
  test('not_configured：422 透传 reason/detail，不上抛（故不触发连接错误重试）', async () => {
    innerCalls.length = 0
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new LlmTunnelRpcError(
          -32052,
          { reason: 'not_configured', detail: 'ADE未配置多模态模型，请在个人设置中修改ADE配置或联系管理员配置多模态模型' },
          'multimodal model not configured for this ADE',
        )
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: false }))
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.error.type).toBe('multimodal_error')
    expect(body.error.reason).toBe('not_configured')
    expect(body.error.detail).toContain('ADE未配置多模态模型')
    expect(innerCalls.length).toBe(0)
  })

  test('缺 reason → 不合成 422，原样上抛走通用重试路径', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new LlmTunnelRpcError(-32052, {}, 'multimodal error')
      },
    }) as any)
    // 合成 422 的唯一目的是压掉重试，而"该不该压"取决于错误是否确定性——只有 not_configured
    // 是已知确定性的。对缺失 / 未来新增 reason 替服务端断言"不可重试"没有依据（codex R4 P2）。
    await expect(f(...req({ model: 'm', stream: false }))).rejects.toThrow(/multimodal error/)
  })

  test('not_configured 的 422 体能被 SDK 侧回读认出（决定聊天正文里是可读文案还是裸 JSON）', async () => {
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async () => {
        throw new LlmTunnelRpcError(-32052, { reason: 'not_configured', detail: 'x' }, 'multimodal model not configured')
      },
    }) as any)
    const res = await f(...req({ model: 'm', stream: false }))
    // SDK 把 422 抛成 APIError 时实例身份已丢，只剩响应体 JSON 折进 message —— 回读只能匹配
    // 这个形状。这条断言把「合成端的字段名」与「回读端的匹配片段」钉在一起，任一侧改名即红。
    const body = await res.text()
    expect(isMultimodalNotConfiguredApiError(new Error(`422 ${body}`))).toBe(true)
  })

  test('base_model_unsupported：流前合成 422 + 流中合成 SSE event:error 均保留 reason，且不触发 handleMultimodalNotConfigured 降级或通知', async () => {
    resetMultimodalCapabilityForTest()
    __setMultimodalSupportForTest('supported')
    drainSdkEvents()
    try {
      // 1) 流前（首帧前）返回 -32052 base_model_unsupported → 422
      const fPre = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async () => {
          throw new LlmTunnelRpcError(
            -32052,
            { reason: 'base_model_unsupported', detail: 'base model rejected image_url' },
            'base model does not support image input',
          )
        },
      }) as any)
      const resPre = await fPre(...req({ model: 'm', stream: true }))
      expect(resPre.status).toBe(422)
      const textPre = await resPre.text()
      expect(isMultimodalBaseModelUnsupportedApiError(new Error(`422 ${textPre}`))).toBe(true)
      expect(isMultimodalNotConfiguredApiError(new Error(`422 ${textPre}`))).toBe(false)

      // 2) 流中（例如收到保活帧后）返回 -32052 base_model_unsupported → SSE event:error 保留 reason
      const fMid = wrapFetchWithLlmTunnel(inner, () => fakeClient({
        run: async (_body, o) => {
          o.onChunk!({ choices: [{ index: 0, delta: {}, finish_reason: null }] }) // 保活空帧
          throw new LlmTunnelRpcError(
            -32052,
            { reason: 'base_model_unsupported', detail: 'mid-stream image rejected' },
            'base model does not support image input',
          )
        },
      }) as any)
      const resMid = await fMid(...req({ model: 'm', stream: true }))
      expect(resMid.status).toBe(200)
      const sseText = await resMid.text()
      expect(sseText).toContain('event: error')
      expect(isMultimodalBaseModelUnsupportedApiError(new Error(sseText))).toBe(true)

      // 关键边界：不得触发 sticky not_configured 降级或 multimodal_not_configured 通知
      expect( drainSdkEvents().filter((e: any) => e.subtype === 'error_notice') ).toHaveLength(0)
    } finally {
      resetMultimodalCapabilityForTest()
      drainSdkEvents()
    }
  })

  test('purpose=base_model_first 仅在 runInBaseModelFirstRequest 作用域且出站 OpenAI 载荷确实含 image_url 时附带', async () => {
    resetMultimodalCapabilityForTest()
    __setMultimodalSupportForTest('supported')
    const seenPurposes: Array<string | undefined> = []
    const f = wrapFetchWithLlmTunnel(inner, () => fakeClient({
      run: async (_body, o) => {
        seenPurposes.push(o.purpose)
        return {
          body: {
            id: 'c1',
            model: 'm',
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
          },
        }
      },
    }) as any)
    try {
      const imgMessage = {
        role: 'user',
        content: [
          { type: 'text', text: 'look' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        ],
      }
      // 1) baseModelFirst 作用域内 + 含图 → purpose='base_model_first'，且 ctx.carriedImages=true
      const ctxWithImg = createBaseModelFirstContext()
      await runInBaseModelFirstRequest(async () => {
        await f(...req({ model: 'm', stream: false, messages: [imgMessage] }))
      }, ctxWithImg)
      expect(ctxWithImg.carriedImages).toBe(true)

      // 2) baseModelFirst 作用域内 + 纯文本（或仅含被剥离的 PDF document）→ 不带 purpose，carriedImages=false
      const ctxTextOnly = createBaseModelFirstContext()
      await runInBaseModelFirstRequest(async () => {
        await f(...req({ model: 'm', stream: false, messages: [{ role: 'user', content: 'hello' }] }))
      }, ctxTextOnly)
      expect(ctxTextOnly.carriedImages).toBe(false)

      // 3) 阶段一 runInParseRequest 作用域内 + 含图 → 不带 purpose='base_model_first'
      await runInParseRequest(async () => {
        await f(...req({ model: 'm', stream: false, messages: [imgMessage] }))
      })

      expect(seenPurposes).toEqual(['base_model_first', undefined, undefined])
    } finally {
      resetMultimodalCapabilityForTest()
    }
  })
})

describe('legacy -32050 基座拒图兼容', () => {
  const messages = [{ role: 'user', content: [
    { type: 'text', text: 'describe the image' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
  ] }]
  const rejection = 'VLLMException: model is not a multimodal model'

  afterEach(() => {
    resetMultimodalCapabilityForTest()
    drainSdkEvents()
  })

  test.each([
    { stream: false, keepalive: false },
    { stream: true, keepalive: false },
    { stream: true, keepalive: true },
  ])('带图首试将明确旧拒图归一化，stream=$stream keepalive=$keepalive', async ({ stream, keepalive }) => {
    __setMultimodalSupportForTest('supported')
    const ctx = createBaseModelFirstContext()
    const fetch = wrapFetchWithLlmTunnel(inner, () => fakeClient({ run: async (_body, options) => {
      if (keepalive) options.onChunk?.({ choices: [{ index: 0, delta: {}, finish_reason: null }] })
      throw new LlmTunnelUpstreamError(400, { error: { message: rejection }, futureField: 'ignored' })
    } }))
    const response = await runInBaseModelFirstRequest(() => fetch(...req({ model: 'm', stream, messages })), ctx)
    expect(response.status).toBe(keepalive ? 200 : 422)
    expect(isMultimodalBaseModelUnsupportedApiError(new Error(await response.text()))).toBe(true)
    expect(ctx.error).toMatchObject({ reason: 'base_model_unsupported', status: 400, detail: rejection })
    expect(drainSdkEvents().filter(event => event.subtype === 'error_notice')).toHaveLength(0)
  })

  test.each(['outside', 'parse', 'text-only'] as const)('不改变 %s 请求的旧错误', async mode => {
    __setMultimodalSupportForTest('supported')
    const fetch = wrapFetchWithLlmTunnel(inner, () => fakeClient({ run: async () => {
      throw new LlmTunnelUpstreamError(400, { error: { message: rejection } })
    } }))
    const send = () => fetch(...req({ model: 'm', stream: false,
      messages: mode === 'text-only' ? [{ role: 'user', content: 'text only' }] : messages }))
    const response = mode === 'parse' ? await runInParseRequest(send)
      : mode === 'text-only' ? await runInBaseModelFirstRequest(send) : await send()
    expect(response.status).toBe(400)
    expect(isMultimodalBaseModelUnsupportedApiError(new Error(await response.text()))).toBe(false)
  })

  test.each([
    { status: 401, message: rejection },
    { status: 403, message: rejection },
    { status: 429, message: rejection },
    { status: 500, message: rejection },
    { status: 400, message: 'Invalid image_url' },
    { status: 400, message: 'Unsupported image format: image/tiff' },
    { status: 400, message: 'This model does not support images larger than 20 MB' },
    { status: 400, message: 'Invalid messages: tool_call_id is missing' },
    { status: 422, message: 'Invalid model parameter' },
  ])('不将 $status / $message 误判为拒图', async ({ status, message }) => {
    __setMultimodalSupportForTest('supported')
    const ctx = createBaseModelFirstContext()
    const fetch = wrapFetchWithLlmTunnel(inner, () => fakeClient({ run: async () => {
      throw new LlmTunnelUpstreamError(status, { error: { message } })
    } }))
    const response = await runInBaseModelFirstRequest(() => fetch(...req({ model: 'm', stream: false, messages })), ctx)
    expect(response.status).toBe(status)
    expect(isMultimodalBaseModelUnsupportedApiError(new Error(await response.text()))).toBe(false)
    expect(ctx.error).toBeUndefined()
  })
})
