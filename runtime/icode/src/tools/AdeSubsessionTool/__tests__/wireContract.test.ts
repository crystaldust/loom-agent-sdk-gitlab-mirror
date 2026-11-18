import { describe, it, expect } from 'bun:test'
import { runAcpSubsession, type AcpSocket, type AcpSocketFactory } from '../acpClient.js'

// 双实现 wire-contract gate（内核侧）：驱动一次完整 acp 模式 run（initialize → session/new →
// session/prompt → abort 触发 session/cancel → finally 收尾 session/close），去 id 归一化后
// 逐帧与 codec 侧共享 fixture 比对。单边改动即红（历史上 close notification vs request 已漂移过一次）。
//
// fixture SSOT 在 packages/loom-acp-codec/test/fixtures/wire-contract/*.json（codec 侧
// wire-contract.test.ts 断言 builder 产物 = 同一批 fixture）；本文件只读，不重复定义契约。
//
// session/delete 有意不在这批共享 fixture 里：codec 服务的是宿主主会话（acpTransport），主会话没有
// 「删除用户会话」语义，为不存在的宿主能力加 builder 是过度设计。delete 是子会话独有的收尾帧
// （deleteOnClose，缺省 false 故默认帧序不变），形状由 __tests__/deleteOnClose.test.ts 钉死。
// spec: docs/specs/2026-07-09-subsession-delete-on-close-design.md
import initializeFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/initialize.json'
import sessionNewFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/session-new.json'
import promptFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/prompt.json'
import promptSkillFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/prompt-skill.json'
import cancelFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/cancel.json'
import closeFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/close.json'
import { KNOWLEDGE_MANAGEMENT_SKILL_NAME, buildSkillResourceLink } from '../../AskKnowledgeBaseTool/skillLink.js'

const IDENTITY = { user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'Op', project_id: 'proj-789' }

/** initialize.info 是动态字段（client name/version），替换为占位后再比较。
 *  与 codec 侧 wire-contract.test.ts 同一约定；测试内自持小副本，SSOT 归 codec 侧。 */
function normalizeInfo(p: unknown): unknown {
  return JSON.parse(JSON.stringify(p).replace(/"info":\{[^}]*\}/, '"info":{"name":"<client>","version":"<version>"}'))
}


describe('双实现 wire-contract gate（内核侧 acpClient 出站帧 = codec 侧 fixture）', () => {
  it('initialize / session/new / session/prompt / session/cancel / session/close 逐帧与共享 fixture 等价', async () => {
    const ac = new AbortController()
    const sent: any[] = []
    // fake ACP server：initialize → session/new（sessionId 直接给 "S"，免去后续归一化）→
    // session/prompt 只 ACK 不发 idle，随后触发 abort（生成中用户取消场景，走 session/cancel 路径）；
    // finally 阶段的 session/close 自动 ack，防 2s 小超时拖慢测试。
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const msg = JSON.parse(data)
          sent.push(msg)
          if (msg.method === 'initialize') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, capabilities: { session: {} } } })))
          } else if (msg.method === 'session/new') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'S' } })))
          } else if (msg.method === 'session/prompt') {
            queueMicrotask(() => {
              ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
              queueMicrotask(() => ac.abort())
            })
          } else if (msg.method === 'session/close') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })))
          }
        },
        close() {
          queueMicrotask(() => ev.onClose(1000))
        },
      }
      return socket
    }

    const { result } = await runAcpSubsession({
      factory,
      endpoint: 'ws://x',
      identity: IDENTITY,
      prompt: 'P',
      processMode: 'default',
      // acp 模式：本函数自己发 ade session/new —— 与 codec 侧 buildSessionNewAde 是同一形状，
      // 也是两侧唯一都跑生产的建会话路径（http 模式由工具层 REST 预建，不发本帧）
      createViaSessionNew: true,
      title: 'T',
      signal: ac.signal,
      connectTimeoutMs: 5000,
      idleTimeoutMs: 5000,
      absoluteTimeoutMs: 10000,
      heartbeatIntervalMs: 0,
      budgetChars: 16000,
    })
    expect(result.error?.code).toBe('cancelled')

    const toFixtureShape = (m: any) => ({ method: m.method, params: m.params })

    // acp 模式握手序与 v2 相反：session/new 先建会话，initialize 才能在服务端
    // get_session_by_user_sid 查到（Task 14 真机 smoke 复核）
    expect(sent.filter((m) => m.method === 'initialize' || m.method === 'session/new').map((m) => m.method)).toEqual(['session/new', 'initialize'])

    const initializeMsg = sent.find((m) => m.method === 'initialize')
    expect(initializeMsg.params._meta).toMatchObject({ serviceMode: 'Agent', sessionId: 'S' })
    // 共享 fixture 仍描述无会话上下文时的基础帧；子会话在其上追加的 sessionId 由本测试单独钉住。
    const { sessionId: _sessionId, ...initializeMeta } = initializeMsg.params._meta
    expect({
      method: initializeMsg.method,
      params: normalizeInfo({ ...initializeMsg.params, _meta: initializeMeta }),
    }).toEqual(initializeFixture)

    // 内核不传 user_session_id（服务端生成），codec 侧比对前剥掉它 —— 见 codec wire-contract.test.ts
    const sessionNewMsg = sent.find((m) => m.method === 'session/new')
    expect(toFixtureShape(sessionNewMsg)).toEqual(sessionNewFixture)

    const promptMsg = sent.find((m) => m.method === 'session/prompt')
    expect(toFixtureShape(promptMsg)).toEqual(promptFixture)

    const cancelMsg = sent.find((m) => m.method === 'session/cancel')
    expect(cancelMsg.id).toBeUndefined() // notification（非 request）
    expect(toFixtureShape(cancelMsg)).toEqual(cancelFixture)

    const closeMsg = sent.find((m) => m.method === 'session/close')
    expect(closeMsg.id).toBeDefined() // v2 session/close 是 request 型（Task 9）
    expect(toFixtureShape(closeMsg)).toEqual(closeFixture)
  })

  it('extraPromptBlocks(skill resource_link) 的 session/prompt 帧与 prompt-skill fixture 等价（spec 2026-09-28 §4.1）', async () => {
    const sent: any[] = []
    const factory: AcpSocketFactory = async (_url, ev) => {
      const socket: AcpSocket = {
        send(data: string) {
          const msg = JSON.parse(data)
          sent.push(msg)
          if (msg.method === 'initialize') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, capabilities: { session: {} } } })))
          } else if (msg.method === 'session/new') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'S' } })))
          } else if (msg.method === 'session/prompt') {
            queueMicrotask(() => {
              ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }))
              ev.onMessage(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'state_update', state: 'idle' } } }))
            })
          } else if (msg.method === 'session/close') {
            queueMicrotask(() => ev.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })))
          }
        },
        close() {
          queueMicrotask(() => ev.onClose(1000))
        },
      }
      return socket
    }
    await runAcpSubsession({
      factory,
      endpoint: 'ws://x',
      identity: IDENTITY,
      prompt: 'P',
      processMode: 'default',
      // 本用例只关心 prompt 帧形状，用 http 模式（会话已由工具层 REST 预建）最省：不发 session/new。
      // fake server 与入站 session/update 用的会话 id 都是 'S'。
      externalSessionId: 'S',
      signal: new AbortController().signal,
      connectTimeoutMs: 5000,
      idleTimeoutMs: 5000,
      absoluteTimeoutMs: 10000,
      heartbeatIntervalMs: 0,
      budgetChars: 16000,
      extraPromptBlocks: [buildSkillResourceLink(KNOWLEDGE_MANAGEMENT_SKILL_NAME)],
    })
    const promptMsg = sent.find((m) => m.method === 'session/prompt')
    expect({ method: promptMsg.method, params: promptMsg.params }).toEqual(promptSkillFixture)
  })
})
