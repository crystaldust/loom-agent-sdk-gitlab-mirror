import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { EMPTY_STREAM_ERROR_TYPE, isEmptyStreamApiError } from '../emptyStream.js'
import { TUNNEL_GATEWAY_ERROR_TYPE } from '../gatewayError.js'
import { TRUNCATED_STREAM_ERROR_TYPE } from '../truncation.js'
import { LlmTunnelClient, LlmTunnelUpstreamError, TUNNEL_SESSION_TITLE } from '../tunnelClient.js'
import { LlmTunnelPool } from '../tunnelPool.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'

/**
 * 真 socket 端到端 smoke（联调前置验证）：真 WebSocket 服务端（Bun.serve）+ 生产 socketFactory
 * （LlmTunnelClient 缺省 factory，Bun 原生 WebSocket 客户端）+ 完整 tunnelFetch 管线。
 *
 * 服务端行为逐帧对齐 adeworker feat/acp_lqs @ 171c1059（2026-07-20 服务端修复后）：
 * - connect query session_id 仅对非 session/new 方法强制（缺失 close 1000）
 * - session/new：params.get 语义、workspace 存在性校验（-32602 detail 冻结文案）、回显 sessionId
 * - initialize：连接 query 的 session_id 查会话（-32602 Session not found）、_meta.serviceMode 必填、
 *   响应无 llmTunnel 能力广告（现状）
 * - _aicoda.tech/llm/complete：流帧信封（clientRequestId+traceId 回带）→ {stopReason} 收尾；
 *   错误按 -32050（status/error/retryAfterMs）收尾
 * - session/cancel notification；{type:heartbeat} → {type:heartbeat_ack}
 *
 * 覆盖母 spec §10 验收用例的可离线子集；真实环境联调（部署版 adeworker）仍是切默认前的必要关卡。
 */

interface ConnState {
  q: { session_id: string | null; user_id: string | null }
}

interface ServerScript {
  /** 已存在的 workspace 集合（session/new 校验面） */
  workspaces: Set<string>
  /** llm/complete 的应答脚本：按调用次序取（超出复用最后一个） */
  completeScript: Array<(ws: any, frame: any) => void>
}

const received: any[] = []
const sessions = new Map<string, { client_type?: string }>()
let script: ServerScript
let server: ReturnType<typeof Bun.serve>
let endpoint = ''

function frameMeta(reqFrame: any) {
  return {
    clientRequestId: reqFrame.params?._meta?.clientRequestId,
    ...(reqFrame.params?._meta?.traceId ? { traceId: reqFrame.params._meta.traceId } : {}),
  }
}
function sendJson(ws: any, obj: unknown) {
  ws.send(JSON.stringify(obj))
}
function streamFrame(ws: any, reqFrame: any, body: unknown) {
  sendJson(ws, { jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: reqFrame.params.sessionId, body, _meta: frameMeta(reqFrame) } })
}

function handleMessage(ws: any, raw: string) {
  let msg: any
  try {
    msg = JSON.parse(raw)
  } catch {
    return
  }
  received.push({ conn: ws.data.q.session_id, msg })
  if (msg?.type === 'heartbeat' || msg?.type === 'ping') {
    sendJson(ws, { type: 'heartbeat_ack' })
    return
  }
  const method = msg.method
  const q = (ws.data as ConnState).q
  // 171c1059：query 无 session_id 且非 session/new → close 1000
  if (!q.session_id && method !== 'session/new') {
    ws.close(1000, 'Missing session_id')
    return
  }
  if (method === 'session/new') {
    const p = msg.params ?? {}
    // 12 位十六进制，与真机 `f"session_{uuid.uuid4().hex[:12]}"` 同形（下游断言按 {12} 钉死）。
    // ⚠️ 不能只 slice(2, 14)：Math.random() 的十六进制串长度不定（如 "0.27ce9de7091" 只有 11 位小数），
    // 截出来会短于 12 位 → 断言按概率随机变红（本条 2026-07-24 实测到一次）。补位后长度恒定。
    const sid = p.user_session_id || `session_${Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12)}`
    if (!p.workspace_id) {
      sendJson(ws, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params', data: { detail: 'Session/new workspace_id is empty' } } })
      return
    }
    if (!script.workspaces.has(p.workspace_id)) {
      sendJson(ws, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params', data: { detail: 'Workspace not found' } } })
      return
    }
    sessions.set(sid, { client_type: p.client_type })
    // 1ae74a2c：建会话成功后把 id 回写连接级上下文（session_state["session_id"] = new_session_id），
    // 后续 initialize / prompt / cancel 都按它查会话——客户端不传 user_session_id 时这是唯一绑定路径
    q.session_id = sid
    sendJson(ws, { jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } })
    return
  }
  if (method === 'initialize') {
    if (!sessions.has(q.session_id!)) {
      sendJson(ws, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params', data: { detail: `Session ${q.session_id} not found` } } })
      return
    }
    if (!msg.params?._meta?.serviceMode) {
      sendJson(ws, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params', data: { detail: 'Service mode not specified' } } })
      return
    }
    // acp_ade 现状：无 llmTunnel 能力广告
    sendJson(ws, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion ?? 1, agentCapabilities: { loadSession: true } } })
    return
  }
  if (method === '_aicoda.tech/llm/complete') {
    const n = received.filter((r) => r.msg.method === '_aicoda.tech/llm/complete').length - 1
    const handler = script.completeScript[Math.min(n, script.completeScript.length - 1)]
    handler(ws, msg)
    return
  }
  if (method === 'session/cancel' || method === 'session/close' || method === 'session/delete') {
    return // notification，无应答（cancel 的 {stopReason:cancelled} 收尾由 complete 脚本自行模拟）
  }
  if (msg.id !== undefined) {
    sendJson(ws, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found', data: { method } } })
  }
}

const savedEnv = new Map<string, string | undefined>()
beforeAll(() => {
  for (const k of ['LOOM_ALLOW_INSECURE_ACP', 'NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy']) savedEnv.set(k, process.env[k])
  process.env.LOOM_ALLOW_INSECURE_ACP = '1'
  // 本地回环直连：剥离用户 shell 的代理配置，防 ws 客户端把 127.0.0.1 发往代理
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'all_proxy']) delete process.env[k]
  process.env.NO_PROXY = '127.0.0.1,localhost'
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url)
      const data: ConnState = { q: { session_id: url.searchParams.get('session_id'), user_id: url.searchParams.get('user_id') } }
      if (srv.upgrade(req, { data })) return undefined as unknown as Response
      return new Response('not ws', { status: 400 })
    },
    websocket: {
      message(ws, m) {
        handleMessage(ws, typeof m === 'string' ? m : m.toString())
      },
    },
  })
  endpoint = `ws://127.0.0.1:${server.port}`
})
afterAll(() => {
  server?.stop(true)
  for (const [k, v] of savedEnv) v === undefined ? delete process.env[k] : (process.env[k] = v)
})

function makeEnv() {
  return {
    endpoint,
    bearer: 'tok-live',
    sessionId: 'sess-icode',
    workspaceId: 'ws-live',
    adeResourceId: 'ade1',
    identity: { user_id: 'u1', ade_id: 'a1', workspace_id: 'ws-live', ade_role: '', project_id: '' },
  }
}
function resetServer(overrides?: Partial<ServerScript>) {
  received.length = 0
  sessions.clear()
  script = { workspaces: new Set(['ws-live']), completeScript: [], ...overrides }
}
const innerCalls: string[] = []
const inner = async () => {
  innerCalls.push('sse')
  return new Response('sse-passthrough')
}
const req = (body: Record<string, unknown>) => [
  'https://api.example/v1/messages',
  { method: 'POST', body: JSON.stringify(body), headers: { 'x-client-request-id': 'rid-live' } },
] as const

describe('acp_ade 真 socket 端到端（服务端行为对齐 171c1059）', () => {
  test('全链流式：connect→session/new→initialize→complete，帧序/信封/重排契约全对齐', async () => {
    resetServer()
    script.completeScript = [(ws, frame) => {
      streamFrame(ws, frame, { id: 'chatcmpl-up1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', content: 'run ls' }, finish_reason: null }] })
      streamFrame(ws, frame, { id: 'chatcmpl-srv1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'tu_1', type: 'function', function: { name: 'Bash', arguments: '{"cmd":"ls"}' } }] }, finish_reason: null }] })
      streamFrame(ws, frame, { id: 'chatcmpl-srv2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 7 } })
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'tool_calls' } })
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const res = await f(...req({ model: 'claude-x', messages: [{ role: 'user', content: 'ls' }], stream: true }))
      expect(res.status).toBe(200)
      const text = await res.text()
      const types = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])
      expect(types).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop'])
      expect(text).toContain('"partial_json":"{\\"cmd\\":\\"ls\\"}"')
      expect(text).toContain('"stop_reason":"tool_use"')
      // 服务端观察面：session/new 先于 initialize，同连接内完成；建会话帧不带 id、连接建立时也没有
      const methods = received.map((r) => r.msg.method).filter(Boolean)
      expect(methods.slice(0, 3)).toEqual(['session/new', 'initialize', '_aicoda.tech/llm/complete'])
      const snEntry = received.find((r) => r.msg.method === 'session/new')!
      expect(snEntry.msg.params.user_session_id).toBeUndefined()
      expect(snEntry.conn).toBeNull()
      // 会话 id 由服务端生成并回写连接绑定：其后的帧都记在该 id 名下
      const sid = received.find((r) => r.msg.method === 'initialize')!.conn as string
      expect(sid).toMatch(/^session_[0-9a-f]{12}$/)
      expect(received.find((r) => r.msg.method === '_aicoda.tech/llm/complete')!.msg.params.sessionId).toBe(sid)
      // client_type 与其余 adeworker 建会话帧同口径（2026-07-24 并入 app，内部分类走服务端
      // agent_kind）；title 仅供人工辨认，不作分类依据 —— 前缀恒定、后缀是拨号者宿主会话 id
      //（本用例不钉后缀：它随运行环境的 LOOM_SESSION_ID 变，精确形态在 tunnelClient.test.ts 钉）
      expect(snEntry.msg.params.client_type).toBe('app')
      expect(String(snEntry.msg.params.title).startsWith(TUNNEL_SESSION_TITLE)).toBe(true)
      expect(snEntry.msg.params.workspace_id).toBe('ws-live')
      // 会话归属用户随建会话帧上报（与 connect query 的 user_id 同源）
      expect(snEntry.msg.params.user_id).toBe('u1')
      expect(received.find((r) => r.msg.method === 'initialize')!.conn).toBe(sid)
      const complete = received.find((r) => r.msg.method === '_aicoda.tech/llm/complete')!.msg
      expect(complete.params.sessionId).toBe(sid)
      expect(complete.params._meta.clientRequestId).toBe('rid-live')
      expect(complete.params.body.stream).toBe(true)
      expect(complete.params.body.stream_options).toEqual({ include_usage: true })
    } finally {
      client.close()
    }
  })

  // ── 零内容流（2026-08-06 会话 e840dca1 线上形态）────────────────────────────
  //
  // 服务端（adeworker）把上游产出的推理块过滤掉后，一个内容帧都不下发，却仍以合成 final_chunk
  // + result{stopReason} 成功收口。单测已在 emptyStream.test.ts 用 mock client 覆盖判定与诊断串；
  // 这里补真 socket 一路 —— 生产 socketFactory + 完整 tunnelFetch 管线，钉住「服务端这么发，
  // 客户端就必须 fail-closed 并带出现场」这条端到端契约。
  test('零内容流：真 socket 下 fail-closed，SSE error 帧带 tunnel_empty_stream + 完整诊断串', async () => {
    resetServer()
    script.completeScript = [(ws, frame) => {
      // 线上原样：保活帧 + 合成 final_chunk，两帧都**不带 model**
      streamFrame(ws, frame, { id: 'chatcmpl-c52665472f454dadb3fd1a6f', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: null }] })
      streamFrame(ws, frame, { id: 'chatcmpl-c52665472f454dadb3fd1a6f', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } })
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const res = await f(...req({ model: 'claude-x', messages: [{ role: 'user', content: 'hi' }], stream: true }))
      expect(res.status).toBe(200)
      const text = await res.text()
      // 出流形态与线上 bodyPreview 逐帧一致：message_start 已发出，随后是 error 帧
      expect([...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1])).toEqual(['message_start', 'error'])
      // message.model 为空串正是线上那个 "model":"" —— model 只出现在上游 chunk 的转换产物里，
      // 服务端合成的保活帧与收尾帧都不带它，故空 = 整条流无上游产物
      expect(text).toContain('"model":""')
      // claude.ts 靠这个 type 把恢复路由到「重发流式」而非「回落非流式」
      expect(text).toContain(`"type":"${EMPTY_STREAM_ERROR_TYPE}"`)
      // 诊断串：2026-08-06 只能靠 network_detail 逐帧反推才拿到的五项
      expect(text).toContain('finish_reason=stop')
      expect(text).toContain('chunks=2')
      // skipped=1：保活帧被跳过，final_chunk 带 finish_reason 故不算可跳过帧
      expect(text).toContain('skipped=1')
      expect(text).toContain('upstream_model=none')
      expect(text).toContain('id=chatcmpl-c52665472f454dadb3fd1a6f')
      // 反向：不得被判成另外两类（归错类的直接后果就是走回非流式回落）
      expect(text).not.toContain(TRUNCATED_STREAM_ERROR_TYPE)
      expect(text).not.toContain(TUNNEL_GATEWAY_ERROR_TYPE)
    } finally {
      client.close()
    }
  })

  test('零正文 content_filter 穿过真实 socket 后以 refusal 收尾，不进入空流错误', async () => {
    resetServer()
    script.completeScript = [(ws, frame) => {
      streamFrame(ws, frame, { id: 'chatcmpl-x', object: 'chat.completion.chunk', model: 'glm-5v-turbo', choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'content_filter' } })
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const text = await (await f(...req({ model: 'claude-x', stream: true }))).text()
      expect(text).not.toContain(`"type":"${EMPTY_STREAM_ERROR_TYPE}"`)
      expect(text).toContain('"model":"glm-5v-turbo"')
      expect(text).toContain('"stop_reason":"refusal"')
      expect(text).toContain('event: message_stop')
      expect(received.filter(r => r.msg.method === '_aicoda.tech/llm/complete')).toHaveLength(1)
    } finally {
      client.close()
    }
  })

  test('stream=false：真 socket 流帧重建完整 Message', async () => {
    resetServer()
    script.completeScript = [(ws, frame) => {
      streamFrame(ws, frame, { id: 'c1', object: 'chat.completion.chunk', model: 'm1', choices: [{ index: 0, delta: { role: 'assistant', content: 'hey' }, finish_reason: null }] })
      streamFrame(ws, frame, { id: 'c2', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } })
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } })
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const res = await f(...req({ model: 'claude-x', stream: false }))
      expect(res.status).toBe(200)
      const msg = await res.json()
      expect(msg.type).toBe('message')
      expect(msg.content).toEqual([{ type: 'text', text: 'hey' }])
      expect(msg.stop_reason).toBe('end_turn')
      expect(msg.usage.input_tokens).toBe(3)
    } finally {
      client.close()
    }
  })

  test('stream=false 零内容：无流帧 + result 仅 {stopReason} → 原样上抛 EmptyStreamError（非流式真正命中的是这道闸）', async () => {
    // ⚠️ 非流式的零内容**不**走 acc.build()：tunnelFetch 先判 acc.contentFrames > 0，零内容会落到
    // completionFromResult。build() 里那道同名闸门在当前调用链下不可达，只改它等于没改。
    // 非流式路不发 SSE（形态未定），错误原样上抛由 SDK 包装，故断言在 reject 上而非 Response 上。
    resetServer()
    script.completeScript = [(ws, frame) => {
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } })
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const thrown = await f(...req({ model: 'claude-x', stream: false })).then(
        () => null,
        (e: unknown) => e,
      )
      expect(isEmptyStreamApiError(thrown)).toBe(true)
      // stopReason 是服务端透传的上游真实 finish_reason，此路径下是它唯一能被记录下来的地方
      expect(String((thrown as Error).message)).toContain('finish_reason=stop')
      // 本路径无流帧故 chunks 恒 0；upstreamModel 不传（证明不了「见过帧但没带 model」这个结论）
      expect(String((thrown as Error).message)).toContain('chunks=0')
      expect(String((thrown as Error).message)).not.toContain('upstream_model')
      // 未回退 SSE：零内容是服务端交付失败，不该被兜底成透传（那会把根因洗掉）
      expect(innerCalls).toEqual([])
    } finally {
      client.close()
    }
  })

  test('首 chunk 前上游 429（-32050 + retryAfterMs）→ HTTP 429 Response 带 retry-after', async () => {
    resetServer()
    script.completeScript = [(ws, frame) => {
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, error: { code: -32050, message: 'upstream llm error', data: { status: 429, error: { error: { message: 'rate limited', type: 'rate_limit_error' } }, retryAfterMs: 1500 } } })
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const res = await f(...req({ model: 'claude-x', stream: true }))
      expect(res.status).toBe(429)
      expect(res.headers.get('retry-after-ms')).toBe('1500')
      const body = await res.json()
      expect(body).toEqual({ type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } })
    } finally {
      client.close()
    }
  })

  test('在途 abort → 服务端收到 session/cancel（带平台会话 id）', async () => {
    resetServer()
    script.completeScript = [() => {
      /* 不应答：保持在途 */
    }]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      const ac = new AbortController()
      const p = client.complete({ model: 'claude-x' }, { clientRequestId: 'r-abort', signal: ac.signal })
      await Bun.sleep(50)
      ac.abort()
      await expect(p).rejects.toThrow(/abort/i)
      await Bun.sleep(50)
      const cancel = received.find((r) => r.msg.method === 'session/cancel')
      expect(cancel).toBeTruthy()
      // cancel 带的是服务端建会话时生成、并回写进连接绑定的那个 id
      expect(cancel!.msg.params.sessionId).toBe(cancel!.conn)
    } finally {
      client.close()
    }
  })

  test('断线重连：复用平台会话不重发 session/new；-32050 upstream 错误类型化到位', async () => {
    resetServer()
    script.completeScript = [
      (ws, frame) => {
        sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } })
        // 收尾后服务端主动断开
        setTimeout(() => ws.close(1001, 'going away'), 10)
      },
      (ws, frame) => {
        sendJson(ws, { jsonrpc: '2.0', id: frame.id, error: { code: -32050, message: 'upstream llm error', data: { status: 500, error: { error: { message: 'boom' } } } } })
      },
    ]
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      expect(await client.complete({ model: 'claude-x' }, { clientRequestId: 'r1' })).toEqual({ stopReason: 'stop' })
      await Bun.sleep(80) // 等服务端主动断开触发 handleClose
      const err = await client.complete({ model: 'claude-x' }, { clientRequestId: 'r2' }).then(() => null, (e: unknown) => e)
      expect(err).toBeInstanceOf(LlmTunnelUpstreamError)
      expect((err as LlmTunnelUpstreamError).status).toBe(500)
      // 两次连接（断线重连），session/new 只发过一次（会话缓存复用）
      expect(received.filter((r) => r.msg.method === 'session/new').length).toBe(1)
      expect(received.filter((r) => r.msg.method === 'initialize').length).toBe(2)
    } finally {
      client.close()
    }
  })

  test('会话池：两并发请求走两条连接互不阻塞（productionization Phase A）', async () => {
    resetServer()
    // 按 body 内容分派（两连接到达序有竞态，不能按调用次序取脚本）
    script.completeScript = [(ws, frame) => {
      if (frame.params.body.which === 'slow') {
        setTimeout(() => {
          streamFrame(ws, frame, { id: 'cs', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'slow' }, finish_reason: 'stop' }] })
          sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } })
        }, 300)
        return
      }
      streamFrame(ws, frame, { id: 'cf', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'fast' }, finish_reason: 'stop' }] })
      sendJson(ws, { jsonrpc: '2.0', id: frame.id, result: { stopReason: 'stop' } })
    }]
    const pool = new LlmTunnelPool({ env: makeEnv(), maxSessions: 2 })
    try {
      const t0 = Date.now()
      const slow = pool.complete({ which: 'slow' }, { clientRequestId: 'r-slow' })
      const fast = pool.complete({ which: 'fast' }, { clientRequestId: 'r-fast' })
      expect(await fast).toEqual({ stopReason: 'stop' })
      const fastDoneMs = Date.now() - t0
      expect(await slow).toEqual({ stopReason: 'stop' })
      // fast 未被 slow 阻塞（单飞旧语义下必 ≥300ms）
      expect(fastDoneMs).toBeLessThan(250)
      // 两条连接各自建会话（都不带 id），服务端各生成一个不同的会话 id
      const sns = received.filter((r) => r.msg.method === 'session/new')
      expect(sns.length).toBe(2)
      expect(sns.every((r) => r.msg.params.user_session_id === undefined)).toBe(true)
      const completes = received.filter((r) => r.msg.method === '_aicoda.tech/llm/complete')
      expect(completes[0].msg.params.sessionId).not.toBe(completes[1].msg.params.sessionId)
    } finally {
      pool.close()
    }
  })

  test('Workspace not found → 连接失败回退 inner SSE（非 sticky，下请求重试）', async () => {
    resetServer({ workspaces: new Set<string>() })
    const client = new LlmTunnelClient({ env: makeEnv() })
    try {
      innerCalls.length = 0
      const f = wrapFetchWithLlmTunnel(inner, () => client)
      const res = await f(...req({ model: 'claude-x', stream: true }))
      expect(await res.text()).toBe('sse-passthrough')
      expect(innerCalls.length).toBe(1)
      // 非 sticky：再来一次仍会尝试建连（session/new 再次到达服务端）
      await f(...req({ model: 'claude-x', stream: true }))
      expect(received.filter((r) => r.msg.method === 'session/new').length).toBe(2)
    } finally {
      client.close()
    }
  })
})
