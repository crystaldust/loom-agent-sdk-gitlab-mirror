import { describe, it, expect } from 'bun:test'
import { unwrapWorkerResponse, httpCreateSession } from '../httpCreate.js'
import type { SubsessionEnv } from '../types.js'

const ENV: SubsessionEnv = {
  endpoint: 'wss://x',
  createMode: 'http',
  serverUrl: 'https://loom.example',
  adeResourceId: '29',
  bearer: 'tok',
  identity: { user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'Op', project_id: 'proj-789' },
}

describe('unwrapWorkerResponse', () => {
  it('code:200 + success 缺省 → ok', () => {
    expect(unwrapWorkerResponse({ code: 200, data: { x: 1 } })).toEqual({ ok: true, data: { x: 1 } })
  })
  it('code:200 + success:false → 业务失败', () => {
    expect(unwrapWorkerResponse({ code: 200, success: false, msg: 'boom' }).ok).toBe(false)
  })
  it('裸对象 → 整体即 data', () => {
    expect(unwrapWorkerResponse({ user_session_id: 's' })).toEqual({ ok: true, data: { user_session_id: 's' } })
  })
})

describe('httpCreateSession', () => {
  it('成功 → 取 user_session_id，payload/URL/Bearer 正确', async () => {
    let captured: any
    const fetchImpl = async (url: string, init: any) => {
      captured = { url, init }
      return new Response(JSON.stringify({ code: 200, data: { user_session_id: 'srv-5', workspace_id: 'ws-1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const r = await httpCreateSession({ env: ENV, title: 't', processMode: 'default', signal: new AbortController().signal, fetchImpl: fetchImpl as any })
    expect(r).toEqual({ ok: true, user_session_id: 'srv-5' })
    expect(captured.url).toBe('https://loom.example/loom/ade/29/worker/api/session/create')
    expect(captured.init.headers.Authorization).toBe('Bearer tok')
    const body = JSON.parse(captured.init.body)
    // client_type=app：与宿主 workspace 注册（loom-config CLIENT_TYPE_APP）同侧，
    // 否则子会话默认落 web、按 client_type 过滤的会话列表归属错乱（adeworker feat/acp_lqs 实测）
    // session_type=2（A2A，2026-07-24 决策）：与 ACP 路 acpClient session/new 同口径 —— 子会话是
    // agent 自建会话，与用户主对话（0）分开归类；此前不发、服务端兜 0，两条子会话路口径还不一致。
    expect(body).toMatchObject({ workspace_id: 'ws-1', user_id: '100', ade_id: '200', ade_role: 'Op', project_id: 'proj-789', process_mode: 'default', title: 't', client_type: 'app', session_type: 2 })
  })
  it('identity.user_id 为空 → payload 整键省略 user_id（不发空串顶掉服务端兜底归属，与三条 ACP 路同口径）', async () => {
    let captured: any
    const fetchImpl = async (_url: string, init: any) => {
      captured = init
      return new Response(JSON.stringify({ code: 200, data: { user_session_id: 'srv-6' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const env = { ...ENV, identity: { ...ENV.identity, user_id: '' } }
    const r = await httpCreateSession({ env, title: 't', processMode: 'default', signal: new AbortController().signal, fetchImpl: fetchImpl as any })
    expect(r.ok).toBe(true)
    const body = JSON.parse(captured.body)
    expect(body).not.toHaveProperty('user_id')
    expect(body.workspace_id).toBe('ws-1')
  })
  it('traceId 传入 → 显式设进 X-Trace-Id（REST 预建与 ACP 帧同链）；不传则无此头（交给补丁 fetch 自动注入）', async () => {
    let captured: any
    const fetchImpl = async (_url: string, init: any) => {
      captured = init
      return new Response(JSON.stringify({ code: 200, data: { user_session_id: 's' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    await httpCreateSession({ env: ENV, processMode: 'default', signal: new AbortController().signal, traceId: 'trace-e2e-1', fetchImpl: fetchImpl as any })
    expect(captured.headers['X-Trace-Id']).toBe('trace-e2e-1')

    await httpCreateSession({ env: ENV, processMode: 'default', signal: new AbortController().signal, fetchImpl: fetchImpl as any })
    expect(captured.headers['X-Trace-Id']).toBeUndefined()
  })

  it('业务失败信封 → ok:false', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ code: 200, success: false, msg: 'nope' }), { status: 200, headers: { 'content-type': 'application/json' } })
    const r = await httpCreateSession({ env: ENV, processMode: 'default', signal: new AbortController().signal, fetchImpl: fetchImpl as any })
    expect(r.ok).toBe(false)
  })
  it('bearer 缺失 → ok:false（fail-closed）', async () => {
    const r = await httpCreateSession({ env: { ...ENV, bearer: '' }, processMode: 'default', signal: new AbortController().signal, fetchImpl: (async () => new Response('{}')) as any })
    expect(r.ok).toBe(false)
  })
})
