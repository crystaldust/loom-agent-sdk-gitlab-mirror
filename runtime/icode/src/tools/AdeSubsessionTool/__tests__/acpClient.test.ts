import { describe, it, expect } from 'bun:test'
import { runAcpSubsession, buildConnectUrl, type AcpSocket, type AcpSocketFactory } from '../acpClient.js'

const IDENTITY = { user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'Op', project_id: 'proj-789' }

/** fake server：脚本化对每个 client→server 帧的回应（含 notification 推送）。
 *  finally 阶段的 session/close（v2 request 型）默认自动 ack（模拟正常服务端及时响应，
 *  防止未特意测 close 行为的用例被 2s 小超时拖慢）；传 { ackClose: false } 关闭自动 ack
 *  以测试超时/未实现的降级路径。 */
function fakeFactory(
  script: (send: (s: string) => void, msg: any) => void,
  opts: { ackClose?: boolean } = {},
): { factory: AcpSocketFactory; sent: any[] } {
  const { ackClose = true } = opts
  const sent: any[] = []
  const factory: AcpSocketFactory = async (_url, ev) => {
    const socket: AcpSocket = {
      send(data: string) {
        const msg = JSON.parse(data)
        sent.push(msg)
        if (ackClose && msg.method === 'session/close') {
          queueMicrotask(() => ev.onMessage(reply(msg.id, {})))
          return
        }
        queueMicrotask(() => script((s) => ev.onMessage(s), msg))
      },
      close() {
        queueMicrotask(() => ev.onClose(1000))
      },
    }
    return socket
  }
  return { factory, sent }
}

function reply(id: any, result: unknown) {
  return JSON.stringify({ jsonrpc: '2.0', id, result })
}
function notify(method: string, params: unknown) {
  return JSON.stringify({ jsonrpc: '2.0', method, params })
}

/** COMMON fixture 使用预建会话分支（externalSessionId = REST 预建会话 id）：本文件大量协议机械单测
 *  （idle / heartbeat / cancel / batch / 预算…）并不关心建会话方言，只需要一个已就绪的会话。
 *  取 's' 是因为这些用例的 fake server 与入站 session/update 用的都是它。
 *  测建会话本身的用例显式传 createViaSessionNew（acp 模式，发 ade session/new）。 */
const COMMON = { endpoint: 'ws://x', identity: IDENTITY, prompt: 'q', processMode: 'default', externalSessionId: 's', connectTimeoutMs: 5000, idleTimeoutMs: 5000, absoluteTimeoutMs: 10000, heartbeatIntervalMs: 0, budgetChars: 16000 }

/** acp 模式：本函数自己发 ade session/new 建会话，故必须清掉 COMMON 的预建 id。
 *  两个字段互斥、生产上恒二选一（AdeSubsessionTool 按 env.createMode 注入），
 *  测试入参照此对齐——同时给两个是生产不存在的状态，不该拿它当基线。 */
const ACP_MODE = { ...COMMON, externalSessionId: undefined, createViaSessionNew: true }

describe('runAcpSubsession — acp 模式成功流', () => {
  it('session/new → initialize → prompt → 多 chunk → idle 收口，会话 id 取服务端返回值', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'sess-9' }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 'sess-9', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'hel' } } }))
        send(notify('session/update', { sessionId: 'sess-9', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'lo' } } }))
        send(notify('session/update', { sessionId: 'sess-9', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'done' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...ACP_MODE, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(r.user_session_id).toBe('sess-9')
    expect(r.content).toBe('hello')
    expect(r.stop_reason).toBe('done')
    // 帧序：acp 模式建会话必须先于 initialize（服务端 initialize 要查到会话），帧形状由
    // 下方 createViaSessionNew describe 逐字段钉死，这里只钉序
    expect(sent.filter((m) => m.method === 'session/new' || m.method === 'initialize').map((m) => m.method)).toEqual(['session/new', 'initialize'])
  })

  it('state_update(idle) 后同一事件周期立即 close：终态优先，不误报 unavailable', async () => {
    const factory: AcpSocketFactory = async (_url, ev) => ({
      send(data: string) {
        const msg = JSON.parse(data)
        if (msg.method === 'initialize') {
          queueMicrotask(() => ev.onMessage(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } })))
        } else if (msg.method === 'session/prompt') {
          queueMicrotask(() => {
            ev.onMessage(reply(msg.id, {}))
            ev.onMessage(notify('session/update', {
              sessionId: 's',
              update: {
                sessionUpdate: 'agent_message_chunk',
                messageId: 'm1',
                content: { type: 'text', text: 'ok' },
              },
            }))
            ev.onMessage(notify('session/update', {
              sessionId: 's',
              update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'done' },
            }))
            ev.onClose(1000)
          })
        }
      },
      close() {},
    })

    const { result } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })

    expect(result.error).toBeUndefined()
    expect(result.content).toBe('ok')
    expect(result.stop_reason).toBe('done')
  })

  it('prompt response 带 stopReason 后同栈 close：prompt 终态优先', async () => {
    const factory: AcpSocketFactory = async (_url, ev) => ({
      send(data: string) {
        const msg = JSON.parse(data)
        if (msg.method === 'initialize') {
          queueMicrotask(() =>
            ev.onMessage(
              reply(msg.id, {
                protocolVersion: 2,
                capabilities: { session: {} },
              }),
            ),
          )
        } else if (msg.method === 'session/prompt') {
          queueMicrotask(() => {
            ev.onMessage(
              notify('session/update', {
                sessionId: 's',
                update: {
                  sessionUpdate: 'agent_message',
                  messageId: 'm1',
                  content: [{ type: 'text', text: 'response-terminal' }],
                },
              }),
            )
            ev.onMessage(reply(msg.id, { stopReason: 'end_turn' }))
            ev.onClose(1000)
          })
        }
      },
      close() {},
    })

    const { result } = await runAcpSubsession({
      ...COMMON,
      factory,
      signal: new AbortController().signal,
    })

    expect(result.error).toBeUndefined()
    expect(result.content).toBe('response-terminal')
    expect(result.stop_reason).toBe('end_turn')
  })

  it('prompt error response 后同栈 close：RPC 终态错误优先', async () => {
    const factory: AcpSocketFactory = async (_url, ev) => ({
      send(data: string) {
        const msg = JSON.parse(data)
        if (msg.method === 'initialize') {
          queueMicrotask(() =>
            ev.onMessage(
              reply(msg.id, {
                protocolVersion: 2,
                capabilities: { session: {} },
              }),
            ),
          )
        } else if (msg.method === 'session/prompt') {
          queueMicrotask(() => {
            ev.onMessage(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32001, message: 'remote prompt failed' },
              }),
            )
            ev.onClose(1000)
          })
        }
      },
      close() {},
    })

    const { result } = await runAcpSubsession({
      ...COMMON,
      factory,
      signal: new AbortController().signal,
    })

    expect(result.error).toMatchObject({
      code: 'backend_error',
      message: 'remote prompt failed',
    })
  })

  it('断连错误直接返回已收 partial content，返回后迟到终态不再发 activity', async () => {
    let events: Parameters<AcpSocketFactory>[1] | undefined
    const activities: unknown[] = []
    const factory: AcpSocketFactory = async (_url, socketEvents) => {
      events = socketEvents
      return {
        send(data: string) {
          const msg = JSON.parse(data)
          if (msg.method === 'initialize') {
            queueMicrotask(() =>
              socketEvents.onMessage(
                reply(msg.id, {
                  protocolVersion: 2,
                  capabilities: { session: {} },
                }),
              ),
            )
          } else if (msg.method === 'session/prompt') {
            queueMicrotask(() => {
              socketEvents.onMessage(
                notify('session/update', {
                  sessionId: 's',
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    messageId: 'm1',
                    content: {
                      type: 'text',
                      text: 'partial-before-disconnect',
                    },
                  },
                }),
              )
              socketEvents.onClose(1006)
            })
          }
        },
        close() {},
      }
    }

    const { result } = await runAcpSubsession({
      ...COMMON,
      factory,
      signal: new AbortController().signal,
      onActivity: (activity) => activities.push(activity),
    })
    expect(result.error?.code).toBe('unavailable')
    expect(result.content).toBe('partial-before-disconnect')
    expect(activities).toEqual([{ kind: 'text', text: 'partial-before-disconnect' }])
    const deliveredBeforeReturn = [...activities]

    events?.onMessage(
      notify('session/update', {
        sessionId: 's',
        update: {
          sessionUpdate: 'state_update',
          state: 'idle',
          stopReason: 'late-idle',
        },
      }),
    )
    expect(activities).toEqual(deliveredBeforeReturn)
    expect(result.content).toBe('partial-before-disconnect')
  })
})

describe('runAcpSubsession — 预建会话（externalSessionId 直传，2026-07-07 对照 feat/acp_lqs 改序）', () => {
  it('externalSessionId：跳过 session/new，直接用于 prompt', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 'ext-7', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'ok' } } }))
        send(notify('session/update', { sessionId: 'ext-7', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, externalSessionId: 'ext-7', signal: new AbortController().signal })
    expect(sent.find((m) => m.method === 'session/new')).toBeUndefined()
    expect(sent.find((m) => m.method === 'session/prompt').params.sessionId).toBe('ext-7')
    expect(r.content).toBe('ok')
    expect(r.user_session_id).toBe('ext-7')
    // http 模式（REST 已预建会话）握手序不变：initialize 先于 prompt，不受 Task 14 的 ade 分叉影响
    expect(sent.filter((m) => m.method === 'initialize' || m.method === 'session/prompt').map((m) => m.method)).toEqual(['initialize', 'session/prompt'])
  })

  it('buildConnectUrl：endpoint 拼 session_id/user_id query（ade connect 必填 session_id）', () => {
    expect(buildConnectUrl('wss://x/api/acp/connect', 'S 1', '100')).toBe('wss://x/api/acp/connect?session_id=S%201&user_id=100')
    expect(buildConnectUrl('wss://x/api/acp/connect?a=1', 'S', '')).toBe('wss://x/api/acp/connect?a=1&session_id=S')
  })

})

describe('runAcpSubsession — initialize 会话身份与子会话 hooks', () => {
  it('ACP 建会话后把服务端 sessionId 传入 initialize 元数据', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'acp-child-1' }))
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
    })

    await runAcpSubsession({ ...ACP_MODE, factory, signal: new AbortController().signal })

    const acpInitialize = sent.find((frame) => frame.method === 'initialize')
    expect(acpInitialize.params._meta).toMatchObject({ serviceMode: 'Agent', sessionId: 'acp-child-1' })
  })

  it('HTTP 预建会话把既有 sessionId 传入 initialize 元数据', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
    })

    await runAcpSubsession({ ...COMMON, factory, externalSessionId: 'http-child-1', signal: new AbortController().signal })

    const httpInitialize = sent.find((frame) => frame.method === 'initialize')
    expect(httpInitialize.params._meta).toMatchObject({ serviceMode: 'Agent', sessionId: 'http-child-1' })
  })

  it('prompt 元数据与末端 traceId 合并，保留 integration capability', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
    })

    await runAcpSubsession({
      ...COMMON,
      factory,
      signal: new AbortController().signal,
      promptMeta: {
        'aicoda.tech': {
          integrationCapability: {
            name: 'gitlab-subagent',
            requestId: 'request-1',
          },
        },
      },
      traceId: '0123456789abcdef0123456789abcdef',
    })

    const promptFrame = sent.find((frame) => frame.method === 'session/prompt')
    expect(promptFrame.params._meta).toEqual({
      'aicoda.tech': {
        integrationCapability: {
          name: 'gitlab-subagent',
          requestId: 'request-1',
        },
      },
      traceId: '0123456789abcdef0123456789abcdef',
    })
  })

  it('initialize guard 拒绝能力后不发送 prompt，并返回不可重试错误', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
    })

    const { result } = await runAcpSubsession({
      ...COMMON,
      factory,
      signal: new AbortController().signal,
      initializeGuard: () => ({
        ok: false,
        code: 'unavailable',
        message: 'integration capability is no longer available: gitlab-subagent',
      }),
    })

    expect(sent.filter((frame) => frame.method === 'session/prompt')).toHaveLength(0)
    expect(result.error).toEqual({
      code: 'unavailable',
      message: 'integration capability is no longer available: gitlab-subagent',
      retryable: false,
    })
  })

})

describe('runAcpSubsession — connect 超预算后晚到 socket 防泄漏（T7 review 折入）', () => {
  it('factory 延迟 resolve 超预算 → 晚到的 socket 被 close', async () => {
    let closed = false
    let resolveLate!: (s: AcpSocket) => void
    const latePromise = new Promise<AcpSocket>((res) => {
      resolveLate = res
    })
    const factory: AcpSocketFactory = () => latePromise
    const { result } = await runAcpSubsession({ ...COMMON, factory, connectTimeoutMs: 30, signal: new AbortController().signal })
    expect(result.error?.code).toBe('timeout')
    expect(closed).toBe(false) // 此刻 factory 仍未 resolve
    resolveLate({ send() {}, close: () => { closed = true } })
    await new Promise((r) => setTimeout(r, 20))
    expect(closed).toBe(true)
  })
})

describe('runAcpSubsession — agent_message 整条 upsert（content 数组）', () => {
  it('whole agent_message（数组 content）文本被正确提取', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        // 服务端发整条 agent_message（content 是 ContentBlock 数组），非流式 chunk
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'whole ' }, { type: 'text', text: 'answer' }] } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.content).toBe('whole answer')
  })
  it('chunk 后再来整条 agent_message：upsert 替换不重复', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'par' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'tial' } } }))
        // 终帧发整条 = "partial done"，应替换而非叠加成 "partialpartial done"
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'partial done' }] } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.content).toBe('partial done')
  })
  it('chunk 流被 whole upsert 打断后不产生重复 timeline 条目', async () => {
    const activities: any[] = []
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'hello ' } } }))
        // 工具调用打断正文流 → flush 增量 "hello "
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'pending', title: '查资讯', kind: 'search' } }))
        // 整条 whole upsert 替换为 "hello world"：flush 只应发出超出已发部分的增量 "world"
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'hello world' }] } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal, onActivity: (a) => activities.push(a) })
    expect(r.content).toBe('hello world')
    const textActivities = activities.filter((a) => a.kind === 'text').map((a) => a.text)
    expect(textActivities).toEqual(['hello ', 'world'])
  })
})

describe('runAcpSubsession — 子会话活动可视化（onActivity，spec §5.6）', () => {
  it('thinking 按消息边界聚合、tool_use/result 即时、正文按边界，idle 收口 flush', async () => {
    const activities: any[] = []
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        // thought 两个 chunk（同 id 聚合）
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', messageId: 't1', content: { type: 'text', text: '先想' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', messageId: 't1', content: { type: 'text', text: '一想' } } }))
        // 工具调用（打断 thinking 流 → flush thinking）
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'in_progress', title: '搜索资讯', kind: 'search', rawInput: { q: 'x' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed', title: '搜索资讯' } }))
        // plan
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'plan_update', entries: [{ content: '查A', status: 'pending' }, { content: '查B', status: 'pending' }] } }))
        // 正文 chunk → idle flush
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '答案' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal, onActivity: (a) => activities.push(a) })
    expect(r.content).toBe('答案')
    expect(activities).toEqual([
      { kind: 'thinking', text: '先想一想' }, // 边界（tool_call 到来）flush，chunk 聚合成一条
      { kind: 'tool_use', id: 'tc1', name: 'search', input: { q: 'x' } }, // 首见即 emit，name 取 kind
      { kind: 'tool_result', id: 'tc1', content: '搜索资讯', isError: false }, // 终态一次
      { kind: 'text', text: '[plan] 查A / 查B' },
      { kind: 'text', text: '答案' }, // idle 收口 flush 正文块
    ])
  })
  it('活动上限保留工具配对和省略说明', async () => {
    const activities: any[] = []
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        for (let i = 0; i < 250; i++) {
          send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: `tc${i}`, status: 'completed', title: `t${i}` } }))
        }
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal, onActivity: (a) => activities.push(a) })
    expect(r.error).toBeUndefined()
    expect(activities.length).toBeLessThanOrEqual(200)
    expect(meta.activityDropped).toBeGreaterThan(0)
    const uses = activities.filter(activity => activity.kind === 'tool_use').map(activity => activity.id)
    const results = activities.filter(activity => activity.kind === 'tool_result').map(activity => activity.id)
    expect(results).toEqual(uses)
    expect(activities.at(-1)?.text).toContain('已省略')
  })
  it('活动截断后仍收到已展示工具的失败终态和最后正文', async () => {
    const activities: any[] = []
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method !== 'session/prompt') return
      send(reply(msg.id, {}))
      const tool = (id: string, status: string, content?: unknown) => send(notify('session/update', {
        sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: id, status, title: id, content },
      }))
      tool('first', 'in_progress')
      for (let i = 0; i < 250; i++) tool(`tc${i}`, 'completed')
      tool('first', 'failed', [{ type: 'content', content: { type: 'text', text: 'fatal: rejected' } }])
      send(notify('session/update', { sessionId: 's', update: {
        sessionUpdate: 'agent_message_chunk', messageId: 'final', content: { type: 'text', text: 'final answer' },
      } }))
      send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
    })
    await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal, onActivity: activity => activities.push(activity) })
    expect(activities.length).toBeLessThanOrEqual(200)
    expect(activities).toContainEqual(expect.objectContaining({ kind: 'tool_result', id: 'first', isError: true, content: 'fatal: rejected' }))
    expect(activities.at(-1)).toMatchObject({ kind: 'text', text: 'final answer' })
  })
  it('返回 meta 计数：updateFrames / unknownUpdates / activityDropped', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        // 未知 sessionUpdate 类型：落 default 分支，计入 unknownUpdates 但不影响正常 turn
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'some_future_update_kind' } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'ok' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(meta.updateFrames).toBeGreaterThanOrEqual(3)
    expect(meta.unknownUpdates).toBe(1)
    expect(meta.activityDropped).toBe(0)
  })
})

describe('runAcpSubsession — 协议错误', () => {
  // 2026-07-07 方言放宽后 fail-closed 边界：protocolVersion 必须是数字，且
  // capabilities.session（v2）/ agentCapabilities（ade）二者其一必须存在；全缺仍拒
  it('initialize 响应缺 protocolVersion 与能力形状 → protocol_error', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') send(reply(msg.id, { foo: 'bar' }))
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error?.code).toBe('protocol_error')
  })

  it('protocolVersion 合法但两种能力形状全缺 → protocol_error', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') send(reply(msg.id, { protocolVersion: 2 }))
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error?.code).toBe('protocol_error')
  })
})

describe('runAcpSubsession — 预算截断', () => {
  it('超 budgetChars 截断并 truncated=true', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'x'.repeat(50) } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, budgetChars: 10, signal: new AbortController().signal })
    expect(r.truncated).toBe(true)
    expect(r.content.length).toBeLessThanOrEqual(10 + 60) // 10 内容 + 截断说明
  })
})

describe('runAcpSubsession — cancel', () => {
  it('prompt 等待期间 abort → 发 session/cancel → cancelled', async () => {
    const ac = new AbortController()
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      // prompt 只 ACK、不发 idle：模拟「生成中用户取消」
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        queueMicrotask(() => ac.abort())
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: ac.signal })
    expect(r.error?.code).toBe('cancelled')
    expect(sent.find((m) => m.method === 'session/cancel')).toBeDefined()
  })

  // 回归：abort listener 曾挂在 `await withConnect(socketPromise)` 之后。WS 握手卡住时用户点停止，
  // 取消信号整整 connectTimeoutMs 无人接收 —— UI 一直"生成中"，最终还错报 timeout 而非 cancelled。
  it('WS 握手卡住期间 abort → 立即 cancelled，不空等满 connectTimeoutMs', async () => {
    const ac = new AbortController()
    const factory: AcpSocketFactory = () => new Promise<AcpSocket>(() => {}) // 永不 resolve 的握手
    const started = Date.now()
    queueMicrotask(() => ac.abort())
    const { result } = await runAcpSubsession({ ...COMMON, factory, connectTimeoutMs: 5000, signal: ac.signal })
    expect(result.error?.code).toBe('cancelled')
    expect(Date.now() - started).toBeLessThan(1000) // 远小于 connectTimeoutMs
  })

  it('调用前已 abort → 直接 cancelled，且不建立连接', async () => {
    const ac = new AbortController()
    ac.abort()
    let factoryCalls = 0
    const factory: AcpSocketFactory = () => {
      factoryCalls++
      return new Promise<AcpSocket>(() => {})
    }
    const { result } = await runAcpSubsession({ ...COMMON, factory, signal: ac.signal })
    expect(result.error?.code).toBe('cancelled')
    expect(factoryCalls).toBe(0)
  })

  it('握手期 abort：晚到 resolve 的孤儿 socket 仍被 close 回收', async () => {
    const ac = new AbortController()
    let closed = false
    let resolveLate!: (s: AcpSocket) => void
    const factory: AcpSocketFactory = () => new Promise<AcpSocket>((res) => (resolveLate = res))
    queueMicrotask(() => ac.abort())
    const { result } = await runAcpSubsession({ ...COMMON, factory, connectTimeoutMs: 5000, signal: ac.signal })
    expect(result.error?.code).toBe('cancelled')
    resolveLate({ send() {}, close: () => { closed = true } })
    await new Promise((r) => setTimeout(r, 0))
    expect(closed).toBe(true)
  })
})

describe('runAcpSubsession — wire 契约收尾（sessionId 过滤 / 入站 request / close 型）', () => {
  it('外来 sessionId 的 session/update 被丢弃（wire 契约 §3），计入 meta.foreignFrames', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        // 外来 sessionId（不属于本会话）的帧混入正常 turn 中，应被丢弃不进 content
        send(notify('session/update', { sessionId: 'other', update: { sessionUpdate: 'agent_message', messageId: 'foreign', content: [{ type: 'text', text: 'INTRUDER' }] } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'ok' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(r.content).toBe('ok')
    expect(r.content).not.toContain('INTRUDER')
    expect(meta.foreignFrames).toBe(1)
  })

  it('服务端→客户端 request 收到 -32601 响应（不悬挂）', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        // 服务端主动发起一个客户端不支持的 request
        send(JSON.stringify({ jsonrpc: '2.0', id: 'srv-9', method: 'session/request_permission', params: {} }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    const errResp = sent.find((m) => m.id === 'srv-9')
    expect(errResp).toEqual({ jsonrpc: '2.0', id: 'srv-9', error: { code: -32601, message: expect.any(String) } })
  })

  it('finally 的 session/close 为 request 帧（带 id），响应超时 2s 不拖尾', async () => {
    const { factory, sent } = fakeFactory(
      (send, msg) => {
        if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
        if (msg.method === 'session/prompt') {
          send(reply(msg.id, {}))
          send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
        }
        // session/close 故意不回复（ackClose:false 关闭默认自动 ack）：模拟服务端未实现/悬挂，验证 2s 小超时兜底降级
      },
      { ackClose: false },
    )
    const start = Date.now()
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    const elapsed = Date.now() - start
    expect(r.error).toBeUndefined()
    expect(elapsed).toBeLessThan(2300)
    const closeMsg = sent[sent.length - 1]
    expect(closeMsg.method).toBe('session/close')
    expect(closeMsg.id).toBeDefined()
  })
})

describe('runAcpSubsession — 握手死线 / 活性超时 + pending 接断连信号', () => {
  it('connect 挂起（factory 永不 resolve）→ connectTimeoutMs 内返回 timeout(connect)，而非无限等', async () => {
    const hang: AcpSocketFactory = () => new Promise(() => {})
    const start = Date.now()
    const { result, meta } = await runAcpSubsession({ ...COMMON, factory: hang, connectTimeoutMs: 50, signal: new AbortController().signal })
    const elapsed = Date.now() - start
    expect(result.error?.code).toBe('timeout')
    expect(meta.timeoutPhase).toBe('connect')
    expect(elapsed).toBeLessThan(500)
  })

  it('initialize 等待期 socket 关闭 → 立即返回（unavailable），不空等满段超时', async () => {
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const msg = JSON.parse(data)
          // initialize 请求一到达，立刻关闭 socket（不回复），模拟早期断连
          if (msg.method === 'initialize') queueMicrotask(() => ev.onClose(1000))
        },
        close() {
          /* 已经"关闭"过，无需再触发 */
        },
      }
      return socket
    }
    const start = Date.now()
    const { result } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    const elapsed = Date.now() - start
    expect(result.error?.code).toBe('unavailable')
    expect(elapsed).toBeLessThan(200)
  })

  it('用户 abort → pending RPC 立即 reject，error.code === cancelled（不误归 timeout）', async () => {
    const ac = new AbortController()
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      // prompt 发出但不回复（仍 pending 于 pending Map）时用户取消
      if (msg.method === 'session/prompt') {
        queueMicrotask(() => ac.abort())
      }
      // finally 阶段的 session/close 由 fakeFactory 默认自动 ack，不测本用例的 close 超时降级路径
    })
    const start = Date.now()
    const { result } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 100, signal: ac.signal })
    const elapsed = Date.now() - start
    expect(result.error?.code).toBe('cancelled')
    expect(elapsed).toBeLessThan(100)
  })

  it('会话建立后 mid-turn 断连（onClose 先触发）→ finally 跳过向死连接发 close，不空等 2s', async () => {
    let closeSent = false
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const msg = JSON.parse(data)
          if (msg.method === 'initialize') return queueMicrotask(() => ev.onMessage(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } })))
          if (msg.method === 'session/new') return queueMicrotask(() => ev.onMessage(reply(msg.id, { sessionId: 's' })))
          if (msg.method === 'session/prompt') {
            // 服务端在收到 prompt 后断连（不回复、不发 idle），模拟 kernel 断连场景
            return queueMicrotask(() => ev.onClose(1006))
          }
          if (msg.method === 'session/close') closeSent = true
        },
        close() {
          /* no-op：已经断连 */
        },
      }
      return socket
    }
    const start = Date.now()
    const { result } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    const elapsed = Date.now() - start
    expect(result.error?.code).toBe('unavailable')
    expect(elapsed).toBeLessThan(200) // 修复前会在 finally 空等满 2s 小超时
    expect(closeSent).toBe(false) // 死连接不应再发 session/close 帧
  })

  it('握手在 connect 预算内 + 之后 idle 静默（永不到达终态）→ timeout(idle)，不因连接期慢误判', async () => {
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const msg = JSON.parse(data)
          if (msg.method === 'initialize') setTimeout(() => ev.onMessage(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } })), 40)
          if (msg.method === 'session/new') setTimeout(() => ev.onMessage(reply(msg.id, { sessionId: 's' })), 40)
          if (msg.method === 'session/prompt') setTimeout(() => ev.onMessage(reply(msg.id, {})), 40) // v2 空 ACK
          // 故意不发 state_update(idle)：模拟流式期静默 → idle 计时器兜底
          if (msg.method === 'session/close') queueMicrotask(() => ev.onMessage(reply(msg.id, {})))
        },
        close() {
          /* no-op */
        },
      }
      return socket
    }
    const start = Date.now()
    // connect 宽松（COMMON 5000）不因 init/new 各 40ms 误判；idle 小值 → 流式静默在 idle 阶段收口
    const { result, meta } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 60, signal: new AbortController().signal })
    const elapsed = Date.now() - start
    expect(result.error?.code).toBe('timeout')
    expect(meta.timeoutPhase).toBe('idle')
    expect(elapsed).toBeLessThan(500)
  })
})

describe('runAcpSubsession — extraPromptBlocks（skill resource_link 注入，spec 2026-07-07）', () => {
  it('prompt 数组 = [text, ...extraPromptBlocks]，text 在前、block 字段原样送达', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const link = { type: 'resource_link', name: 'knowledge-management', uri: 'skill:knowledge-management', _meta: { sourceType: 'skill' } }
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, extraPromptBlocks: [link], signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    const promptMsg = sent.find((m) => m.method === 'session/prompt')
    expect(promptMsg.params.prompt).toEqual([{ type: 'text', text: 'q' }, link])
  })

  it('缺省不传 extraPromptBlocks：prompt 数组保持单 text block（向后兼容）', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(sent.find((m) => m.method === 'session/prompt').params.prompt).toEqual([{ type: 'text', text: 'q' }])
  })
})

describe('runAcpSubsession — adeworker feat/acp_lqs 方言（2026-07-07 对照回填）', () => {
  it('initialize 响应 agentCapabilities 形状（无 capabilities.session）→ 握手通过', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize')
        return send(reply(msg.id, {
          protocolVersion: 2, // 服务端 echo 客户端版本
          agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
          agentInfo: { name: 'ade-agent', version: '1.0.0' },
          authMethods: [],
        }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, { stopReason: 'end_turn' }))
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
  })

  it('prompt 响应带 stopReason = 终态（无 state_update(idle) 也正常收口）', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: [{ type: 'text', text: 'ans' }] } }))
        send(reply(msg.id, { stopReason: 'end_turn' })) // 任务完成后才回，且不再发 idle
      }
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(r.content).toBe('ans')
    expect(r.stop_reason).toBe('end_turn')
  })

  it('tool_call 首帧 + plan 更新被消费（不计 unknown），活动可视化出帧', async () => {
    const acts: any[] = []
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'run ls', kind: 'execute', status: 'pending', rawInput: { cmd: 'ls' } } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', title: 'done' } }))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'plan', entries: [{ content: '步骤一' }] } }))
        send(reply(msg.id, { stopReason: 'end_turn' }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, onActivity: (a) => acts.push(a), signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(meta.unknownUpdates).toBe(0)
    expect(acts.some((a) => a.kind === 'tool_use' && a.id === 't1')).toBe(true)
    expect(acts.some((a) => a.kind === 'tool_result' && a.id === 't1')).toBe(true)
    expect(acts.some((a) => a.kind === 'text' && String(a.text).includes('步骤一'))).toBe(true)
  })

  it('user_message_chunk（load 回放帧）忽略不计 unknown', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'user_message_chunk', content: [{ type: 'text', text: 'echo' }] } }))
        send(reply(msg.id, { stopReason: 'end_turn' }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(meta.unknownUpdates).toBe(0)
    expect(r.content).toBe('') // 用户回声不进 agent 正文
  })
})

describe('runAcpSubsession — createViaSessionNew：acp 模式 ade session/new（id 由服务端生成，2026-07-23）', () => {
  it('session/new 帧顶层 snake_case，含全部必填字段（含归属 user_id），无 _meta 包裹、无 user_session_id', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'session_abc123' }))
      if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
    })
    const { result: r } = await runAcpSubsession({ ...ACP_MODE, factory, title: 'T', signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(r.user_session_id).toBe('session_abc123')
    const newMsg = sent.find((m) => m.method === 'session/new')
    expect(newMsg.params).toEqual({
      // 无 user_session_id：会话 id 由服务端生成（2026-07-23 决策），客户端从响应取回
      workspace_id: 'ws-1',
      // 会话归属用户：与 REST 路 httpCreate payload 同口径，connect query 同源
      user_id: '100',
      ade_id: '200',
      ade_role: 'Op',
      project_id: 'proj-789',
      client_type: 'app',
      process_mode: 'default',
      // 子会话 = A2A（2026-07-24 决策）：主 agent 会话落 0（普通对话），agent 起的子会话落 2，
      // 服务端据此把「用户对话」与「agent 自建会话」分开统计/展示。
      session_type: 2,
      title: 'T',
    })
  })

  it('identity.user_id 为空（未注入 ICODE_USER_ID）→ session/new 整键省略 user_id，不发空串', async () => {
    // 空串会顶掉服务端自己的兜底归属，故不把空值发出去；REST 路 httpCreate 与隧道同口径。
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'session_abc123' }))
      if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
    })
    const { result: r } = await runAcpSubsession({
      ...ACP_MODE,
      identity: { ...IDENTITY, user_id: '' },
      factory,
      title: 'T',
      signal: new AbortController().signal,
    })
    expect(r.error).toBeUndefined()
    const newMsg = sent.find((m) => m.method === 'session/new')
    expect(newMsg.params).not.toHaveProperty('user_id')
    expect(newMsg.params.workspace_id).toBe('ws-1')
  })

  it('握手序 = session/new → initialize → session/prompt（与 v2 相反，真机 2026-07-21 复核：initialize 内部按 connect query 的 session_id 查会话，会话未建先回 -32602）', async () => {
    const order: string[] = []
    let sessionCreated = false
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const msg = JSON.parse(data)
          order.push(msg.method)
          const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
          if (msg.method === 'initialize') {
            // 真机行为复现：initialize 会话未建先回 -32602 "Session <id> not found"（真机 210ms 实测帧）
            if (!sessionCreated) {
              return queueMicrotask(() =>
                ev.onMessage(
                  JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Invalid params', data: { detail: 'Session session_abc123 not found' } } }),
                ),
              )
            }
            return reply({ protocolVersion: 2, agentCapabilities: {} })
          }
          if (msg.method === 'session/new') {
            sessionCreated = true
            return reply({ sessionId: msg.params.user_session_id ?? 'session_abc123' })
          }
          if (msg.method === 'session/prompt') return reply({ stopReason: 'end_turn' })
        },
        close() {},
      }
      return socket
    }
    const { result: r } = await runAcpSubsession({ ...ACP_MODE, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(order.filter((m) => m === 'session/new' || m === 'initialize' || m === 'session/prompt')).toEqual(['session/new', 'initialize', 'session/prompt'])
  })

  it('connect 只带 user_id（会话未建）+ 服务端建会话回 id：wire 契约 §3 后续帧按该 id 归属，不被判外来', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'session_xyz' }))
      if (msg.method === 'session/prompt') {
        send(notify('session/update', { sessionId: 'session_xyz', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'ok' } } }))
        send(reply(msg.id, { stopReason: 'end_turn' }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({
      ...ACP_MODE,
      endpoint: buildConnectUrl('wss://x/api/acp/connect', '', '100'),
      factory,
      signal: new AbortController().signal,
    })
    expect(r.error).toBeUndefined()
    expect(r.content).toBe('ok')
    expect(meta.foreignFrames).toBe(0)
    expect(sent.find((m) => m.method === 'session/prompt').params.sessionId).toBe('session_xyz')
  })

  it('服务端自选会话 id → 客户端全盘采用（帧归属基准 = 服务端 id，2026-07-23 决策）', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'server-assigned-different-id' }))
      if (msg.method === 'session/prompt') {
        // 服务端后续帧带的是它建会话时生成的 id：客户端按它对齐才不会被判"外来帧"丢弃
        send(notify('session/update', { sessionId: 'server-assigned-different-id', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'ok' } } }))
        send(reply(msg.id, { stopReason: 'end_turn' }))
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...ACP_MODE, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(r.user_session_id).toBe('server-assigned-different-id')
    expect(r.content).toBe('ok')
    expect(meta.foreignFrames).toBe(0)
    expect(sent.find((m) => m.method === 'session/prompt').params.sessionId).toBe('server-assigned-different-id')
  })

  it('identity.ade_role 空 → fail-closed protocol_error，session/new 帧压根不发出（不把空值发给服务端）', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'session_abc123' }))
    })
    const { result: r } = await runAcpSubsession({
      ...ACP_MODE,
      factory,
      identity: { ...IDENTITY, ade_role: '' },
      signal: new AbortController().signal,
    })
    expect(r.error?.code).toBe('protocol_error')
    expect(r.error?.message).toContain('ade_role')
    expect(sent.find((m) => m.method === 'session/new')).toBeUndefined()
  })

  it('processMode 空串 → session/new 兜底 process_mode:"default"（服务端空串回 -32603 not a valid ProcessMode）', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, agentCapabilities: {} }))
      if (msg.method === 'session/new') return send(reply(msg.id, { sessionId: 'session_abc123' }))
      if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
    })
    const { result: r } = await runAcpSubsession({ ...ACP_MODE, factory, processMode: '', signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(sent.find((m) => m.method === 'session/new').params.process_mode).toBe('default')
  })
})

describe('runAcpSubsession — traceId 注入（服务端 _start_acp_span 逐帧提取 _meta.traceId）', () => {
  it('opts.traceId 存在 → 全部出站帧 params._meta.traceId 注入（initialize 既有 _meta 合并不丢）', async () => {
    const ac = new AbortController()
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        queueMicrotask(() => ac.abort()) // 走 cancel notification 路径，覆盖 notify 注入
      }
    })
    await runAcpSubsession({ ...COMMON, factory, traceId: 'sess-1-abc123', signal: ac.signal })
    for (const m of sent.filter((f) => f.method)) {
      expect(m.params?._meta?.traceId).toBe('sess-1-abc123')
    }
    // 合并不覆盖：initialize 自带的 session 元数据与注入的 traceId 共存
    const initMsg = sent.find((m) => m.method === 'initialize')
    expect(initMsg.params._meta).toEqual({ serviceMode: 'Agent', sessionId: 's', traceId: 'sess-1-abc123' })
  })

  it('缺省不传 traceId → 不额外注入 trace 元数据', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle' } }))
      }
    })
    await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    // initialize 恒带会话元数据但不含 traceId；prompt 帧零 _meta
    expect(sent.find((m) => m.method === 'initialize').params._meta).toEqual({ serviceMode: 'Agent', sessionId: 's' })
    expect(sent.find((m) => m.method === 'session/prompt').params._meta).toBeUndefined()
  })
})

describe('runAcpSubsession — initialize 按方言分支 strict（review P1：防 version/形状交叉放行）', () => {
  const okAfterInit = (send: (s: string) => void, msg: any) => {
    if (msg.method === 'session/prompt') return send(reply(msg.id, { stopReason: 'end_turn' }))
  }

  it('v2 形状（capabilities.session）但 protocolVersion=1 → protocol_error（v2 必须 ===2）', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 1, capabilities: { session: {} } }))
      okAfterInit(send, msg)
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error?.code).toBe('protocol_error')
  })

  it('v2 形状但 protocolVersion=99 → protocol_error（任意数字不放行）', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 99, capabilities: { session: {} } }))
      okAfterInit(send, msg)
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error?.code).toBe('protocol_error')
  })

  it('ade 形状（agentCapabilities）protocolVersion=1 → 通过（服务端硬编码 1 的容忍面）', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 1, agentCapabilities: { loadSession: true } }))
      okAfterInit(send, msg)
    })
    const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
  })

  it('ade 形状但 protocolVersion 非 1/2（字符串 "2" / 3）→ protocol_error', async () => {
    for (const bad of ['2', 3] as const) {
      const { factory } = fakeFactory((send, msg) => {
        if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: bad, agentCapabilities: {} }))
        okAfterInit(send, msg)
      })
      const { result: r } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
      expect(r.error?.code).toBe('protocol_error')
    }
  })
})

describe('runAcpSubsession — 入站 JSON-RPC batch 帧展开（review P2：契约"接受 batch 数组"，此前数组被静默忽略）', () => {
  it('响应与 update 打包成数组帧 → 逐条展开正常收口', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        // prompt ACK + 两条 update + idle 全部打包成一个 batch 数组帧
        send(
          JSON.stringify([
            { jsonrpc: '2.0', id: msg.id, result: {} },
            { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: [{ type: 'text', text: 'bat' }] } } },
            { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: [{ type: 'text', text: 'ched' }] } } },
            { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' } } },
          ]),
        )
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    expect(r.content).toBe('batched')
    expect(meta.updateFrames).toBe(3)
  })
})

// ── 活性超时 + 心跳（2026-07-08 heartbeat-liveness-timeout）──────────
describe('runAcpSubsession — 活性 idle 重置（长 turn 存活）', () => {
  it('session/update 帧持续到达（间隔 < idle）→ idle 不断重置，累计超单份 idle 仍收口成功', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {})) // v2 空 ACK
        // 帧在 40 / 80ms 到达（各 < 60ms idle，逐次重置）；110ms 才终态——远超单份 idle(60)
        setTimeout(() => send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'a' } } })), 40)
        setTimeout(() => send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'b' } } })), 80)
        setTimeout(() => send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'done' } })), 110)
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 60, signal: new AbortController().signal })
    expect(r.error).toBeUndefined() // 若 idle 不重置会在 60ms 前 timeout
    expect(r.content).toBe('ab')
    expect(r.stop_reason).toBe('done')
    expect(meta.idleResets).toBeGreaterThanOrEqual(2)
  })

  it('prompt 后彻底静默（无帧无 ack）→ idleTimeoutMs 后 timeout(idle)', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      // session/prompt 不回、不推任何帧 → idle 计时器兜底
      if (msg.method === 'session/close') queueMicrotask(() => send(reply(msg.id, {})))
    })
    const start = Date.now()
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 60, signal: new AbortController().signal })
    expect(r.error?.code).toBe('timeout')
    expect(meta.timeoutPhase).toBe('idle')
    expect(Date.now() - start).toBeLessThan(400)
  })

  it('外来会话帧 / 畸形帧不重置 idle → idle 按时触发（review #2 守卫）', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {})) // v2 ACK：这次响应重置一次 idle（合法），之后计时从此刻起
        // 之后只发外来会话帧（wrong sessionId）+ 畸形帧，间隔 < idle(80)：都不该重置 idle
        setTimeout(() => send(notify('session/update', { sessionId: 'OTHER', update: { sessionUpdate: 'agent_message_chunk', messageId: 'x', content: { type: 'text', text: 'nope' } } })), 40)
        setTimeout(() => send('{not json'), 50)
        setTimeout(() => send(notify('session/update', { sessionId: 'OTHER', update: { sessionUpdate: 'agent_message_chunk', messageId: 'x', content: { type: 'text', text: 'nope' } } })), 60)
      }
    })
    const start = Date.now()
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 80, signal: new AbortController().signal })
    expect(r.error?.code).toBe('timeout')
    expect(meta.timeoutPhase).toBe('idle')
    expect(meta.foreignFrames).toBeGreaterThanOrEqual(2)
    // 关键判别：idle 从 ACK(~0ms) 起算约 80ms 触发（~81ms）；若外来/畸形帧误重置，末帧在 60ms → 会拖到 ~140ms
    expect(Date.now() - start).toBeLessThan(130)
  })

  it('绝对上限：帧持续流但永不终态 → absoluteTimeoutMs 后 timeout(absolute)', async () => {
    let iv: ReturnType<typeof setInterval> | undefined
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        iv = setInterval(() => send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: '.' } } })), 20)
      }
      if (msg.method === 'session/close') queueMicrotask(() => send(reply(msg.id, {})))
    })
    // idle 宽松（1000）不会先触发；absolute 小（120）→ 兜底收口
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 1000, absoluteTimeoutMs: 120, signal: new AbortController().signal })
    if (iv) clearInterval(iv)
    expect(r.error?.code).toBe('timeout')
    expect(meta.timeoutPhase).toBe('absolute')
  })
})

describe('runAcpSubsession — 心跳', () => {
  it('socket open 后按 heartbeatIntervalMs 周期发 {type:heartbeat}，meta.heartbeatsSent 计数；settle 后停发', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        setTimeout(() => send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'done' } })), 95)
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, heartbeatIntervalMs: 30, signal: new AbortController().signal })
    expect(r.error).toBeUndefined()
    const heartbeats = sent.filter((m) => m.type === 'heartbeat')
    expect(heartbeats.length).toBeGreaterThanOrEqual(2) // ~95ms / 30ms
    // 精确形状（#9）：adeworker 按 msg.get("type") in ("heartbeat","ping") 识别；帧不得掺入 JSON-RPC 字段
    expect(heartbeats[0]).toEqual({ type: 'heartbeat' })
    expect(meta.heartbeatsSent).toBe(heartbeats.length)
    const after = sent.filter((m) => m.type === 'heartbeat').length
    await new Promise((r2) => setTimeout(r2, 70)) // settle 后再等 2 个间隔
    expect(sent.filter((m) => m.type === 'heartbeat').length).toBe(after)
  })

  it('heartbeat_ack 重置 idle（撑过单份 idle）且不计 unknownUpdates', async () => {
    const { factory } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        // 只回 heartbeat_ack（无 session/update）在 40/80ms → 重置 60ms idle；110ms 才终态
        setTimeout(() => send(JSON.stringify({ type: 'heartbeat_ack' })), 40)
        setTimeout(() => send(JSON.stringify({ type: 'heartbeat_ack' })), 80)
        setTimeout(() => send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'done' } })), 110)
      }
    })
    const { result: r, meta } = await runAcpSubsession({ ...COMMON, factory, idleTimeoutMs: 60, signal: new AbortController().signal })
    expect(r.error).toBeUndefined() // heartbeat_ack 撑过了 60ms idle（若不重置会 timeout）
    expect(meta.unknownUpdates).toBe(0)
  })

  it('heartbeatIntervalMs: 0（COMMON 默认）→ 不发心跳', async () => {
    const { factory, sent } = fakeFactory((send, msg) => {
      if (msg.method === 'initialize') return send(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
      if (msg.method === 'session/prompt') {
        send(reply(msg.id, {}))
        send(notify('session/update', { sessionId: 's', update: { sessionUpdate: 'state_update', state: 'idle', stopReason: 'done' } }))
      }
    })
    const { meta } = await runAcpSubsession({ ...COMMON, factory, signal: new AbortController().signal })
    expect(sent.filter((m) => m.type === 'heartbeat').length).toBe(0)
    expect(meta.heartbeatsSent).toBe(0)
  })
})

/**
 * 回归：request() 先 registerPending 再 sendRequestFrame。send 同步抛（socket 已断）时若不回滚，
 * 调用方拿到的是同步 throw、而非那个已注册的 promise —— 它无人持有、无 rejection handler，
 * 随后 failPending() 拒绝它就成了未处理拒绝，pending map 也残留。
 */
describe('runAcpSubsession — send 同步抛的 pending 回滚', () => {
  function throwingSocketFactory(throwOn: string): AcpSocketFactory {
    return async (_url, ev) => ({
      send(data: string) {
        const msg = JSON.parse(data) as { method?: string; id?: number }
        if (msg.method === throwOn) throw new Error('socket write failed')
        queueMicrotask(() => {
          if (msg.method === 'initialize') ev.onMessage(reply(msg.id, { protocolVersion: 2, capabilities: { session: {} } }))
          else if (msg.method === 'session/new') ev.onMessage(reply(msg.id, { sessionId: 's' }))
        })
      },
      close() {
        queueMicrotask(() => ev.onClose(1000))
      },
    })
  }

  it('initialize 的 send 同步抛 → 结构化错误返回，且不产生未处理拒绝', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      const { result } = await runAcpSubsession({
        ...COMMON,
        factory: throwingSocketFactory('initialize'),
        signal: new AbortController().signal,
      })
      expect(result.error).toBeDefined()
      expect(result.error?.message).toContain('socket write failed')
      // 让 failPending / microtask 队列跑完，未处理拒绝若存在会在此窗口冒出来
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  // session/new 与 initialize 同样走 request()。（session/prompt 不走：它在 sendPrompt 里直连
  // socket.send，pending 的 reject 路由到有人 await 的 done，天然不会未处理拒绝。）
  it('session/new 的 send 同步抛（acp 模式首帧）→ 同样不产生未处理拒绝', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    try {
      const { result } = await runAcpSubsession({
        ...ACP_MODE,
        factory: throwingSocketFactory('session/new'),
        signal: new AbortController().signal,
      })
      expect(result.error).toBeDefined()
      expect(result.error?.message).toContain('socket write failed')
      await new Promise((r) => setTimeout(r, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
