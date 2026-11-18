import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 守护（2026-08-06 零内容流，会话 e840dca1）：「零内容 ⇒ 重发流式，绝不回落非流式」的
 * **进程级**契约。
 *
 * 为什么必须是进程级：同名的 streamEmptyRetryWiring.test.ts 是**源码形状断言**（读 claude.ts
 * 的文本、断言含某字符串），它能抓「这行被删了」，抓不住「逻辑写错了」——
 * `streamEmptyStream && getStreamEmptyMaxRetries() > 0` 里的 && 写成 ||、合取项顺序搞反、
 * 变量传了但没生效，字符串统统还在，测试照样绿，而行为已退回「回落非流式」。
 * 那个退化是静默的：不报错，只是用户又开始白等 3.5~4 分钟（正是本次要治的形态）。
 *
 * 判据取**服务端观察面**而不是客户端文案：客户端最终错误会随 SDK 包装形态变，而
 * 「这一轮到底发了几次请求、每次 stream 是 true 还是 false」是这条修复的定义本身。
 * 回落非流式在服务端侧的特征是 stream=false（且沿用同一 clientRequestId）。
 *
 * 与 llmTunnel/__tests__/acpAdeLive.e2e.test.ts 的分工：那边覆盖协议层（帧 → SSE 出流形态），
 * 到不了 claude.ts 的重发/回落决策；这边 spawn 真内核，覆盖的正是那一层。
 *
 * 僵死回归的表现是本测试超时（子进程既不退出也无输出）而非断言失败。
 */

const repoIcodeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const entry = join(repoIcodeRoot, 'src', 'bootstrap-entry.ts')

interface CompleteCall {
  stream: boolean
  clientRequestId: string
}

/** 内联假隧道：协议逐帧对齐 adeworker acp_ade（同 acpAdeLive.e2e.test.ts 的服务端实现） */
function startFakeTunnel(calls: CompleteCall[]) {
  const send = (ws: any, o: unknown) => ws.send(JSON.stringify(o))
  return Bun.serve({
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url)
      const data = { q: { session_id: url.searchParams.get('session_id') } }
      return srv.upgrade(req, { data }) ? (undefined as unknown as Response) : new Response('not ws', { status: 400 })
    },
    websocket: {
      message(ws: any, raw: string | Buffer) {
        let msg: any
        try {
          msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
        } catch {
          return
        }
        if (msg?.type === 'heartbeat' || msg?.type === 'ping') return send(ws, { type: 'heartbeat_ack' })
        const q = ws.data.q
        if (!q.session_id && msg.method !== 'session/new') return ws.close(1000, 'Missing session_id')

        if (msg.method === 'session/new') {
          const sid = `session_${Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12)}`
          q.session_id = sid
          return send(ws, { jsonrpc: '2.0', id: msg.id, result: { sessionId: sid } })
        }
        if (msg.method === 'initialize') {
          return send(ws, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? 1, agentCapabilities: { loadSession: true } } })
        }
        if (msg.method === '_aicoda.tech/llm/complete') {
          calls.push({
            stream: msg.params?.body?.stream === true,
            clientRequestId: String(msg.params?._meta?.clientRequestId ?? ''),
          })
          // 线上原样：保活帧 + 合成 final_chunk，两帧都不带 model（服务端过滤掉上游产出后
          // 一个内容帧都不下发，却仍以成功收口）
          const id = 'chatcmpl-' + Math.random().toString(16).slice(2, 26)
          const frame = (body: unknown) =>
            send(ws, { jsonrpc: '2.0', method: '_aicoda.tech/llm/stream', params: { sessionId: msg.params.sessionId, body, _meta: { clientRequestId: msg.params?._meta?.clientRequestId, traceId: msg.params?._meta?.traceId } } })
          frame({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: null }] })
          frame({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
          return send(ws, { jsonrpc: '2.0', id: msg.id, result: { stopReason: 'stop' } })
        }
        if (msg.id !== undefined) {
          send(ws, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })
        }
      },
    },
  })
}

describe('零内容流不回落非流式（进程级契约）', () => {
  it(
    '整轮所有 llm/complete 都是 stream=true —— 一次非流式回落都不许有',
    async () => {
      const calls: CompleteCall[] = []
      const server = startFakeTunnel(calls)
      const configDir = mkdtempSync(join(tmpdir(), 'loom-empty-nofallback-'))
      try {
        // ⚠️ 必须剔除 NODE_ENV / CI：前者会激活 VCR replay 打死真实请求，后者会让内核走
        // CI 分支静默僵死（两条都是踩过的坑）。代理变量同样要剥，否则 ws 客户端把
        // 127.0.0.1 发去代理。
        const { NODE_ENV: _n, CI: _c, HTTPS_PROXY: _hp, HTTP_PROXY: _h, ALL_PROXY: _ap,
          https_proxy: _hp2, http_proxy: _h2, all_proxy: _ap2, ...cleanEnv } = process.env
        const proc = Bun.spawn({
          cmd: [process.execPath, 'run', entry, '-p', '说一句话'],
          cwd: repoIcodeRoot,
          env: {
            ...cleanEnv,
            LOOM_CONFIG_DIR: configDir,
            LOOM_ALLOW_INSECURE_ACP: '1',
            LOOM_LLM_TUNNEL_ENDPOINT: `ws://127.0.0.1:${server.port}`,
            LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer test-token',
            LOOM_WORKSPACE_ID: 'ws-test',
            NO_PROXY: '127.0.0.1,localhost',
            LOOM_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            DISABLE_AUTOUPDATER: '1',
          },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
        })
        const killer = setTimeout(() => proc.kill('SIGKILL'), 100_000)
        await proc.exited
        clearTimeout(killer)
        const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text())

        // 前置：这一轮真的打到了假隧道（否则下面的"全是 true"会因空数组假绿）
        expect(calls.length).toBeGreaterThanOrEqual(1)
        // 核心契约：零次非流式。回落发生时这里会出现 stream=false
        expect(calls.filter((c) => !c.stream)).toEqual([])
        // 重发流式是新请求（新 clientRequestId）；非流式重发才沿用同一个 —— 顺带钉住这条特征
        expect(new Set(calls.map((c) => c.clientRequestId)).size).toBe(calls.length)
        // 诊断串必须抵达用户可见输出（P0：别再退回 "Unable to connect to API" 那条误导文案）
        expect(out).toContain('tunnel_empty_stream')
        expect(out).toContain('upstream_model=none')
      } finally {
        server.stop(true)
        rmSync(configDir, { recursive: true, force: true })
      }
    },
    120_000,
  )
})
