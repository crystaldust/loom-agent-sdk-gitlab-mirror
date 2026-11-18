import { describe, expect, test } from 'bun:test'
import { AcpRpcCore, HEARTBEAT_FRAME, initializeParams, type AcpRpcHooks } from '../socketRpc.js'

function makeCore(overrides?: Partial<AcpRpcHooks>) {
  const sent: string[] = []
  const frames: unknown[] = []
  const notifications: unknown[] = []
  let activity = 0
  const core = new AcpRpcCore({
    sendToLive: (d) => sent.push(d),
    onFrame: (m) => frames.push(m),
    onActivity: () => activity++,
    onNotification: (m) => notifications.push(m),
    mapRpcError: (e) => new Error(`rpc:${String(e.code)}:${String(e.message ?? '')}`),
    ...overrides,
  })
  return { core, sent, frames, notifications, activity: () => activity }
}

describe('AcpRpcCore', () => {
  test('pending 分发：result resolve / error 经 mapRpcError reject', async () => {
    const { core } = makeCore()
    const id1 = core.nextId()
    const p1 = core.register(id1)
    core.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: id1, result: { ok: 1 } }))
    expect(await p1).toEqual({ ok: 1 })

    const id2 = core.nextId()
    const p2 = core.register(id2)
    core.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: id2, error: { code: -32602, message: 'bad' } }))
    await expect(p2).rejects.toThrow('rpc:-32602:bad')
    expect(core.has(id1)).toBe(false)
    expect(core.has(id2)).toBe(false)
  })

  test('batch 数组帧展开（契约：也接受 batch 数组）', async () => {
    const { core, notifications } = makeCore()
    const id = core.nextId()
    const p = core.register(id)
    core.handleFrame(JSON.stringify([
      { jsonrpc: '2.0', id, result: 'r' },
      { jsonrpc: '2.0', method: 'session/update', params: { x: 1 } },
    ]))
    expect(await p).toBe('r')
    expect(notifications).toHaveLength(1)
  })

  test('heartbeat_ack 吞掉：算 onFrame + onActivity，不进 onNotification', () => {
    const { core, frames, notifications, activity } = makeCore()
    core.handleFrame('{"type":"heartbeat_ack"}')
    expect(frames).toHaveLength(1)
    expect(activity()).toBe(1)
    expect(notifications).toHaveLength(0)
  })

  test('服务端→客户端 request 一律 -32601（经 sendToLive），send 抛错静默', () => {
    const { core, sent } = makeCore()
    core.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'fs/read', params: {} }))
    expect(sent).toHaveLength(1)
    const reply = JSON.parse(sent[0])
    expect(reply).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'method not found: fs/read' } })
    // send 抛错不外溢
    const throwing = new AcpRpcCore({ sendToLive: () => { throw new Error('dead') }, mapRpcError: (e) => new Error(String(e.code)) })
    expect(() => throwing.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'x' }))).not.toThrow()
  })

  test('未知 id 的响应：算活性但静默忽略；畸形帧不算活性', () => {
    const { core, activity } = makeCore()
    core.handleFrame(JSON.stringify({ jsonrpc: '2.0', id: 999, result: 'stray' }))
    expect(activity()).toBe(1)
    core.handleFrame('not json')
    expect(activity()).toBe(1)
  })

  test('method 通知走 onNotification，不回 -32601（无 id）', () => {
    const { core, sent, notifications } = makeCore()
    core.handleFrame(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {} }))
    expect(notifications).toHaveLength(1)
    expect(sent).toHaveLength(0)
  })

  test('failPending：全部在等的 pending 以同错误 reject 并清空', async () => {
    const { core } = makeCore()
    const p1 = core.register(core.nextId())
    const p2 = core.register(core.nextId())
    core.failPending(new Error('socket closed'))
    await expect(p1).rejects.toThrow('socket closed')
    await expect(p2).rejects.toThrow('socket closed')
  })

  test('rejectPending 回滚 / discard 静默出队', async () => {
    const { core } = makeCore()
    const id = core.nextId()
    const p = core.register(id)
    core.rejectPending(id, new Error('send failed'))
    await expect(p).rejects.toThrow('send failed')
    const id2 = core.nextId()
    void core.register(id2)
    core.discard(id2)
    expect(core.has(id2)).toBe(false)
  })

  test('requestFrame/notifyFrame：mapOutboundParams 是出站唯一变换点', () => {
    const { core } = makeCore({ mapOutboundParams: (p) => ({ ...(p as object), _meta: { traceId: 't1' } }) })
    const req = JSON.parse(core.requestFrame(1, 'session/prompt', { a: 1 }))
    expect(req).toEqual({ jsonrpc: '2.0', id: 1, method: 'session/prompt', params: { a: 1, _meta: { traceId: 't1' } } })
    const ntf = JSON.parse(core.notifyFrame('session/cancel', { b: 2 }))
    expect(ntf.params._meta.traceId).toBe('t1')
  })

  test('initializeParams：serviceMode 与可选 sessionId 双方言形状 SSOT', () => {
    expect(initializeParams('Agent', 'loom-icode')).toEqual({
      protocolVersion: 2, info: { name: 'loom-icode', version: '0' }, capabilities: {}, _meta: { serviceMode: 'Agent' },
    })
    expect(initializeParams('LLM', 'loom-icode-llm', { sessionId: 'tunnel-session-1' })._meta).toEqual({
      serviceMode: 'LLM',
      sessionId: 'tunnel-session-1',
    })
    expect(initializeParams('Agent', 'loom-icode', { sessionId: '   ' })._meta).toEqual({ serviceMode: 'Agent' })
    expect(initializeParams('Agent', 'loom-icode', { sessionId: ' child-1 ' })._meta.sessionId).toBe(' child-1 ')
    expect(HEARTBEAT_FRAME).toBe('{"type":"heartbeat"}')
  })
})
