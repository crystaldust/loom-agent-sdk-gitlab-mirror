import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { getSessionSettingsCache, resetSettingsCache, setSessionSettingsCache } from '../../../utils/settings/settingsCache.js'
import type { AcpSocketEvents, AcpSocketFactory } from '../../../tools/AdeSubsessionTool/acpClient.js'
import { __setTeardownLogForTest } from '../../../tools/AdeSubsessionTool/configuredSubsession.js'
import type { SubsessionActivity } from '../../acp/adeTurnCollector.js'
import {
  IntegrationSubsessionInvocationError,
  IntegrationSubsessionInvoker,
} from '../IntegrationSubsessionInvoker.js'
import { ADE_INTEGRATION_CAPABILITIES_KEY } from '../protocol.js'
import type { IntegrationToolInput } from '../types.js'

const INPUT: IntegrationToolInput = {
  task: '给 MR 添加评论',
  target: { project: 'loom/loom-agent-client', mergeRequestIid: 607 },
}

const CAPABILITY = {
  name: 'gitlab-subagent',
  summary: '操作 GitLab Issue/MR',
  description: '管理 GitLab Issue 和 MR',
}

const ENVIRONMENT = {
  endpoint: 'ws://integration.example/acp',
  createMode: 'acp' as const,
  serverUrl: '',
  adeResourceId: '',
  bearer: '',
  identity: {
    user_id: 'user-1',
    ade_id: 'ade-1',
    workspace_id: 'workspace-1',
    ade_role: 'Operator',
    project_id: 'project-1',
  },
}

let savedSettings: ReturnType<typeof getSessionSettingsCache>
beforeEach(() => {
  savedSettings = getSessionSettingsCache()
  setSessionSettingsCache({ settings: {}, errors: [] })
})

afterEach(() => {
  __setTeardownLogForTest(null)
  if (savedSettings) setSessionSettingsCache(savedSettings)
  else resetSettingsCache()
})

type Frame = Record<string, any>

class ChildServer {
  readonly newParams: Record<string, unknown>[] = []
  readonly promptParams: Record<string, unknown>[] = []
  readonly updateParams: Record<string, unknown>[] = []
  readonly sessionIds: string[] = []
  readonly methodsByChild: Record<string, string[]> = {}
  activeSockets = 0
  factoryCalls = 0
  promptCount = 0
  private readonly pendingPrompts: Array<() => void> = []

  constructor(
    private readonly childCatalog: unknown = { [ADE_INTEGRATION_CAPABILITIES_KEY]: [CAPABILITY] },
    private readonly keepPromptOpen = false,
    private readonly rejectPrompt = false,
    private readonly disconnectOnPrompt = false,
  ) {}

  readonly factory: AcpSocketFactory = async (_url, events) => {
    this.factoryCalls += 1
    this.activeSockets += 1
    let sessionId = ''
    return {
      send: (data: string) => {
        const frame = JSON.parse(data) as Frame
        const reply = (result: unknown) => queueMicrotask(() => {
          events.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
        })
        if (frame.method === 'session/new') {
          this.newParams.push(frame.params)
          sessionId = `child-${this.sessionIds.length + 1}`
          this.sessionIds.push(sessionId)
          this.methodsByChild[sessionId] = ['session/new']
          reply({ sessionId })
          return
        }
        this.methodsByChild[sessionId]?.push(frame.method)
        if (frame.method === 'initialize') {
          reply({ protocolVersion: 2, agentCapabilities: this.childCatalog })
        } else if (frame.method === 'session/update') {
          this.updateParams.push(frame.params)
          reply(null)
        } else if (frame.method === 'session/prompt') {
          this.promptParams.push(frame.params)
          this.promptCount += 1
          if (this.disconnectOnPrompt) {
            queueMicrotask(() => events.onClose(1006))
            return
          }
          if (this.rejectPrompt) {
            queueMicrotask(() => {
              events.onMessage(JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                error: {
                  code: -32001,
                  message: 'remote child failed with Bearer test-secret-token',
                },
              }))
            })
            return
          }
          const complete = () => {
            events.onMessage(JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  messageId: 'message-1',
                  content: { type: 'text', text: `${sessionId}-result` },
                },
              },
            }))
            reply({ stopReason: 'end_turn' })
          }
          if (this.keepPromptOpen) {
            this.pendingPrompts.push(complete)
          } else {
            complete()
          }
        } else if (frame.method === 'session/close' || frame.method === 'session/delete') {
          reply({})
        }
      },
      close: () => {
        this.activeSockets -= 1
        queueMicrotask(() => events.onClose(1000))
      },
    }
  }

  releaseNextPrompt(): void {
    this.pendingPrompts.shift()?.()
  }
}

function makeInvoker(server: ChildServer): IntegrationSubsessionInvoker {
  return new IntegrationSubsessionInvoker({ environment: ENVIRONMENT, socketFactory: server.factory })
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (predicate()) return
    await Promise.resolve()
  }
  throw new Error('expected child invocation to start')
}

async function expectNoUnhandledRejections(action: () => Promise<void>): Promise<void> {
  const unhandled: unknown[] = []
  const capture = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', capture)
  try {
    await action()
    await new Promise(resolve => setTimeout(resolve, 0))
  } finally {
    process.off('unhandledRejection', capture)
  }
  expect(unhandled).toEqual([])
}

describe('IntegrationSubsessionInvoker', () => {
  it('prompt 发出后断线保留原会话并禁止普通重试', async () => {
    const server = new ChildServer(undefined, false, false, true)
    const invoker = makeInvoker(server)
    const error = await invoker.invoke('gitlab-subagent', 'request-uncertain', INPUT, {
      signal: new AbortController().signal,
    }).catch(error => error)
    expect(error).toMatchObject({
      code: 'outcome_unknown', retryable: false,
      requestId: 'request-uncertain', userSessionId: 'child-1',
    })
    expect(error.message).toContain('Do not resubmit')
    expect(server.promptCount).toBe(1)
    await invoker.dispose()
  })
  it('默认将 integration capability 名直接作为委派目标，保留 prompt 元数据', async () => {
    const server = new ChildServer({
      [ADE_INTEGRATION_CAPABILITIES_KEY]: [CAPABILITY],
      '_aicoda.tech/subagentCapabilities': [{ name: CAPABILITY.name }],
      '_aicoda.tech/integrationSubsession': { delegationPolicyVersion: 1 },
    })
    const invoker = makeInvoker(server)

    await invoker.invoke('gitlab-subagent', 'request-delegated', INPUT, { signal: new AbortController().signal })

    expect(server.newParams[0]).not.toHaveProperty('delegated_subagent')
    expect(server.updateParams[0]).toEqual({
      sessionId: 'child-1', update: { sessionUpdate: 'delegated_subagent_update', delegatedSubagent: 'gitlab-subagent' },
      _meta: expect.any(Object),
    })
    expect(server.promptParams[0].prompt).toEqual([
      expect.objectContaining({ type: 'text', text: expect.stringContaining('请直接使用当前可用的 gitlab-subagent 集成工具') }),
    ])
    expect(server.promptParams[0]._meta).toMatchObject({
      'aicoda.tech': { integrationCapability: { name: 'gitlab-subagent', requestId: 'request-delegated' } },
    })
    await invoker.dispose()
  })

  it('关闭内核 settings 开关后不发送委派字段', async () => {
    setSessionSettingsCache({ settings: { integrationSubsessionDelegation: false }, errors: [] })
    const server = new ChildServer()
    const invoker = makeInvoker(server)

    await invoker.invoke('gitlab-subagent', 'request-off', INPUT, { signal: new AbortController().signal })

    expect(server.newParams[0]).not.toHaveProperty('delegated_subagent')
    await invoker.dispose()
  })

  it('依赖运行时 MCP 工具的 teambition-subagent 保留多 Agent 路径', async () => {
    const server = new ChildServer({
      [ADE_INTEGRATION_CAPABILITIES_KEY]: [{ ...CAPABILITY, name: 'teambition-subagent' }],
    })
    const invoker = makeInvoker(server)

    await invoker.invoke('teambition-subagent', 'request-mcp', INPUT, { signal: new AbortController().signal })

    expect(server.newParams[0]).not.toHaveProperty('delegated_subagent')
    await invoker.dispose()
  })

  it('无 active child 时 waitForIdle 立即完成', async () => {
    const invoker = makeInvoker(new ChildServer())

    await invoker.waitForIdle()

    await invoker.dispose()
  })

  it('waitForIdle 等 active child 自然完成，不发送 cancel', async () => {
    const server = new ChildServer(undefined, true)
    const invoker = makeInvoker(server)
    const active = invoker.invoke(
      'gitlab-subagent',
      'request-drain',
      INPUT,
      { signal: new AbortController().signal },
    )
    await waitFor(() => server.promptCount === 1)
    let drained = false
    const drain = invoker.waitForIdle().then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)

    server.releaseNextPrompt()

    await expect(active).resolves.toMatchObject({ stopReason: 'end_turn' })
    await drain
    expect(drained).toBe(true)
    expect(server.methodsByChild['child-1']).not.toContain('session/cancel')
    await invoker.dispose()
  })

  it('每次 invoke 建立独立 child，并在关闭后删除', async () => {
    const server = new ChildServer()
    const invoker = makeInvoker(server)
    const activities: SubsessionActivity[] = []
    const invokeOptions = {
      signal: new AbortController().signal,
      onActivity: (activity: SubsessionActivity) => activities.push(activity),
    }

    const first = await invoker.invoke('gitlab-subagent', 'request-1', INPUT, invokeOptions)
    const second = await invoker.invoke('gitlab-subagent', 'request-2', INPUT, invokeOptions)

    expect(first).toEqual({ content: 'child-1-result', truncated: false, stopReason: 'end_turn' })
    expect(second).toEqual({ content: 'child-2-result', truncated: false, stopReason: 'end_turn' })
    expect(activities).toEqual([
      { kind: 'text', text: 'child-1-result' },
      { kind: 'text', text: 'child-2-result' },
    ])
    expect(server.sessionIds).toEqual(['child-1', 'child-2'])
    expect(server.methodsByChild).toEqual({
      'child-1': ['session/new', 'initialize', 'session/prompt', 'session/close', 'session/delete'],
      'child-2': ['session/new', 'initialize', 'session/prompt', 'session/close', 'session/delete'],
    })
    await invoker.dispose()
  })

  it('child 目录缺失目标能力时拒绝，且不发送 prompt', async () => {
    const server = new ChildServer({ [ADE_INTEGRATION_CAPABILITIES_KEY]: [] })
    const invoker = makeInvoker(server)

    await expect(
      invoker.invoke('gitlab-subagent', 'request-2', INPUT, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'unavailable', retryable: false })
    expect(server.promptCount).toBe(0)
    await invoker.dispose()
  })

  it('child 目录整份被拒绝时按 protocol_error 拒绝，且不发送 prompt', async () => {
    const server = new ChildServer({
      [ADE_INTEGRATION_CAPABILITIES_KEY]: [CAPABILITY, { ...CAPABILITY, summary: '' }],
    })
    const invoker = makeInvoker(server)

    await expect(
      invoker.invoke('gitlab-subagent', 'request-rejected', INPUT, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'protocol_error', retryable: false })
    expect(server.promptCount).toBe(0)
    await invoker.dispose()
  })

  it('child 目录字段存在但不是数组时按 protocol_error 拒绝，且不发送 prompt', async () => {
    const server = new ChildServer({ [ADE_INTEGRATION_CAPABILITIES_KEY]: { name: 'gitlab-subagent' } })
    const invoker = makeInvoker(server)

    await expect(
      invoker.invoke('gitlab-subagent', 'request-wrong-type', INPUT, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'protocol_error', retryable: false })
    expect(server.promptCount).toBe(0)
    await invoker.dispose()
  })

  it('child 目录含目标能力和空字段项时剔除无效项并继续发送 prompt', async () => {
    const captured: Array<{ message: string; meta: any }> = []
    __setTeardownLogForTest((message, meta) => captured.push({ message, meta }))
    const server = new ChildServer({
      [ADE_INTEGRATION_CAPABILITIES_KEY]: [
        CAPABILITY,
        { name: 'teambition-subagent', summary: '', description: '操作 Teambition' },
        { name: 'wecom-subagent', summary: '操作企业微信', description: '' },
      ],
    })
    const invoker = makeInvoker(server)

    await expect(
      invoker.invoke('gitlab-subagent', 'request-dropped-items', INPUT, { signal: new AbortController().signal }),
    ).resolves.toEqual({ content: 'child-1-result', truncated: false, stopReason: 'end_turn' })
    expect(server.promptCount).toBe(1)
    expect(captured.find(event => event.message === 'subsession_initialize')?.meta).toMatchObject({
      outcome: 'ok',
      validCount: 1,
      droppedCount: 2,
      targetPresent: true,
      droppedIssues: [
        { index: 1, name: 'teambition-subagent', reason: 'empty_summary' },
        { index: 2, name: 'wecom-subagent', reason: 'empty_description' },
      ],
    })
    await invoker.dispose()
  })

  it('child 目标能力自身字段为空时按 unavailable 拒绝，且不发送 prompt', async () => {
    const captured: Array<{ message: string; meta: any }> = []
    __setTeardownLogForTest((message, meta) => captured.push({ message, meta }))
    const server = new ChildServer({
      [ADE_INTEGRATION_CAPABILITIES_KEY]: [
        { ...CAPABILITY, summary: '' },
        { name: 'lark-subagent', summary: '操作飞书', description: '发送飞书消息' },
      ],
    })
    const invoker = makeInvoker(server)

    await expect(
      invoker.invoke('gitlab-subagent', 'request-invalid-target', INPUT, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'unavailable', retryable: false })
    expect(server.promptCount).toBe(0)
    expect(captured.find(event => event.message === 'subsession_initialize')?.meta).toMatchObject({
      outcome: 'rejected',
      validCount: 1,
      droppedCount: 1,
      targetPresent: false,
      droppedIssues: [
        { index: 0, name: 'gitlab-subagent', reason: 'empty_summary' },
      ],
    })
    await invoker.dispose()
  })

  it('runner 返回 error 时保留低敏元数据但不透传远端正文', async () => {
    const captured: Array<{ message: string; meta: any }> = []
    __setTeardownLogForTest((message, meta) => captured.push({ message, meta }))
    const invoker = makeInvoker(new ChildServer(undefined, false, true))

    const invocation = invoker.invoke('gitlab-subagent', 'request-error', INPUT, {
      signal: new AbortController().signal,
    })

    const error = await invocation.catch(reason => reason)

    expect(error).toBeInstanceOf(IntegrationSubsessionInvocationError)
    expect(error).toMatchObject({ code: 'backend_error', retryable: false, userSessionId: 'child-1' })
    expect(error.message).toBe(
      'integration invocation failed: backend_error (requestId=request-error)',
    )
    expect(error.message).not.toContain('test-secret-token')
    expect(captured.find(event => event.message === 'subsession_teardown')?.meta).toMatchObject({
      transportError: 'backend_error',
      failureStage: 'prompt',
      rpcCode: -32001,
    })
    await invoker.dispose()
  })

  it('disable 只拒绝新调用，不取消 active child', async () => {
    const server = new ChildServer({ [ADE_INTEGRATION_CAPABILITIES_KEY]: [CAPABILITY] }, true)
    const invoker = makeInvoker(server)
    const active = invoker.invoke('gitlab-subagent', 'request-3', INPUT, { signal: new AbortController().signal })
    await waitFor(() => server.promptCount === 1)
    invoker.disable()

    await expect(
      invoker.invoke('gitlab-subagent', 'request-4', INPUT, { signal: new AbortController().signal }),
    ).rejects.toThrow('integration invoker disabled')
    await invoker.dispose()
    await expect(active).rejects.toMatchObject({ code: 'cancelled', retryable: false })
  })

  it('dispose 取消 active child，等待 teardown 并禁止后续调用', async () => {
    const server = new ChildServer({ [ADE_INTEGRATION_CAPABILITIES_KEY]: [CAPABILITY] }, true)
    const invoker = makeInvoker(server)
    const invocation = invoker.invoke('gitlab-subagent', 'request-3', INPUT, { signal: new AbortController().signal })

    await invoker.dispose()

    await expect(invocation).rejects.toMatchObject({ code: 'cancelled', retryable: false })
    expect(server.activeSockets).toBe(0)
    await expect(
      invoker.invoke('gitlab-subagent', 'request-4', INPUT, { signal: new AbortController().signal }),
    ).rejects.toThrow('integration invoker disposed')
  })

  it('调用方在 invoke 前已取消时返回 typed cancelled，且不创建 socket', async () => {
    await expectNoUnhandledRejections(async () => {
      const server = new ChildServer()
      const invoker = makeInvoker(server)
      const controller = new AbortController()
      controller.abort()

      await expect(
        invoker.invoke('gitlab-subagent', 'request-pre-abort', INPUT, { signal: controller.signal }),
      ).rejects.toMatchObject({ code: 'cancelled', retryable: false })
      expect(server.factoryCalls).toBe(0)
      expect(server.activeSockets).toBe(0)
      await invoker.dispose()
    })
  })

  it('调用方调用中取消时发送 cancel 并完成 close/delete/socket teardown', async () => {
    await expectNoUnhandledRejections(async () => {
      const server = new ChildServer(undefined, true)
      const invoker = makeInvoker(server)
      const controller = new AbortController()
      const invocation = invoker.invoke('gitlab-subagent', 'request-mid-abort', INPUT, { signal: controller.signal })
      await waitFor(() => server.promptCount === 1)

      controller.abort()

      await expect(invocation).rejects.toMatchObject({ code: 'cancelled', retryable: false })
      expect(server.activeSockets).toBe(0)
      expect(server.methodsByChild['child-1']).toEqual([
        'session/new', 'initialize', 'session/prompt', 'session/cancel', 'session/close', 'session/delete',
      ])
      await invoker.dispose()
    })
  })

  it('dispose 并发取消两个 active child，等待两条 teardown 收敛', async () => {
    await expectNoUnhandledRejections(async () => {
      const server = new ChildServer(undefined, true)
      const invoker = makeInvoker(server)
      const first = invoker.invoke('gitlab-subagent', 'request-dispose-1', INPUT, { signal: new AbortController().signal })
      const second = invoker.invoke('gitlab-subagent', 'request-dispose-2', INPUT, { signal: new AbortController().signal })
      await waitFor(() => server.promptCount === 2)

      await invoker.dispose()

      await expect(first).rejects.toMatchObject({ code: 'cancelled', retryable: false })
      await expect(second).rejects.toMatchObject({ code: 'cancelled', retryable: false })
      expect(server.activeSockets).toBe(0)
      expect(server.methodsByChild['child-1']).toContain('session/delete')
      expect(server.methodsByChild['child-2']).toContain('session/delete')
    })
  })

  it('socket factory 失败时返回 typed unavailable，且不遗留 active socket', async () => {
    await expectNoUnhandledRejections(async () => {
      const invoker = new IntegrationSubsessionInvoker({
        environment: ENVIRONMENT,
        socketFactory: async () => {
          throw new Error('socket factory failed')
        },
      })

      const invocation = invoker.invoke(
        'gitlab-subagent',
        'request-factory-failure',
        INPUT,
        { signal: new AbortController().signal },
      )
      const drained = invoker.waitForIdle()

      await expect(invocation).rejects.toMatchObject({ code: 'unavailable', retryable: true })
      await drained
      await invoker.dispose()
    })
  })
})
