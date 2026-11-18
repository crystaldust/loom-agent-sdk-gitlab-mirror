import { describe, expect, test } from 'bun:test'
import { APIConnectionError, APIError } from '@anthropic-ai/sdk'
import { Stream } from '@anthropic-ai/sdk/streaming.mjs'
import {
  EMPTY_STREAM_ERROR_TYPE,
  EmptyStreamError,
  formatEmptyStreamDiagnostics,
  isEmptyStreamApiError,
  isEmptyStreamError,
} from '../emptyStream.js'
import { completionFromResult, OpenAiChunkAccumulator } from '../chunkAccumulator.js'
import { TUNNEL_GATEWAY_ERROR_TYPE } from '../gatewayError.js'
import { OpenAiToAnthropicStream } from '../stream.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'
import { TRUNCATED_STREAM_ERROR_TYPE } from '../truncation.js'

/**
 * 2026-08-06 事故形态（会话 e840dca1，trace ba083ddf / a91fa4d4）：流式请求 HTTP 200、RPC
 * 干净 resolve，但整条流零内容帧。客户端此前把它归进 fallbackCause='other' → 回落非流式 →
 * 3 次各约 70s 无响应，每轮白等 3.5~4 分钟，最终文案还是与根因无关的
 * 「Unable to connect to API. Check your internet connection」。
 *
 * 服务端侧核实（adeworker origin/dev c675d0e0）：上游给了 200 与 finish_reason 也产出了
 * chunk，但 chunk_converter.py 只 join `type=="text"` 的内容块，推理块被丢弃 → delta 恒为
 * `{"role":"assistant"}` → llm_call_engine.py 的下发闸门（只认 content / tool_calls）恒不满足
 * → 一帧不发，直落合成 final_chunk。
 *
 * 丢弃 reasoning 是服务端既定决策（非待修缺陷），且服务端侧不做治本改动（2026-08-06 决定：
 * 非必须），故「模型只输出推理块就收尾」的轮次必然产出零内容流 —— 本类会常态复发，且重发
 * 能否救回取决于模型这次采样出不出 text。这正是它只配自己那本一次预算
 * （LOOM_STREAM_EMPTY_MAX_RETRIES）、且预算耗尽后直接失败不回落非流式的依据。
 */
describe('empty stream 判定（四件套）', () => {
  test('isEmptyStreamError 只认 EmptyStreamError 实例', () => {
    expect(isEmptyStreamError(new EmptyStreamError('x'))).toBe(true)
    expect(isEmptyStreamError(new Error('[llmTunnel] stream rebuild failed: no content frames'))).toBe(false)
    expect(isEmptyStreamError(null)).toBe(false)
    expect(isEmptyStreamError(undefined)).toBe(false)
  })

  test('isEmptyStreamApiError 三种包装形态都认（实例 / cause / message 里的 type 片段）', () => {
    const err = new EmptyStreamError('[llmTunnel] stream rebuild failed: no content frames')
    expect(isEmptyStreamApiError(err)).toBe(true)
    // 首帧前失败：tunnelFetch 原样上抛 → SDK 包 APIConnectionError（cause 保真）
    expect(isEmptyStreamApiError(new APIConnectionError({ message: 'Connection error.', cause: err }))).toBe(true)
    // 首帧后失败：错误经 SSE error 帧交给 SDK，实例身份已丢，只剩错误体 JSON 折进 message
    expect(isEmptyStreamApiError(new Error(`{"type":"${EMPTY_STREAM_ERROR_TYPE}","message":"no content frames"}`))).toBe(true)
  })

  test('isEmptyStreamApiError 不误吞其它失败类（截断 / 网关 / 普通 api_error）', () => {
    expect(isEmptyStreamApiError(new Error(`{"type":"${TRUNCATED_STREAM_ERROR_TYPE}"}`))).toBe(false)
    expect(isEmptyStreamApiError(new Error(`{"type":"${TUNNEL_GATEWAY_ERROR_TYPE}"}`))).toBe(false)
    expect(isEmptyStreamApiError(new Error('{"type":"api_error","message":"socket closed"}'))).toBe(false)
    expect(isEmptyStreamApiError(undefined)).toBe(false)
  })

  test('错误文案不含 timeout 字样 —— SDK client.js:245 会把命中 /timed? ?out/i 的连接类失败换成不带 cause 的 APIConnectionTimeoutError，三条判据同时落空', () => {
    // 与 gatewayError 同一个脆点。⚠️ 必须从**真实抛错**取 message：此前这里断言的是三条
    // 手抄副本，改了 stream.ts / chunkAccumulator.ts 的文案它照样全绿，守护是装饰性的。
    const capture = (fn: () => unknown): string => {
      try {
        fn()
      } catch (e) {
        return String((e as Error).message)
      }
      throw new Error('expected the empty-content gate to throw')
    }
    // 四条零内容出口逐条覆盖；上游可控取值一律取最恶劣形态（finish_reason 直接是 'timed out'）
    const hostile = 'timed out'
    const messages = [
      capture(() => {
        const s = new OpenAiToAnthropicStream()
        s.push({ id: 'chatcmpl-x', choices: [{ index: 0, delta: {}, finish_reason: hostile }] } as any)
        return s.finish()
      }),
      capture(() => {
        const acc = new OpenAiChunkAccumulator()
        acc.feed({ id: 'chatcmpl-x', choices: [{ index: 0, delta: {}, finish_reason: hostile }] } as any)
        return acc.build()
      }),
      capture(() => completionFromResult({ stopReason: hostile })),
      capture(() =>
        completionFromResult({
          body: { id: 'chatcmpl-x', choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: hostile }] },
        }),
      ),
    ]
    for (const m of messages) {
      expect(m).not.toMatch(/timed? ?out/i)
      // scrub 只抹字样不抹信息：仍看得出这是超时类 finish_reason
      expect(m).toContain('finish_reason=tmo')
    }
  })
})

describe('formatEmptyStreamDiagnostics', () => {
  test('upstreamModel 空串 → none（= 整条流无上游产物，本类的核心判据）', () => {
    expect(formatEmptyStreamDiagnostics({ upstreamModel: '' })).toBe(' [upstream_model=none]')
    expect(formatEmptyStreamDiagnostics({ upstreamModel: 'glm-5v-turbo' })).toBe(' [upstream_model=glm-5v-turbo]')
  })

  test('upstreamModel 未传 → 字段整个不出现（result.body 路径证明不了这个结论，不许报 none 冒充）', () => {
    expect(formatEmptyStreamDiagnostics({ chunks: 0 })).toBe(' [chunks=0]')
  })

  test('finishReason 为 null → none（与「没见过 finish_reason」区分靠调用点传 ?? null）', () => {
    expect(formatEmptyStreamDiagnostics({ finishReason: null })).toBe(' [finish_reason=none]')
    expect(formatEmptyStreamDiagnostics({ finishReason: 'content_filter' })).toBe(' [finish_reason=content_filter]')
  })

  test('全空 → 空串（不产出孤零零的方括号）', () => {
    expect(formatEmptyStreamDiagnostics({})).toBe('')
  })

  test('字段齐全时顺序稳定，可直接 grep 对比两路现场', () => {
    expect(
      formatEmptyStreamDiagnostics({
        finishReason: 'stop',
        chunks: 2,
        skipped: 2,
        upstreamModel: '',
        messageId: 'chatcmpl-c52665472f454dadb3fd1a6f',
      }),
    ).toBe(' [finish_reason=stop, chunks=2, skipped=2, upstream_model=none, id=chatcmpl-c52665472f454dadb3fd1a6f]')
  })
})

describe('2026-08-06 线上形态跨 tunnelFetch → SDK 边界保真', () => {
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

  /** 线上原样：服务端保活帧 + 合成 final_chunk，两帧都不带 model */
  const replayIncident = async (_body: any, o: any) => {
    o.onChunk({ id: 'chatcmpl-c52665472f454dadb3fd1a6f', choices: [{ index: 0, delta: {}, finish_reason: null }] })
    o.onChunk({ id: 'chatcmpl-c52665472f454dadb3fd1a6f', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
    return {}
  }

  test('零内容流 → SSE error 帧带 empty type，SDK 抛 APIError 且 isEmptyStreamApiError 认得出', async () => {
    const res = await makeTunnelFetch(replayIncident)(...streamReq())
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
    expect(isEmptyStreamApiError(thrown)).toBe(true)
    // 归错类的直接后果就是走非流式回落 —— 反向钉住它不被判成另外两类
    expect(String((thrown as APIError).message)).not.toContain(TRUNCATED_STREAM_ERROR_TYPE)
    expect(String((thrown as APIError).message)).not.toContain(TUNNEL_GATEWAY_ERROR_TYPE)
  })

  test('诊断串带出现场：finish_reason / 帧计数 / upstream_model=none / chatcmpl id', async () => {
    const text = await (await makeTunnelFetch(replayIncident)(...streamReq())).text()
    expect(text).toContain(`"type":"${EMPTY_STREAM_ERROR_TYPE}"`)
    // 这五项就是 2026-08-06 只能靠 network_detail 逐帧反推才拿到的东西
    expect(text).toContain('finish_reason=stop')
    expect(text).toContain('chunks=2')
    // skipped=1 而非 2：保活帧被 isSkippableKeepaliveChunk 跳过，而 final_chunk 带 finish_reason
    // 故**不**算可跳过帧 —— 它进了状态机、定型了 message_start，只是没带内容。
    // chunks - skipped = 1 正是「有帧走完了状态机却一个内容块都没开」，这个差值本身就是判据。
    expect(text).toContain('skipped=1')
    expect(text).toContain('upstream_model=none')
    expect(text).toContain('id=chatcmpl-c52665472f454dadb3fd1a6f')
  })

  test('对照组：同样零内容但帧带 model ⇒ upstream_model 报出真实模型名（区分「上游没吐」与「服务端没转发」）', async () => {
    const text = await (
      await makeTunnelFetch(async (_b, o) => {
        o.onChunk({ id: 'chatcmpl-x', model: 'glm-5v-turbo', choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
        return {}
      })(...streamReq())
    ).text()
    expect(text).toContain('upstream_model=glm-5v-turbo')
    expect(text).toContain('finish_reason=length')
  })

  test('正常有内容的流不受影响（闸门只针对零内容，不扩大化）', async () => {
    const text = await (
      await makeTunnelFetch(async (_b, o) => {
        o.onChunk({ id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] })
        o.onChunk({ id: 'c', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        return {}
      })(...streamReq())
    ).text()
    expect(text).not.toContain(EMPTY_STREAM_ERROR_TYPE)
    expect(text).toContain('content_block_delta')
  })
})
