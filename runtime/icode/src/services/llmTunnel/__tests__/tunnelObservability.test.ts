import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  setKernelPayloadCaptureConfig,
  setKernelTraceHook,
  type KernelTraceEvent,
} from '../../../utils/traceableHttp.js'
import { LlmTunnelRpcError, LlmTunnelUpstreamError } from '../tunnelClient.js'
import { beginTunnelTrace, TUNNEL_TRACE_METHOD, TUNNEL_TRACE_PATH } from '../tunnelObservability.js'
import { clearThreadSessionId, runInThread, setThreadSessionId } from '../../../bootstrap/threadContext.js'

const traces: KernelTraceEvent[] = []

const REQUEST_BODY = '{"model":"m","stream":true}'

const INPUT = {
  traceId: 'trace-1',
  clientRequestId: 'rid-1',
  endpoint: 'wss://gw.example.com/acp',
  platformSessionId: 'psid-1',
  streaming: true,
  cacheControlCarried: false,
  requestBody: () => REQUEST_BODY,
}

beforeEach(() => {
  traces.length = 0
  setKernelTraceHook({ onTrace: (ev) => traces.push(ev) })
  setKernelPayloadCaptureConfig({ policy: 'debug', allowedHosts: [], maxBytes: 100 })
})

afterEach(() => {
  setKernelTraceHook(null)
  setKernelPayloadCaptureConfig(null)
})

const main = () => traces.filter((t) => !t.payloadOnly)
const payload = () => traces.filter((t) => t.payloadOnly)

describe('beginTunnelTrace', () => {
  test('成功流式：首信号产主 trace(200)，finish 补 payloadOnly 报文', () => {
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    expect(main().length).toBe(1)
    expect(main()[0]).toMatchObject({
      traceId: 'trace-1',
      method: TUNNEL_TRACE_METHOD,
      urlHost: 'gw.example.com',
      urlPath: TUNNEL_TRACE_PATH,
      statusCode: 200,
      attempt: 1,
    })
    expect(payload().length).toBe(0)

    r.addResponse('event: message_start\n\n')
    r.finish({ stopReason: 'end_turn' })
    expect(payload().length).toBe(1)
    const cap = payload()[0].payloadCapture!
    expect(cap.requestBody).toBe(REQUEST_BODY)
    expect(cap.responseBody).toContain('message_start')
    expect(cap.requestHeaders['x-client-request-id']).toBe('rid-1')
    expect(cap.requestHeaders['x-loom-tunnel-session-id']).toBe('psid-1')
    expect(cap.requestHeaders['x-loom-tunnel-dialect']).toBe('openai')
    expect(cap.requestHeaders['x-loom-tunnel-cache-control']).toBe('stripped')
    expect(cap.responseHeaders['x-loom-tunnel-stop-reason']).toBe('end_turn')
    expect(cap.responseHeaders['content-type']).toBe('text/event-stream; charset=utf-8')
  })

  test('noteFrameParams 送到时落真身 params：报文里能直接看到平台会话 id 与 _meta', () => {
    const r = beginTunnelTrace(INPUT)
    r.noteFrameParams({
      sessionId: 'session_srv_abc',
      body: { model: 'm', messages: [{ role: 'user', content: 'q' }], stream: true },
      _meta: { clientRequestId: 'rid-1', traceId: 'trace-1', workspaceId: 'ws-1' },
    })
    r.firstSignal()
    r.finish()
    const captured = JSON.parse(payload()[0].payloadCapture!.requestBody)
    // 会话身份直接可读，不必再去比对合成 header
    expect(captured.sessionId).toBe('session_srv_abc')
    expect(captured._meta).toMatchObject({ clientRequestId: 'rid-1', traceId: 'trace-1' })
    expect(captured.body.messages[0]).toEqual({ role: 'user', content: 'q' })
    // 兜底体（transport 未走到帧构造时才用）不该顶掉真身
    expect(payload()[0].payloadCapture!.requestBody).not.toBe(REQUEST_BODY)
  })

  test('合成 header 的会话 id 与正文同源：池化时不留首 client 的陈旧代表值', () => {
    // 池的 platformSessionIdForTrace() 固定取 clients[0]，而请求派给哪个 client 是 complete()
    // 时才定的。正文改记真身 params 后，若 header 仍用代表值，同一条 network_detail 里会出现
    // 两个不同会话 id，排查者无从判断哪个为真。
    const r = beginTunnelTrace({ ...INPUT, platformSessionId: 'session-first-client' })
    r.noteFrameParams({ sessionId: 'session-actual-client', body: { model: 'm' }, _meta: {} })
    r.firstSignal()
    r.finish()
    const cap = payload()[0].payloadCapture!
    expect(cap.requestHeaders['x-loom-tunnel-session-id']).toBe('session-actual-client')
    expect(JSON.parse(cap.requestBody).sessionId).toBe('session-actual-client')
  })

  test('帧未构造时 header 回落池的代表值（总比空着强）', () => {
    const r = beginTunnelTrace({ ...INPUT, platformSessionId: 'session-first-client' })
    r.fail(new Error('connect refused'))
    expect(main()[0].errorPayload!.requestHeaders['x-loom-tunnel-session-id']).toBe('session-first-client')
  })

  test('帧未构造就失败（连接失败 / 排队期 abort）：回落到转换后 body，报文行不留空', () => {
    const r = beginTunnelTrace(INPUT)
    r.fail(new Error('connect refused'))
    expect(main()[0].errorPayload!.requestBody).toBe(REQUEST_BODY)
  })

  test('requestBody 惰性：采集关闭的正常收尾一次都不序列化', () => {
    setKernelPayloadCaptureConfig({ policy: 'off', allowedHosts: [], maxBytes: 100 })
    let calls = 0
    const r = beginTunnelTrace({ ...INPUT, requestBody: () => { calls++; return REQUEST_BODY } })
    r.firstSignal()
    r.addResponse('event: message_start\n\n')
    r.finish({ stopReason: 'end_turn' })
    expect(calls).toBe(0)
  })

  test('requestBody 只序列化一次：fail 路的 errorPayload 与 payloadCapture 共用缓存', () => {
    let calls = 0
    const r = beginTunnelTrace({ ...INPUT, requestBody: () => { calls++; return REQUEST_BODY } })
    r.fail(new LlmTunnelUpstreamError(500, { error: { message: 'boom' } }))
    expect(calls).toBe(1)
    expect(main()[0].errorPayload!.requestBody).toBe(REQUEST_BODY)
    expect(payload()[0].payloadCapture!.requestBody).toBe(REQUEST_BODY)
  })

  test('requestBody 求值抛错不上控制流：按空串收场，其余字段照常落盘', () => {
    const r = beginTunnelTrace({ ...INPUT, requestBody: () => { throw new Error('circular') } })
    r.firstSignal()
    r.finish()
    expect(payload().length).toBe(1)
    expect(payload()[0].payloadCapture!.requestBody).toBe('')
    expect(payload()[0].payloadCapture!.requestHeaders['x-client-request-id']).toBe('rid-1')
  })

  test('首信号前上游错：主 trace 带真实 status 与 http-4xx 分档', () => {
    const r = beginTunnelTrace(INPUT)
    r.fail(new LlmTunnelUpstreamError(429, { error: { message: 'rate limited' } }, 1000))
    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(429)
    expect(main()[0].errorKind).toBe('http-4xx')
    expect(main()[0].errorDetail).toContain('rate limited')
  })

  test('首信号前 RPC 错：无 statusCode，errorKind=unknown，detail 带 rpc 码', () => {
    const r = beginTunnelTrace(INPUT)
    r.fail(new LlmTunnelRpcError(-32601, undefined, 'method not found'))
    expect(main()[0].statusCode).toBeUndefined()
    expect(main()[0].errorKind).toBe('unknown')
    expect(main()[0].errorDetail).toContain('-32601')
  })

  test('首信号前 abort / timeout 走 classifyErrorKind', () => {
    const a = beginTunnelTrace(INPUT)
    a.fail(new Error('aborted while queued'))
    expect(main()[0].errorKind).toBe('abort')

    traces.length = 0
    const t = beginTunnelTrace(INPUT)
    t.fail(new Error('llm tunnel timeout after 15000ms'))
    expect(main()[0].errorKind).toBe('timeout')
  })

  test('首信号后失败：不重复写主 trace，错误落到 stop-reason', () => {
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    r.addResponse('event: content_block_delta\n\n')
    r.fail(new Error('socket closed'))
    expect(main().length).toBe(1)
    expect(main()[0].statusCode).toBe(200)
    expect(payload().length).toBe(1)
    expect(payload()[0].payloadCapture!.responseHeaders['x-loom-tunnel-stop-reason']).toContain('socket closed')
  })

  test('幂等：重复 firstSignal / finish / fail 只生效一次', () => {
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    r.firstSignal()
    r.finish()
    r.finish()
    r.fail(new Error('late'))
    expect(main().length).toBe(1)
    expect(payload().length).toBe(1)
  })

  test('正文按 maxBytes + 1KB slack 截断，超限后只计数不累积', () => {
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    for (let i = 0; i < 100; i++) r.addResponse('x'.repeat(100))
    r.finish()
    const cap = payload()[0].payloadCapture!
    expect(cap.responseBody!.length).toBe(100 + 1024) // maxBytes(100) + SLACK(1024)
    expect(cap.responseHeaders['x-loom-tunnel-frames']).toBe('100')
  })

  test('正文上限按 UTF-8 字节而非 UTF-16 码元（全中文不得放大 3 倍）', () => {
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    for (let i = 0; i < 100; i++) r.addResponse('中'.repeat(100)) // 100 码元 = 300 字节/帧
    r.finish()
    const body = payload()[0].payloadCapture!.responseBody!
    expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(100 + 1024) // maxBytes + SLACK
    expect(body).not.toContain('�') // 截断落在字符边界，不产替换符
  })

  test('采集关闭（policy=off）：仍产主 trace，不产 payload', () => {
    setKernelPayloadCaptureConfig({ policy: 'off', allowedHosts: [], maxBytes: 8192 })
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    r.addResponse('should not be kept')
    r.finish()
    expect(main().length).toBe(1)
    expect(payload().length).toBe(0)
  })

  test('hook 抛错 / 未装载都不上抛（日志副作用绝不上控制流）', () => {
    setKernelTraceHook({
      onTrace: () => {
        throw new Error('hook boom')
      },
    })
    const r = beginTunnelTrace(INPUT)
    expect(() => {
      r.firstSignal()
      r.addResponse('a')
      r.finish()
    }).not.toThrow()

    setKernelTraceHook(null)
    const r2 = beginTunnelTrace(INPUT)
    expect(() => {
      r2.firstSignal()
      r2.fail(new Error('x'))
    }).not.toThrow()
  })

  test('首信号前失败：content-type 按实际交付形态写 application/json，不谎报 SSE', () => {
    const r = beginTunnelTrace(INPUT) // streaming: true
    r.fail(new LlmTunnelUpstreamError(429, { error: { message: 'x' } }))
    // 调用方此刻拿到的是 upstreamErrorResponse 的 JSON —— 写 text/event-stream 会误导排查者
    expect(payload()[0].payloadCapture!.responseHeaders['content-type']).toBe('application/json')
  })

  test('首信号后失败：流已开始，content-type 仍是 SSE', () => {
    const r = beginTunnelTrace(INPUT)
    r.firstSignal()
    r.addResponse('event: content_block_delta\n\n')
    r.fail(new Error('socket closed'))
    expect(payload()[0].payloadCapture!.responseHeaders['content-type']).toBe('text/event-stream; charset=utf-8')
  })

  /**
   * SSE 直连路的主 trace 在响应头到达的**同步栈**里 emit，天然不需要 pin 会话；隧道路把它改成
   * 由 socket 回调 / 脱离 turn 的 pump 触发（消费方 body.cancel() 不 abort signal，pump 可能在
   * thread.stop 之后才收尾），届时 threadSessionIds 映射已被 teardownThread 删掉 —— 只回放
   * ctx 不够，必须把**解析后的字符串**带在事件上（内部 sweep 同族第 1 条）。
   */
  test('主 trace 也带 threadSessionId（不只 payloadOnly）——脱离 turn 收尾时才不落 _orphan', () => {
    setThreadSessionId('T-obs', 'sess-obs')
    try {
      const r = runInThread({ threadId: 'T-obs', turnGeneration: 1 }, () => beginTunnelTrace(INPUT))
      // 模拟脱离 turn 之后才收尾：映射已被 teardownThread 清掉
      clearThreadSessionId('T-obs')
      r.firstSignal()
      r.finish()
      expect(main()[0].threadSessionId).toBe('sess-obs')
      expect(payload()[0].threadSessionId).toBe('sess-obs')
    } finally {
      clearThreadSessionId('T-obs')
    }
  })

  test('非法 endpoint 不抛错，host 降级为 unknown', () => {
    const r = beginTunnelTrace({ ...INPUT, endpoint: 'not-a-url' })
    r.firstSignal()
    expect(main()[0].urlHost).toBe('unknown')
  })
})
