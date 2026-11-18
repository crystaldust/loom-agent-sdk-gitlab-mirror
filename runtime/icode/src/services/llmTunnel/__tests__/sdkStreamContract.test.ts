import { describe, expect, test } from 'bun:test'
import { APIError } from '@anthropic-ai/sdk'
import { Stream } from '@anthropic-ai/sdk/streaming.mjs'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'

/** 钉死 spec §8 中途断线恢复链的前提契约：
 *  隧道首 chunk 后失败 → 合成 SSE 流以 event:error 帧收尾 → SDK Stream 迭代必抛 APIError
 *  → claude.ts 流错误捕获走非流式整请求重发（与 SSE 直连中途断流同一条恢复路径）。
 *  若 SDK 升级不再对 event:error 抛错，中途断线会被洗成"流正常截断"（截断内容当成完整
 *  回复交付，无重试无报错），本测试必须先红。 */
describe('SDK Stream 对隧道合成 error 帧的抛错契约', () => {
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

  test('首 chunk 后连接类失败 → 前序事件正常产出，随后迭代抛 APIError', async () => {
    const f = makeTunnelFetch(async (_body, o) => {
      o.onChunk({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'He' }, finish_reason: null }] })
      throw new Error('llm tunnel socket closed')
    })
    const res = await f('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true }),
    })
    expect(res.status).toBe(200)
    const stream = Stream.fromSSEResponse<{ type: string }>(res, new AbortController())
    const seen: string[] = []
    let thrown: unknown = null
    try {
      for await (const ev of stream) seen.push(ev.type)
    } catch (e) {
      thrown = e
    }
    expect(seen).toContain('message_start')
    expect(thrown).toBeInstanceOf(APIError)
    expect(String((thrown as APIError).message)).toContain('socket closed')
  })

  test('中途上游 -32050 错误 → 同样以抛 APIError 收尾（错误体保真进 message）', async () => {
    const { LlmTunnelUpstreamError } = await import('../tunnelClient.js')
    const f = makeTunnelFetch(async (_body, o) => {
      o.onChunk({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'He' }, finish_reason: null }] })
      throw new LlmTunnelUpstreamError(529, { error: { message: 'overloaded', type: 'overloaded_error' } })
    })
    const res = await f('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true }),
    })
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
  })

  /** 2026-07-30 截断修复的承重契约：截断标记必须活着穿过「SSE error 帧 → SDK APIError」这道
   *  边界，claude.ts 才能据它把恢复路由到流式重发。SDK 抛错时实例身份已丢，只剩错误体折进
   *  message —— 若某次 SDK 升级不再保真错误体，isTruncatedStreamApiError 会静默恒 false，
   *  截断从此悄悄走回非流式回落（要等完整生成才有首字节，正是要避开的最坏路径）。本测试
   *  必须先红，而不是等线上表现为"偶尔特别慢"。 */
  test('截断 error 帧 → SDK APIError，且 isTruncatedStreamApiError 认得出（标记跨 SDK 边界保真）', async () => {
    const { isTruncatedStreamApiError } = await import('../truncation.js')
    const f = makeTunnelFetch(async (_body, o) => {
      o.onChunk({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: '半截' }, finish_reason: null }] })
      return { stopReason: 'stop' } // 干净收口但无终结帧 → finish() 抛 TruncatedStreamError
    })
    const res = await f('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true }),
    })
    const stream = Stream.fromSSEResponse<{ type: string }>(res, new AbortController())
    const seen: string[] = []
    let thrown: unknown = null
    try {
      for await (const ev of stream) seen.push(ev.type)
    } catch (e) {
      thrown = e
    }
    expect(seen).toContain('message_start')
    expect(seen).not.toContain('message_delta') // 半截回答不得被收尾成完整一轮
    expect(thrown).toBeInstanceOf(APIError)
    expect(isTruncatedStreamApiError(thrown)).toBe(true)
  })

  /** Task 10 承接契约：finish() 现在对零内容帧 fail-closed 抛错（上游丢流但服务端仍正常转发
   *  收尾帧，见 stream.ts）。若 tunnelFetch 的 pump 收尾不接住这个抛错，流会永久挂起（无
   *  message_stop 也无 event:error），比改动前的静默空回复更差——本测试钉死"必须收敛为
   *  event:error 帧 → SDK 抛 APIError"，不能是挂起也不能是静默空 message。 */
  test('上游零 chunk 直接 resolve（丢流但正常收尾）→ finish() fail-closed 抛错落 event:error 帧，SDK 侧抛 APIError', async () => {
    const f = makeTunnelFetch(async (_body, _o) => {
      // 从不调用 o.onChunk：模拟上游丢流，服务端仍正常返回收尾 result（无 chat.completion 内容）
      return { stopReason: 'stop' }
    })
    const res = await f('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true }),
    })
    expect(res.status).toBe(200)
    const stream = Stream.fromSSEResponse<{ type: string }>(res, new AbortController())
    const seen: string[] = []
    let thrown: unknown = null
    try {
      for await (const ev of stream) seen.push(ev.type)
    } catch (e) {
      thrown = e
    }
    // 零 chunk：既无 message_start，也不能有任何伪造的合法收口事件（message_delta/message_stop）
    expect(seen).toEqual([])
    expect(thrown).toBeInstanceOf(APIError)
    expect(String((thrown as APIError).message)).toContain('no content frames received before completion')
  })

  /** B8 契约：合成的无签名 thinking 块（reasoning_content 只下行、无 signature_delta）必须能被
   *  SDK 累积器收进 finalMessage——若 SDK 升级开始强制 signature，本测试先红。 */
  test('B8：reasoning→text 合成流经 SDK 累积器 → finalMessage 含 thinking + text 块，无抛错', async () => {
    const f = makeTunnelFetch(async (_body, o) => {
      o.onChunk({ id: 'c1', model: 'm', choices: [{ index: 0, delta: { reasoning_content: 'let me ' }, finish_reason: null }] })
      o.onChunk({ id: 'c1', choices: [{ index: 0, delta: { reasoning_content: 'think' }, finish_reason: null }] })
      o.onChunk({ id: 'c1', choices: [{ index: 0, delta: { content: 'Hey' }, finish_reason: null }] })
      o.onChunk({ id: 'c1', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } })
      return { stopReason: 'stop' }
    })
    const res = await f('https://api.example/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true }),
    })
    expect(res.status).toBe(200)
    const events: unknown[] = []
    for await (const ev of Stream.fromSSEResponse<{ type: string }>(res, new AbortController())) events.push(ev)
    const { BetaMessageStream } = await import('@anthropic-ai/sdk/lib/BetaMessageStream')
    const jsonl = new Blob([events.map((e) => JSON.stringify(e)).join('\n')]).stream()
    const ms = BetaMessageStream.fromReadableStream(jsonl as any)
    const final: any = await ms.finalMessage()
    expect(final.content.map((b: any) => b.type)).toEqual(['thinking', 'text'])
    expect(final.content[0].thinking).toBe('let me think')
    expect(final.content[1].text).toBe('Hey')
    expect(final.stop_reason).toBe('end_turn')
  })
})
