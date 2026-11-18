import { afterEach, describe, expect, it } from 'bun:test'
import { runAcpSubsession, type AcpSocketFactory } from '../acpClient.js'
import { __setTeardownLogForTest, __setTimeoutMsForTest, runConfiguredSubsession } from '../configuredSubsession.js'
import type { InitializeGuard, SubsessionEnv } from '../types.js'
import sessionNewFixture from '../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/session-new.json'

const KEY = '_aicoda.tech/subagentCapabilities'
const IDENTITY = { user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'Op', project_id: 'proj-789' }
const POLICY_KEY = '_aicoda.tech/integrationSubsession'
const LEGACY_CATALOG = { [KEY]: [{ name: 'gitlab-subagent', summary: '', description: '' }] }
const CATALOG = { ...LEGACY_CATALOG, [POLICY_KEY]: { delegationPolicyVersion: 1 } }
type Frame = { id?: number; method: string; params: Record<string, unknown> }

afterEach(() => {
  __setTeardownLogForTest(null)
  __setTimeoutMsForTest(null)
})

function makePeer(options: {
  capabilities?: unknown
  rejectUpdate?: boolean
  onUpdate?: () => void
  holdUpdate?: boolean
  afterUpdateAck?: () => void
  closeAfterUpdateAck?: boolean
} = {}) {
  const frames: Frame[] = []
  const order: string[] = []
  const factory: AcpSocketFactory = async (_url, events) => ({
    send(data) {
      const frame: Frame = JSON.parse(data)
      frames.push(frame)
      order.push(frame.method)
      const reply = (result: unknown) => queueMicrotask(() => events.onMessage(JSON.stringify({
        jsonrpc: '2.0', id: frame.id, result,
      })))
      if (frame.method === 'session/new') reply({ sessionId: 'S' })
      if (frame.method === 'initialize') reply({
        protocolVersion: 2,
        agentCapabilities: options.capabilities ?? CATALOG,
      })
      if (frame.method === 'session/update') {
        options.onUpdate?.()
        if (options.rejectUpdate) {
          queueMicrotask(() => events.onMessage(JSON.stringify({
            jsonrpc: '2.0', id: frame.id,
            error: { code: -32602, message: 'unsupported update Bearer test-update-secret' },
          })))
        } else if (!options.holdUpdate) {
          reply(null)
          if (options.afterUpdateAck) queueMicrotask(options.afterUpdateAck)
          if (options.closeAfterUpdateAck) queueMicrotask(() => events.onClose(1006))
        }
      }
      if (frame.method === 'session/prompt') {
        queueMicrotask(() => events.onMessage(JSON.stringify({
          jsonrpc: '2.0', method: 'session/update',
          params: { sessionId: 'S', update: {
            sessionUpdate: 'agent_message_chunk', messageId: 'M',
            content: { type: 'text', text: 'delegation result' },
          } },
        })))
        reply({ stopReason: 'end_turn' })
      }
      if (frame.method === 'session/close' || frame.method === 'session/delete') reply({})
    },
    close() { queueMicrotask(() => events.onClose(1000)) },
  })
  return { frames, order, factory }
}

function runAcp(peer: ReturnType<typeof makePeer>, delegatedSubagent?: string, delegatedPrompt?: string) {
  return runAcpSubsession({
    factory: peer.factory, endpoint: 'ws://fixture', identity: IDENTITY,
    prompt: 'P', title: 'T', processMode: 'default', createViaSessionNew: true,
    signal: new AbortController().signal, connectTimeoutMs: 1000,
    idleTimeoutMs: 1000, absoluteTimeoutMs: 2000, heartbeatIntervalMs: 0,
    budgetChars: 16000, delegatedSubagent, delegatedPrompt, deleteOnClose: true,
  })
}

async function runHttp(peer: ReturnType<typeof makePeer>, options: {
  delegatedSubagent?: string
  delegatedPrompt?: string
  initializeGuard?: InitializeGuard
  signal?: AbortSignal
} = { delegatedSubagent: 'gitlab-subagent' }) {
  let createBody: unknown
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      peer.order.push('http/create')
      createBody = await request.json()
      return Response.json({ code: 200, data: { user_session_id: 'S' } })
    },
  })
  const environment: SubsessionEnv = {
    endpoint: 'ws://fixture', createMode: 'http', serverUrl: server.url.origin,
    adeResourceId: '29', bearer: 'fixture-bearer', identity: IDENTITY,
  }
  try {
    const outcome = await runConfiguredSubsession({ prompt: 'P' }, options.signal ?? new AbortController().signal, {
      environment, socketFactory: peer.factory, deleteOnClose: true,
      caller: 'integration_subsession', ...options,
    })
    return { ...outcome, createBody }
  } finally {
    server.stop(true)
  }
}

describe('子会话委派传输', () => {
  for (const mode of ['acp', 'http'] as const) {
    it(`${mode} does not delegate to a server without the safe delegation policy`, async () => {
      const peer = makePeer({ capabilities: LEGACY_CATALOG })
      const { result, meta } = mode === 'acp'
        ? await runAcp(peer, 'gitlab-subagent', 'DIRECT')
        : await runHttp(peer, { delegatedSubagent: 'gitlab-subagent', delegatedPrompt: 'DIRECT' })
      expect(result.error).toBeUndefined()
      expect(peer.frames.some(frame => frame.method === 'session/new' && 'delegated_subagent' in frame.params)).toBe(false)
      expect(peer.order).not.toContain('session/update')
      expect(meta.delegation).toBe('unsupported_policy')
      expect(peer.frames.find(frame => frame.method === 'session/prompt')?.params.prompt)
        .toEqual([{ type: 'text', text: 'P' }])
    })
  }

  for (const mode of ['acp', 'http'] as const) {
    for (const supported of [true, false]) {
      it(`${mode} 仅在 initialize 确认委派有效后选直接执行正文：${supported}`, async () => {
        const peer = makePeer({ capabilities: supported ? CATALOG : {} })
        const { meta } = mode === 'acp'
          ? await runAcp(peer, 'gitlab-subagent', 'DIRECT')
          : await runHttp(peer, { delegatedSubagent: 'gitlab-subagent', delegatedPrompt: 'DIRECT' })

        expect(meta.delegation).toBe(supported ? 'effective' : 'unsupported_engine')
        expect(peer.frames.find(frame => frame.method === 'session/prompt')?.params.prompt)
          .toEqual([{ type: 'text', text: supported ? 'DIRECT' : 'P' }])
      })
    }
  }

  it('HTTP 委派更新拒绝后保留原正文，避免把多 Agent 当成直接委派', async () => {
    const peer = makePeer({ rejectUpdate: true })
    await runHttp(peer, { delegatedSubagent: 'gitlab-subagent', delegatedPrompt: 'DIRECT' })
    expect(peer.frames.find(frame => frame.method === 'session/prompt')?.params.prompt)
      .toEqual([{ type: 'text', text: 'P' }])
  })

  it('ACP 创建无委派会话，initialize 核验安全策略后更新目标', async () => {
    const peer = makePeer()
    const { result, meta } = await runAcp(peer, 'gitlab-subagent')

    expect(result.content).toBe('delegation result')
    expect({ method: peer.frames[0].method, params: peer.frames[0].params }).toEqual(sessionNewFixture)
    expect(peer.order).toEqual(['session/new', 'initialize', 'session/update', 'session/prompt', 'session/close', 'session/delete'])
    expect(peer.frames.find(frame => frame.method === 'session/update')?.params.update).toEqual({
      sessionUpdate: 'delegated_subagent_update', delegatedSubagent: 'gitlab-subagent',
    })
    expect(meta.delegation).toBe('effective')
  })

  it('未配置委派时保持原出站帧，日志判为 off', async () => {
    const peer = makePeer()
    const { meta } = await runAcp(peer)

    expect(peer.frames[0].params).not.toHaveProperty('delegated_subagent')
    expect(peer.order).not.toContain('session/update')
    expect(meta.delegation).toBe('off')
  })

  it('HTTP 依次 create、initialize、update、prompt，REST body 不携带委派', async () => {
    const peer = makePeer()
    const { result, meta, createBody } = await runHttp(peer)

    expect(result.error).toBeUndefined()
    expect(createBody).not.toHaveProperty('delegated_subagent')
    expect(peer.order).toEqual(['http/create', 'initialize', 'session/update', 'session/prompt', 'session/close', 'session/delete'])
    expect(peer.frames.find(frame => frame.method === 'session/update')?.params).toMatchObject({
      sessionId: 'S', update: { sessionUpdate: 'delegated_subagent_update', delegatedSubagent: 'gitlab-subagent' },
    })
    expect(meta.delegation).toBe('effective')
  })

  for (const [label, capabilities, status] of [
    ['目标未列出', { [KEY]: [{ name: 'other-subagent' }] }, 'fallback_not_listed'],
    ['空目录', { [KEY]: [] }, 'unsupported_engine'],
    ['旧服务端缺字段', {}, 'unsupported_engine'],
    ['畸形目录', { [KEY]: 'gitlab-subagent' }, 'fallback_not_listed'],
  ] as const) {
    it(`${label}时保留结果且 HTTP 不发送 update`, async () => {
      const peer = makePeer({ capabilities })
      const { result, meta } = await runHttp(peer)

      expect(result.content).toBe('delegation result')
      expect(peer.order).not.toContain('session/update')
      expect(meta.delegation).toBe(status)
    })

    it(`${label}时 ACP 不设置委派目标`, async () => {
      const peer = makePeer({ capabilities })
      const { result, meta } = await runAcp(peer, 'gitlab-subagent')

      expect(result.content).toBe('delegation result')
      expect(peer.frames[0].params).not.toHaveProperty('delegated_subagent')
      expect(peer.order).not.toContain('session/update')
      expect(meta.delegation).toBe(status)
    })
  }

  for (const policy of [null, {}, { delegationPolicyVersion: '1' }, { delegationPolicyVersion: 2 }]) {
    it(`拒绝未知或非法安全策略：${JSON.stringify(policy)}`, async () => {
      const peer = makePeer({ capabilities: { ...LEGACY_CATALOG, [POLICY_KEY]: policy } })
      const { result, meta } = await runAcp(peer, 'gitlab-subagent', 'DIRECT')
      expect(result.error).toBeUndefined()
      expect(meta.delegation).toBe('unsupported_policy')
      expect(peer.order).not.toContain('session/update')
      expect(peer.frames.find(frame => frame.method === 'session/prompt')?.params.prompt).toEqual([{ type: 'text', text: 'P' }])
    })
  }

  it('HTTP update 返回 RPC error 时继续 prompt，初始化和收尾日志均记录 update_failed', async () => {
    const logs: Array<{ message: string; meta: unknown }> = []
    __setTeardownLogForTest((message, meta) => { logs.push({ message, meta }) })
    const peer = makePeer({ rejectUpdate: true })
    const { result, meta } = await runHttp(peer, {
      delegatedSubagent: 'gitlab-subagent', initializeGuard: () => ({ ok: true }),
    })

    expect(result.error).toBeUndefined()
    expect(result.content).toBe('delegation result')
    expect(meta.delegation).toBe('update_failed')
    for (const message of ['subsession_initialize', 'subsession_teardown']) {
      expect(logs.find(log => log.message === message)?.meta).toMatchObject({ delegation: 'update_failed' })
    }
    expect(JSON.stringify(logs)).not.toContain('test-update-secret')
  })

  it('HTTP guard 拒绝后不发送 update 或 prompt', async () => {
    const peer = makePeer()
    const { result } = await runHttp(peer, {
      delegatedSubagent: 'gitlab-subagent',
      initializeGuard: () => ({ ok: false, code: 'unavailable', message: 'capability removed' }),
    })

    expect(result.error?.code).toBe('unavailable')
    expect(peer.order).not.toContain('session/update')
    expect(peer.order).not.toContain('session/prompt')
  })

  it('等待 HTTP update 时取消，不继续 prompt 且完整清理预建会话', async () => {
    const controller = new AbortController()
    const peer = makePeer({ holdUpdate: true, onUpdate: () => queueMicrotask(() => controller.abort()) })
    const { result, meta } = await runHttp(peer, {
      delegatedSubagent: 'gitlab-subagent', signal: controller.signal,
    })

    expect(result.error?.code).toBe('cancelled')
    expect(peer.order).not.toContain('session/prompt')
    expect(peer.order).toContain('session/cancel')
    expect(meta.closeOutcome).toBe('not-awaited')
    expect(meta.deleteOutcome).toBe('ok')
  })

  it('HTTP update ACK 后同轮取消，不抢发 prompt', async () => {
    const controller = new AbortController()
    const peer = makePeer({ afterUpdateAck: () => controller.abort() })
    const { result } = await runHttp(peer, {
      delegatedSubagent: 'gitlab-subagent', signal: controller.signal,
    })

    expect(result.error?.code).toBe('cancelled')
    expect(peer.order).not.toContain('session/prompt')
  })

  it('HTTP update ACK 后同轮断连，不向死连接发送 prompt', async () => {
    const peer = makePeer({ closeAfterUpdateAck: true })
    const { result } = await runHttp(peer)

    expect(result.error?.code).toBe('unavailable')
    expect(peer.order).not.toContain('session/prompt')
  })

  it('HTTP update 超时保留握手失败，不把超时当成旧服务端降级', async () => {
    __setTimeoutMsForTest(50)
    const peer = makePeer({ holdUpdate: true })
    const { result, meta } = await runHttp(peer)

    expect(result.error?.code).toBe('timeout')
    expect(meta.failureStage).toBe('delegation_update')
    expect(meta.delegation).toBe('update_failed')
    expect(peer.order).not.toContain('session/prompt')
    expect(meta.deleteOutcome).toBe('ok')
  })
})
