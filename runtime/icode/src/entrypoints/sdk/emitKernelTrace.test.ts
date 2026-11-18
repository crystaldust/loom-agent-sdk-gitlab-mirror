import { describe, expect, spyOn, test, beforeEach, afterEach } from 'bun:test'
import { redactUrlPath } from '@loom/host-protocol'
import type { KernelTraceEvent } from '../../utils/traceableHttp.js'
import { clearThreadSessionId, runInThread, setThreadSessionId } from '../../bootstrap/threadContext.js'
import * as sdkEventQueue from '../../utils/sdkEventQueue.js'
import * as sessionLogger from '../../sessionLogger.js'
import { emitKernelTrace, emitKernelTracePayload } from './emitKernelTrace.js'

const enqueued: unknown[] = []
const logged: unknown[] = []
/** 与 logged 同下标：该条实际用于**落盘路由**的 sessionId（logEvent 路记 undefined）。
 *  只断言事件体的 sessionId 会漏掉「内容对、文件写错」——!350 #7 那轮修复正是栽在这（codex R4 P2）。 */
const routes: (string | undefined)[] = []

// spyOn + mockRestore 替代此前顶层的两个 mock.module：mock.module 是进程级、跨测试文件泄漏，
// 且部分命名空间（只导出 logEvent / enqueueSdkEvent，漏 logInfo / emitTaskTerminatedSdk 等）
// 会让同进程后续加载、加载期具名 import 这些符号的文件直接 SyntaxError（实测炸过
// "Export named 'emitTaskTerminatedSdk' not found"）。spyOn 走 ESM live binding 拦到
// emitKernelTrace 内的具名调用，afterEach mockRestore 干净还原——先例注释见
// appServerNormalizer.subactivity-failclosed.test.ts。
let enqueueSpy: ReturnType<typeof spyOn>
let logSpy: ReturnType<typeof spyOn>
let logToSpy: ReturnType<typeof spyOn>

describe('emitKernelTrace', () => {
  const originalLoomSessionId = process.env.LOOM_SESSION_ID
  const originalIcodeSessionId = process.env.ICODE_SESSION_ID

  beforeEach(() => {
    enqueued.length = 0
    logged.length = 0
    routes.length = 0
    enqueueSpy = spyOn(sdkEventQueue, 'enqueueSdkEvent').mockImplementation(((event: unknown) => {
      enqueued.push(event)
    }) as never)
    logSpy = spyOn(sessionLogger, 'logEvent').mockImplementation((async (event: unknown) => {
      logged.push(event)
      routes.push(undefined)
    }) as never)
    logToSpy = spyOn(sessionLogger, 'logEventTo').mockImplementation((async (
      sessionId: string | undefined,
      event: unknown,
    ) => {
      logged.push(event)
      routes.push(sessionId)
    }) as never)
    delete process.env.LOOM_SESSION_ID
    delete process.env.ICODE_SESSION_ID
  })

  afterEach(() => {
    enqueueSpy.mockRestore()
    logSpy.mockRestore()
    logToSpy.mockRestore()
    if (originalLoomSessionId === undefined) {
      delete process.env.LOOM_SESSION_ID
    } else {
      process.env.LOOM_SESSION_ID = originalLoomSessionId
    }
    if (originalIcodeSessionId === undefined) {
      delete process.env.ICODE_SESSION_ID
    } else {
      process.env.ICODE_SESSION_ID = originalIcodeSessionId
    }
  })

  test('emits SDK kernel_trace and writes trace_request to icode session log', async () => {
    process.env.ICODE_SESSION_ID = 'session-1'
    const ev: KernelTraceEvent = {
      traceId: 'trace-1',
      method: 'POST',
      urlHost: 'api.example.com',
      urlPath: '/v1/messages',
      statusCode: 503,
      latencyMs: 1234,
      attempt: 2,
      errorKind: 'http-5xx',
      errorDetail: 'upstream Bearer secret-token failed',
      startedAtMs: 1717891208000,
    }

    emitKernelTrace(ev)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(enqueued).toEqual([
      {
        type: 'kernel_trace',
        trace_id: 'trace-1',
        method: 'POST',
        url_host: 'api.example.com',
        url_path: '/v1/messages',
        status_code: 503,
        latency_ms: 1234,
        attempt: 2,
        error_kind: 'http-5xx',
        error_detail: 'upstream *** failed',
        started_at_ms: 1717891208000,
      },
    ])
    expect(logged).toEqual([
      {
        ts: 1717891209234,
        type: 'trace_request',
        sessionId: 'session-1',
        traceId: 'trace-1',
        agentScope: 'system',
        method: 'POST',
        urlHost: 'api.example.com',
        urlPath: '/v1/messages',
        statusCode: 503,
        latencyMs: 1234,
        attempt: 2,
        errorKind: 'http-5xx',
        errorDetail: 'upstream *** failed',
      },
    ])
  })

  test('daemon thread context 下 trace_request 优先写入宿主诊断 session id', async () => {
    setThreadSessionId('thread-1', 'host-thread-session-1')
    const ev: KernelTraceEvent = {
      traceId: 'trace-thread-session',
      method: 'POST',
      urlHost: 'api.example.com',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 321,
      attempt: 1,
      startedAtMs: 1717891200000,
    }

    runInThread({ threadId: 'thread-1' }, () => emitKernelTrace(ev))
    await new Promise(resolve => setTimeout(resolve, 0))
    clearThreadSessionId('thread-1')

    expect(logged).toEqual([
      {
        ts: 1717891200321,
        type: 'trace_request',
        sessionId: 'host-thread-session-1',
        traceId: 'trace-thread-session',
        agentScope: 'system',
        method: 'POST',
        urlHost: 'api.example.com',
        urlPath: '/v1/messages',
        statusCode: 200,
        latencyMs: 321,
        attempt: 1,
      },
    ])
  })

  test('主 trace（trace_request）也按捕获的 threadSessionId 路由——隧道路可能脱离 turn 才收尾', async () => {
    clearThreadSessionId('thread-gone')
    process.env.ICODE_SESSION_ID = 'wrong-fallback-session'
    emitKernelTrace({
      traceId: 'trace-main-bound',
      method: 'WSS',
      urlHost: 'gw.example.com',
      urlPath: '/_aicoda.tech/llm/complete',
      statusCode: 200,
      latencyMs: 5,
      attempt: 1,
      startedAtMs: 1717891200000,
      threadSessionId: 'host-thread-session-2',
    })
    await new Promise((r) => setTimeout(r, 0))
    const i = logged.findIndex((e: any) => e.type === 'trace_request' && e.traceId === 'trace-main-bound')
    expect(i).toBeGreaterThanOrEqual(0)
    expect((logged[i] as any).sessionId).toBe('host-thread-session-2')
    expect(routes[i]).toBe('host-thread-session-2') // 内容与落盘路由同源
  })

  test('payloadOnly 补发用同步捕获的 threadSessionId，不因 thread.stop 清空而回落 env（review !350 #7）', async () => {
    // 模拟共享 daemon：thread.stop 已清当前 thread 会话映射，env 兜底是另一个会话（会串号）。
    clearThreadSessionId('thread-gone')
    process.env.ICODE_SESSION_ID = 'wrong-fallback-session'
    const ev: KernelTraceEvent = {
      traceId: 'trace-payload-deferred',
      method: 'POST',
      urlHost: 'api.example.com',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 100,
      attempt: 1,
      startedAtMs: 1717891200000,
      payloadOnly: true,
      threadSessionId: 'host-thread-session-1', // 响应头到达、thread 仍活时同步捕获
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: '{"q":1}',
        requestHeaders: {},
        responseBody: '{"a":2}',
        responseHeaders: {},
      },
    }

    // 落盘发生在 thread.stop 之后、完全无 thread 上下文：仍用捕获值绑定，不串到 env 会话
    emitKernelTracePayload(ev)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(logged).toHaveLength(1)
    const detail = logged[0] as { type: string; sessionId: string; traceId: string }
    expect(detail.type).toBe('network_detail')
    expect(detail.sessionId).toBe('host-thread-session-1')
    expect(detail.traceId).toBe('trace-payload-deferred')
    // 关键：捕获值必须**真的决定落盘文件**。此前只写进事件体，logEvent 的路径仍从当时的
    // ALS/env 重新解析 —— 内容写着原会话、文件却落 _orphan，那轮修复是半截的（codex R4 P2）
    expect(routes[0]).toBe('host-thread-session-1')
  })

  test('writes trace_request with host session id when stream-json host session is provided', async () => {
    process.env.LOOM_SESSION_ID = 'host-session-1'
    const ev: KernelTraceEvent = {
      traceId: 'trace-2',
      method: 'GET',
      urlHost: 'api.example.com',
      urlPath: '/slow',
      latencyMs: 2500,
      attempt: 1,
      startedAtMs: 1717891200000,
    }

    emitKernelTrace(ev)
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(logged).toEqual([
      {
        ts: 1717891202500,
        type: 'trace_request',
        sessionId: 'host-session-1',
        traceId: 'trace-2',
        agentScope: 'system',
        method: 'GET',
        urlHost: 'api.example.com',
        urlPath: '/slow',
        latencyMs: 2500,
        attempt: 1,
      },
    ])
  })

  test('errorPayload 存在时额外写 network_detail on-error，并剔除 header/body secret', async () => {
    process.env.LOOM_SESSION_ID = 'host-session-err'
    const ev = {
      traceId: 'trace-network-detail',
      method: 'POST',
      urlHost: 'api.example.com',
      urlPath: '/v1/messages?token=abc123def456',
      statusCode: 502,
      latencyMs: 20,
      attempt: 1,
      errorKind: 'http-5xx',
      errorDetail: 'bad gateway',
      startedAtMs: 1717891200000,
      errorPayload: {
        requestBody: '{"message":"Bearer abc123def456 failed"}',
        requestHeaders: {
          authorization: 'Bearer abc123def456',
          'content-type': 'application/json',
        },
        responseBody: 'x'.repeat(3000),
        responseHeaders: {
          'content-type': 'text/plain',
          'x-request-id': 'r1',
        },
      },
    } as KernelTraceEvent & {
      errorPayload: {
        requestBody: string
        requestHeaders: Record<string, string>
        responseBody: string
        responseHeaders: Record<string, string>
      }
    }

    emitKernelTrace(ev)
    await new Promise(resolve => setTimeout(resolve, 0))

    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail).toMatchObject({
      ts: 1717891200020,
      type: 'network_detail',
      sessionId: 'host-session-err',
      traceId: 'trace-network-detail',
      agentScope: 'system',
      capturePolicy: 'on-error',
      redactionVersion: 1,
      request: {
        method: 'POST',
        urlHost: 'api.example.com',
        headersRedacted: { 'content-type': 'application/json' },
      },
      response: {
        statusCode: 502,
        headersRedacted: { 'content-type': 'text/plain', 'x-request-id': 'r1' },
      },
    })
    expect(detail.request.urlPath).not.toContain('abc123def456')
    expect(detail.request.bodyPreview).toContain('***')
    expect(detail.request.bodyPreview).not.toContain('abc123def456')
    expect(detail.response.bodyPreview.length).toBeLessThanOrEqual(2048)
    expect(detail.truncated).toBe(true)
  })

  test('payloadCapture 存在时写 capturePolicy=debug 的 network_detail（不限流）', async () => {
    const ev: KernelTraceEvent = {
      traceId: 'trace-pc-1',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/loom/ade/1/v1/messages',
      statusCode: 200,
      latencyMs: 1200,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: '{"messages":[{"role":"user"}]}',
        requestHeaders: { 'content-type': 'application/json', authorization: 'Bearer secret123' },
        responseBody: '{"content":"hello"}',
        responseHeaders: { 'content-type': 'application/json' },
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail).toBeTruthy()
    expect(detail.capturePolicy).toBe('debug')
    expect(detail.request.bodyPreview).toBe('{"messages":[{"role":"user"}]}')
    expect(detail.request.headersRedacted.authorization).toBeUndefined()
    expect(detail.response.bodyPreview).toBe('{"content":"hello"}')
  })

  test('LLM 形状大请求体：bodyPreview 用结构重塑文本、重塑后落在预算内则不标 truncated、size/sha 仍按全文', async () => {
    const fullBody = `{"system":"${'S'.repeat(20_000)}","messages":[{"role":"user","content":"latest question"}]}`
    const ev: KernelTraceEvent = {
      traceId: 'trace-preview-1',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: fullBody,
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: '{"ok":1}',
        responseHeaders: { 'content-type': 'application/json' },
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail).toBeTruthy()
    // 预览 = 重塑文本：system 占位、最新消息保留（而不是头部截断留下的 system 前缀）
    expect(detail.request.bodyPreview).toMatch(/system 提示词 \d+ 字符已省略/)
    expect(detail.request.bodyPreview).toContain('latest question')
    // 重塑后是一份闭合 JSON、完整落在 8KB 预算内 → 不标 truncated。
    // 「内容有省略」由预览里的「N 字符已省略」自述，标 truncated 会让 UI 打出「已截断」，
    // 排查者以为后面还有没显示的内容（2026-07-23 用户反馈的正是这个）。
    expect(detail.truncated).toBe(false)
    expect(() => JSON.parse(detail.request.bodyPreview)).not.toThrow()
    // size / sha 按擦除后全文计算，不再被上游预截断失真
    expect(detail.request.bodySizeBytes).toBe(Buffer.byteLength(fullBody, 'utf8'))
    expect(detail.request.bodySha256).toBeTruthy()
  })

  test('重塑后仍超预算才标 truncated（尾巴真被切掉）', async () => {
    // 最新单条消息自身就 20KB > maxBytes：content 非数组无从裁剪，重塑文本必然超预算
    const fullBody = `{"system":"${'S'.repeat(20_000)}","messages":[{"role":"user","content":"${'Q'.repeat(20_000)}"}]}`
    const ev: KernelTraceEvent = {
      traceId: 'trace-preview-overflow',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: fullBody,
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: '{"ok":1}',
        responseHeaders: { 'content-type': 'application/json' },
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail.truncated).toBe(true)
    expect(Buffer.byteLength(detail.request.bodyPreview, 'utf8')).toBeLessThanOrEqual(8192)
  })

  test('summary 策略不写 bodyPreview（结构预览也不应出现），只留 size/hash 元数据', async () => {
    const fullBody = `{"system":"${'S'.repeat(20_000)}","messages":[{"role":"user","content":"latest"}]}`
    const ev: KernelTraceEvent = {
      traceId: 'trace-preview-summary',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'summary',
        maxBytes: 8192,
        requestBody: fullBody,
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: null,
        responseHeaders: {},
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail.request.bodyPreview).toBeUndefined()
    expect(detail.request.bodySizeBytes).toBeGreaterThan(0)
  })

  test('超大 body（>4MB）跳过全文 scrub/sha：size 取原文字节数、preview 用重塑文本', async () => {
    const hugeBody = `{"system":"${'S'.repeat(5 * 1024 * 1024)}","messages":[{"role":"user","content":"latest"}]}`
    const ev: KernelTraceEvent = {
      traceId: 'trace-huge-1',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: hugeBody,
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: null,
        responseHeaders: {},
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail.request.bodySizeBytes).toBe(Buffer.byteLength(hugeBody, 'utf8'))
    expect(detail.request.bodySha256).toBeUndefined()
    expect(detail.request.bodyPreview).toContain('已省略')
    // 重塑文本本身落在预算内 → 与普通结构重塑同口径，不标 truncated（省略处已自述）
    expect(detail.truncated).toBe(false)
  })

  // 私钥长度无上限：任何固定扫描窗口都堵不住足够长的 PEM（END 落窗外 → scrubSecrets 匹配不到
  // 整块 → BEGIN 连同前半截密钥漏进预览）。硬保证靠对最终预览跑「未闭合 opener → 抹到行尾」。
  // 两个长度分档验证：2KB 密钥（落在扫描窗口内，走干净 *** 替换）与 35KB 密钥（reviewer 案，
  // 密钥本身就超过 17408 字符扫描窗口、END 远在窗口外，只能靠 opener 兜底）。
  // ⚠️ 长度要按**结构重塑后**的预览算，不是按原始 body：system 折成占位后喂给 scrubbedPreviewText
  // 的是重塑文本，密钥必须 > 扫描窗口才真触发缺口。repeat=200（10KB 密钥）看着像「30KB body」
  // 却仍落在窗口内、不触发 —— 本测试上一版就是这么假绿的，reverse-verify（去掉兜底 pass 应变红）
  // 才抓出来。故按「密钥字符数 > scanChars(17408)」定 repeat=700。
  // ⚠️ body 必须是 **LLM 形状**：只有结构重塑成功（preview != null）才会走 scrubbedPreviewText
  // 这条「先裁后擦」的路径；非 LLM 形状走的是全文 scrub 再截断，本来就没有这个缺口。
  for (const [label, repeat] of [['2KB 密钥（扫描窗口内）', 40], ['35KB 密钥（远超扫描窗口，END 落窗外）', 700]] as const) {
    test(`跨预览边界的私钥仍被擦除 —— ${label}`, async () => {
      const keyChunk = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ'
      const pem = `-----BEGIN PRIVATE KEY-----\n${keyChunk.repeat(repeat)}\n-----END PRIVATE KEY-----`
      const body = JSON.stringify({
        system: 'S'.repeat(4000), // > SUMMARIZE_MIN_CHARS，触发占位 → reshaped=true
        messages: [{ role: 'user', content: pem }], // 单条无条件保留 ⇒ PEM 完整进 preview
      })
      const ev: KernelTraceEvent = {
        traceId: `trace-pem-${repeat}`,
        method: 'POST',
        urlHost: 'loom-dev.aicoda.tech',
        urlPath: '/v1/messages',
        statusCode: 200,
        latencyMs: 10,
        attempt: 1,
        startedAtMs: 1000,
        payloadCapture: {
          policy: 'debug',
          maxBytes: 1024,
          requestBody: body,
          requestHeaders: { 'content-type': 'application/json' },
          responseBody: '{"ok":1}',
          responseHeaders: { 'content-type': 'application/json' },
        },
      }
      emitKernelTrace(ev)
      await new Promise((r) => setTimeout(r, 10))
      const detail = logged.find((e: any) => e.type === 'network_detail') as any
      expect(detail.request.bodyPreview).not.toContain('BEGIN PRIVATE KEY')
      expect(detail.request.bodyPreview).not.toContain(keyChunk)
      expect(detail.request.bodyPreview).toContain('***')
    })
  }

  test('per-side truncated：只有响应体超限时请求体不被连带标截断', async () => {
    const ev: KernelTraceEvent = {
      traceId: 'trace-per-side',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: '{"short":"request"}',
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: `{"blob":"${'y'.repeat(20_000)}"}`,
        responseHeaders: { 'content-type': 'application/json' },
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    // 事件级仍是两侧的或（历史语义不变）
    expect(detail.truncated).toBe(true)
    // per-side 各自独立：请求体完整，UI 单独展示它时不该打「已截断」
    expect(detail.request.truncated).toBe(false)
    expect(detail.response.truncated).toBe(true)
  })

  test('超大 body 且无法重塑（非 LLM 形状）：落原文头部，truncated=true', async () => {
    const hugeBody = `{"blob":"${'S'.repeat(5 * 1024 * 1024)}"}`
    const ev: KernelTraceEvent = {
      traceId: 'trace-huge-2',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: hugeBody,
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: null,
        responseHeaders: {},
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    expect(detail.request.bodyPreview).not.toContain('已省略')
    expect(detail.truncated).toBe(true)
  })

  test('结构预览文本落盘前仍过 secretPatterns 擦除', async () => {
    // LLM 形状、超预算（system 占位触发重塑），最新消息里带凭证 —— 预览必须擦除
    const body = `{"system":"${'S'.repeat(4000)}","messages":[{"role":"user","content":"Bearer secret-token-abc"}]}`
    const ev: KernelTraceEvent = {
      traceId: 'trace-preview-scrub',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 900,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 1024,
        requestBody: body,
        requestHeaders: {},
        responseBody: null,
        responseHeaders: {},
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail') as any
    // 确认走的是结构预览路径（system 被占位）而非头部截断
    expect(detail.request.bodyPreview).toContain('已省略')
    expect(detail.request.bodyPreview).not.toContain('secret-token-abc')
    expect(detail.request.bodyPreview).toContain('***')
  })

  test('errorPayload 与 payloadCapture 同时存在时两类 network_detail 都落盘', async () => {
    const ev: KernelTraceEvent = {
      traceId: 'trace-error-debug',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 503,
      latencyMs: 1200,
      attempt: 1,
      errorKind: 'http-5xx',
      errorDetail: 'upstream failed',
      startedAtMs: 1000,
      errorPayload: {
        requestBody: '{"messages":[]}',
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: 'upstream failed',
        responseHeaders: { 'content-type': 'text/plain' },
      },
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: '{"messages":[]}',
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: 'upstream failed',
        responseHeaders: { 'content-type': 'text/plain' },
      },
    }

    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))

    const details = logged.filter((e: any) => e.type === 'network_detail' && e.traceId === 'trace-error-debug') as any[]
    expect(details.map((e) => e.capturePolicy).sort()).toEqual(['debug', 'on-error'])
    expect(logged.filter((e: any) => e.type === 'trace_request' && e.traceId === 'trace-error-debug')).toHaveLength(1)
  })

  test('policy=summary 时 network_detail 只留 size/hash/headers，不写 bodyPreview', async () => {
    const ev: KernelTraceEvent = {
      traceId: 'trace-summary-1',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/loom/ade/1/v1/messages',
      statusCode: 200,
      latencyMs: 100,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'summary',
        maxBytes: 8192,
        requestBody: '{"messages":[{"role":"user"}]}',
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: '{"content":"hello"}',
        responseHeaders: { 'content-type': 'application/json' },
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail' && e.traceId === 'trace-summary-1') as any
    expect(detail).toBeTruthy()
    expect(detail.capturePolicy).toBe('summary')
    expect(detail.request.bodySizeBytes).toBeGreaterThan(0)
    expect(detail.request.bodySha256).toMatch(/^[0-9a-f]{64}$/)
    expect(detail.request.headersRedacted).toEqual({ 'content-type': 'application/json' })
    expect(detail.request.bodyPreview).toBeUndefined()
    expect(detail.response.bodySizeBytes).toBeGreaterThan(0)
    expect(detail.response.bodySha256).toMatch(/^[0-9a-f]{64}$/)
    expect(detail.response.bodyPreview).toBeUndefined()
  })

  test('payloadOnly 事件只写 network_detail：不写 trace_request、不 enqueue stdout kernel_trace', async () => {
    const ev: KernelTraceEvent = {
      traceId: 'trace-payload-only',
      method: 'POST',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: '/v1/messages',
      statusCode: 200,
      latencyMs: 1200,
      attempt: 1,
      startedAtMs: 1000,
      payloadOnly: true,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: '{"q":1}',
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: '{"a":2}',
        responseHeaders: { 'content-type': 'application/json' },
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    expect(enqueued).toHaveLength(0)
    expect(logged.filter((e: any) => e.type === 'trace_request')).toHaveLength(0)
    const details = logged.filter((e: any) => e.type === 'network_detail') as any[]
    expect(details).toHaveLength(1)
    expect(details[0].traceId).toBe('trace-payload-only')
    expect(details[0].request.bodyPreview).toBe('{"q":1}')
    expect(details[0].response.bodyPreview).toBe('{"a":2}')
  })

  test('emitKernelTracePayload 直接调用同样只写 network_detail，无 payloadCapture 时 no-op', async () => {
    emitKernelTracePayload({
      traceId: 'trace-no-capture',
      method: 'GET',
      urlHost: 'x.com',
      urlPath: '/a',
      latencyMs: 1,
      attempt: 1,
      startedAtMs: 1000,
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(logged).toHaveLength(0)
    expect(enqueued).toHaveLength(0)
  })

  test('network_detail urlPath 走 host-protocol redactUrlPath：UUID 段打码 + 去 query，输出逐字节一致', async () => {
    const rawPath = '/loom/ade/550e8400-e29b-41d4-a716-446655440000/v1/messages?token=abc123def456'
    const ev: KernelTraceEvent = {
      traceId: 'trace-redact-1',
      method: 'GET',
      urlHost: 'loom-dev.aicoda.tech',
      urlPath: rawPath,
      statusCode: 200,
      latencyMs: 10,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: null,
        requestHeaders: {},
        responseBody: null,
        responseHeaders: {},
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail' && e.traceId === 'trace-redact-1') as any
    expect(detail.request.urlPath).toBe(redactUrlPath(rawPath))
    expect(detail.request.urlPath).not.toContain('550e8400')
    expect(detail.request.urlPath).not.toContain('token=')
  })

  test('策略采集的 body 凭证同样被 secretPatterns 擦除', async () => {
    const ev: KernelTraceEvent = {
      traceId: 'trace-pc-2',
      method: 'POST',
      urlHost: 'lbs.example.com',
      urlPath: '/loom/lbs/api/auth/login',
      statusCode: 200,
      latencyMs: 100,
      attempt: 1,
      startedAtMs: 1000,
      payloadCapture: {
        policy: 'debug',
        maxBytes: 8192,
        requestBody: '{"username":"ada","password":"hunter2abc"}',
        requestHeaders: { 'content-type': 'application/json' },
        responseBody: '{"token":"tok_secret_12345"}',
        responseHeaders: {},
      },
    }
    emitKernelTrace(ev)
    await new Promise((r) => setTimeout(r, 10))
    const detail = logged.find((e: any) => e.type === 'network_detail' && e.traceId === 'trace-pc-2') as any
    expect(detail.request.bodyPreview).not.toContain('hunter2abc')
    expect(detail.response.bodyPreview).not.toContain('tok_secret_12345')
  })
})
