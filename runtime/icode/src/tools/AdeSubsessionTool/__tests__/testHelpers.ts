import type { AcpSocket, AcpSocketFactory } from '../acpClient.js'

/**
 * 本目录测试的共享夹具（2026-07-10 去重：withEnv 曾 4 份拷贝、标准 fake 服务端曾 2 份拷贝）。
 * acpClient.test.ts / wireContract.test.ts / tool.test.ts 里的帧级脚本 fake 是各自测试主题
 * 所需的显式控制（自定 prompt 应答/推流/中途 abort），刻意不并入本 helper。
 */

/** 设 vars（值为 undefined = 删除该 key），fn 结束后原样还原。
 *  sync fn 同步还原（env.test 依赖 it 内连续多次调用）；async fn 在 finally 还原。 */
export function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>): void | Promise<void> {
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k]
    if (vars[k] === undefined) delete process.env[k]
    else process.env[k] = vars[k]
  }
  const restore = () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
  let result: void | Promise<void>
  try {
    result = fn()
  } catch (e) {
    restore()
    throw e
  }
  if (result instanceof Promise) return result.finally(restore)
  restore()
  return result
}

export interface FakeOpts {
  /** session/delete 的应答：'ok' 回成功 | 'error' 回 JSON-RPC error | 'silent' 不应答（模拟旧服务端） */
  deleteReply?: 'ok' | 'error' | 'silent'
  /** initialize 回非法形状（模拟握手失败，此时 sessionIdRef 未赋值） */
  failInitialize?: boolean
  /** 不应答 session/close（真实 adeworker 的行为：_handle_cancel 无 _send_ws） */
  silentClose?: boolean
  /** 收到 session/prompt 后直接断连、不应答（进 finally 前 socket 已死） */
  dropOnPrompt?: boolean
  /** session/close 的 send 同步抛（帧未发出，不入 sent）——测 teardown 对发送失败的如实记账 */
  throwOnClose?: boolean
}

/** 标准应答型 fake ACP 服务端：initialize/session·new(S)/prompt(end_turn)/close/delete 全应答，
 *  出站帧记入 sent；行为分叉走 opts。 */
export function makeAcpSocketFactory(sent: any[] = [], opts: FakeOpts = {}): AcpSocketFactory {
  return async (_url, ev) => {
    const socket: AcpSocket = {
      send(data: string) {
        const msg = JSON.parse(data)
        if (opts.throwOnClose && msg.method === 'session/close') throw new Error('send failed (socket just died)')
        sent.push(msg)
        const reply = (result: unknown) => queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })))
        if (msg.method === 'initialize') {
          if (opts.failInitialize) reply({ protocolVersion: 99 })
          else reply({ protocolVersion: 2, capabilities: { session: {} } })
        } else if (msg.method === 'session/new') {
          // 2026-07-23 起客户端不传 user_session_id：服务端生成 id 并回显（真实 adeworker 用 uuid）。
          // 这里统一落回历史字面量 'S'（deleteOnClose.test.ts 等既有断言复用），
          // 仍显式传 id 的历史用例保持回显语义。
          reply({ sessionId: msg.params?.user_session_id ?? 'S' })
        } else if (msg.method === 'session/prompt') {
          if (opts.dropOnPrompt) queueMicrotask(() => ev.onClose(1006))
          else reply({ stopReason: 'end_turn' })
        } else if (msg.method === 'session/close') {
          if (!opts.silentClose) reply({})
        } else if (msg.method === 'session/delete') {
          if (opts.deleteReply === 'error') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } })))
          } else if (opts.deleteReply !== 'silent') {
            reply({})
          }
        }
      },
      close() {
        queueMicrotask(() => ev.onClose(1000))
      },
    }
    return socket
  }
}
