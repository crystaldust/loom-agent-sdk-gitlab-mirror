import { describe, it, expect } from 'bun:test'
import { runAcpSubsession } from '../acpClient.js'
import { makeAcpSocketFactory as makeFactory } from './testHelpers.js'

// 收尾删除（spec docs/specs/2026-07-09-subsession-delete-on-close-design.md）：
// 知识库子会话在 session/close 之后追加 session/delete 回收服务端会话记录。
// 服务端 session/close 走 _handle_cancel（只取消 agent 任务，不删会话，且不应答），故删除必须显式发，
// 且不能等 close 的 ack。

const IDENTITY = { user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'Op', project_id: 'proj-789' }

/** 走 http 模式（externalSessionId = REST 预建会话 id）：本文件测的是收尾帧序
 *  （close / delete），与建会话方言无关，只需要一个已就绪的会话。'S' 与共享夹具
 *  （testHelpers 的 session/new 缺省回值）保持一致，入站帧按它对齐。 */
const BASE = {
  endpoint: 'ws://x',
  identity: IDENTITY,
  prompt: 'P',
  processMode: 'default',
  externalSessionId: 'S',
  connectTimeoutMs: 5000,
  idleTimeoutMs: 5000,
  absoluteTimeoutMs: 10000,
  heartbeatIntervalMs: 0,
  budgetChars: 16000,
}

// FakeOpts / makeFactory 已提为本目录共享夹具（testHelpers.ts），行为逐字不变

const methodsOf = (sent: any[]) => sent.map((m) => m.method)

describe('runAcpSubsession — deleteOnClose 收尾删除（spec 2026-07-09）', () => {
  it('deleteOnClose:true → close 之后发 session/delete（request 型，带 sessionId），outcome=ok', async () => {
    const sent: any[] = []
    const { result, meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent),
      signal: new AbortController().signal,
      deleteOnClose: true,
    })

    expect(result.error).toBeUndefined()
    const methods = methodsOf(sent)
    // 时序：close 先于 delete。服务端 WS 循环顺序处理帧，故次序由「发送顺序」保证，与 ack 无关。
    expect(methods).toContain('session/close')
    expect(methods.indexOf('session/delete')).toBeGreaterThan(methods.indexOf('session/close'))

    const del = sent.find((m) => m.method === 'session/delete')
    expect(del.id).toBeDefined() // request 型（服务端回显 request_id）
    expect(del.params.sessionId).toBe('S')
    expect(meta.deleteOutcome).toBe('ok')
    expect(meta.cleanupVerification).toBe('acknowledged')
  })

  it('服务端从不应答 session/close（真实 adeworker）→ 不等它的 ack，靠 delete 的 ack 收口，全程远快于 2s 超时', async () => {
    const sent: any[] = []
    const started = Date.now()
    const { result, meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent, { silentClose: true }),
      signal: new AbortController().signal,
      deleteOnClose: true,
    })
    const elapsed = Date.now() - started

    expect(result.error).toBeUndefined()
    expect(methodsOf(sent)).toContain('session/close') // 帧照发（v2 服务端仍会 ack）
    expect(meta.deleteOutcome).toBe('ok') // delete 的 ack 回来即证明 close 已被顺序处理完
    expect(meta.closeOutcome).toBe('not-awaited')
    // 回归护栏：若退回「串行 await close 的 ack」，这里会吃满 2s 超时
    expect(elapsed).toBeLessThan(1_000)
  })

  it('close 帧 send 同步抛（连接刚死）→ closeOutcome=failed 如实记账，不冒充 not-awaited；delete 照常', async () => {
    const sent: any[] = []
    const { meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent, { throwOnClose: true }),
      signal: new AbortController().signal,
      deleteOnClose: true,
    })
    expect(methodsOf(sent)).not.toContain('session/close') // 帧未发出
    expect(methodsOf(sent)).toContain('session/delete')
    expect(meta.closeOutcome).toBe('failed')
    expect(meta.deleteOutcome).toBe('ok')
  })

  it('缺省（不传 deleteOnClose）→ 不发 session/delete，outcome=disabled（守 wire-contract 默认帧序）', async () => {
    const sent: any[] = []
    const { meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent),
      signal: new AbortController().signal,
    })

    expect(methodsOf(sent)).not.toContain('session/delete')
    expect(meta.deleteOutcome).toBe('disabled')
    expect(meta.cleanupVerification).toBe('not_requested')
    // 无 delete 时仍 await close 的 ack（保持旧行为：确保 close 帧在 socket.close() 前完成往返）
    expect(meta.closeOutcome).toBe('ok')
  })

  it('delete 返回 JSON-RPC error → outcome=failed，工具结果不受影响（fail-safe，非 fail-closed）', async () => {
    const sent: any[] = []
    const { result, meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent, { deleteReply: 'error' }),
      signal: new AbortController().signal,
      deleteOnClose: true,
    })

    expect(result.error).toBeUndefined() // 清理失败不污染检索结果
    expect(result.stop_reason).toBe('end_turn')
    expect(meta.deleteOutcome).toBe('failed')
    expect(meta.cleanupVerification).toBe('unconfirmed')
  })

  it('进 finally 前连接已断 → close/delete 都不发，outcome=socket-dead（不向死连接空等超时）', async () => {
    const sent: any[] = []
    const { meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent, { dropOnPrompt: true }),
      signal: new AbortController().signal,
      deleteOnClose: true,
    })

    expect(methodsOf(sent)).not.toContain('session/close')
    expect(methodsOf(sent)).not.toContain('session/delete')
    expect(meta.deleteOutcome).toBe('socket-dead')
    expect(meta.cleanupVerification).toBe('unconfirmed')
    expect(meta.closeOutcome).toBe('socket-dead')
  })

  it('initialize 失败但预建会话 id 存在 → 仍发 delete 回收预建会话（spec §3.4），close 因无 sessionId 跳过', async () => {
    const sent: any[] = []
    const { result, meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent, { failInitialize: true }),
      signal: new AbortController().signal,
      externalSessionId: 'pre-built-1',
      deleteOnClose: true,
    })

    expect(result.error?.code).toBe('protocol_error')
    // sessionIdRef 未赋值（握手就失败），但 socket 活着且预建 id 已存在 → 必须清理
    expect(methodsOf(sent)).not.toContain('session/close')
    const del = sent.find((m) => m.method === 'session/delete')
    expect(del).toBeDefined()
    expect(del.params.sessionId).toBe('pre-built-1')
    expect(meta.deleteOutcome).toBe('ok')
    expect(meta.closeOutcome).toBe('no-session')
  })

  it('initialize guard 拒绝预建会话后不发 prompt，仍 delete 回收会话', async () => {
    const sent: any[] = []
    const { result, meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent),
      signal: new AbortController().signal,
      externalSessionId: 'guarded-pre-built-1',
      deleteOnClose: true,
      initializeGuard: () => ({
        ok: false,
        code: 'unavailable',
        message: 'integration capability is no longer available: gitlab-subagent',
      }),
    })

    expect(result.error?.code).toBe('unavailable')
    expect(methodsOf(sent)).not.toContain('session/prompt')
    const del = sent.find((m) => m.method === 'session/delete')
    expect(del.params.sessionId).toBe('guarded-pre-built-1')
    expect(meta.deleteOutcome).toBe('ok')
  })

  it('旧服务端不认 session/delete（静默）→ outcome=failed，且只吃一份 2s 超时（不与 close 叠加）', async () => {
    const sent: any[] = []
    const started = Date.now()
    const { result, meta } = await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent, { deleteReply: 'silent', silentClose: true }),
      signal: new AbortController().signal,
      deleteOnClose: true,
    })
    const elapsed = Date.now() - started

    expect(result.error).toBeUndefined()
    expect(meta.deleteOutcome).toBe('failed')
    expect(elapsed).toBeLessThan(3_500) // 一份 2s，而非 close 2s + delete 2s
  })

  it('用户取消（abort）→ cancel/close 之后照发 delete（spec §3.6：取消的检索更该删）', async () => {
    const sent: any[] = []
    const ac = new AbortController()
    const factory: AcpSocketFactory = async (_url, ev) => ({
      send(data: string) {
        const msg = JSON.parse(data)
        sent.push(msg)
        const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
        if (msg.method === 'initialize') reply({ protocolVersion: 2, capabilities: { session: {} } })
        else if (msg.method === 'session/new') reply({ sessionId: 'S' })
        else if (msg.method === 'session/prompt') queueMicrotask(() => ac.abort()) // 只 ACK 不发 idle，随后取消
        else if (msg.method === 'session/close' || msg.method === 'session/delete') reply({})
      },
      close() {
        queueMicrotask(() => ev.onClose(1000))
      },
    })

    const { result, meta } = await runAcpSubsession({ ...BASE, factory, signal: ac.signal, deleteOnClose: true })

    expect(result.error?.code).toBe('cancelled')
    const methods = methodsOf(sent)
    expect(methods).toContain('session/cancel')
    expect(methods).toContain('session/close') // 防真空：close 缺席时下面的 indexOf 比较会假绿
    expect(methods.indexOf('session/delete')).toBeGreaterThan(methods.indexOf('session/close'))
    expect(meta.deleteOutcome).toBe('ok')
  })

  it('delete 帧带 traceId（与其他出站帧一致）', async () => {
    const sent: any[] = []
    await runAcpSubsession({
      ...BASE,
      factory: makeFactory(sent),
      signal: new AbortController().signal,
      deleteOnClose: true,
      traceId: 'trace-abc',
    })

    const del = sent.find((m) => m.method === 'session/delete')
    expect(del.params._meta.traceId).toBe('trace-abc')
  })
})
