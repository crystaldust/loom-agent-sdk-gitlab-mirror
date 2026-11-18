import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { Tool, ToolUseContext } from '../../../Tool.js'
import type {
  AcpSocketEvents,
  AcpSocketFactory,
  AcpSocketOpts,
} from '../../../tools/AdeSubsessionTool/acpClient.js'
import { ToolSearchTool } from '../../../tools/ToolSearchTool/ToolSearchTool.js'
import { toolToAPISchema } from '../../../utils/api.js'
import { getToolSchemaCache } from '../../../utils/toolSchemaCache.js'
import { HEARTBEAT_FRAME } from '../../acp/socketRpc.js'
import { IntegrationGatewayRuntime } from '../IntegrationGatewayRuntime.js'
import type { LocalIntegrationRegistration } from '../localRegistry.js'
import { ADE_INTEGRATION_CAPABILITIES_KEY } from '../protocol.js'

const REMOTE_CAPABILITY = {
  name: 'gitlab-subagent',
  summary: '操作 GitLab Issue/MR',
  description: '远端 GitLab 完整说明',
}

type Frame = Record<string, any>

class FakeGatewayServer {
  readonly sent: Frame[] = []
  readonly socketOptions: Array<AcpSocketOpts | undefined> = []
  closeCalls = 0
  events: AcpSocketEvents | undefined

  constructor(
    private readonly initializeResult: unknown = {
      protocolVersion: 2,
      agentCapabilities: {
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [REMOTE_CAPABILITY],
      },
    },
    private readonly sessionId = 'integration-session-1',
    private readonly acknowledgeClose = true,
    private readonly closeFailures = 0,
  ) {}

  readonly factory: AcpSocketFactory = async (_url, events, options) => {
    this.events = events
    this.socketOptions.push(options)
    return {
      send: data => {
        const frame = JSON.parse(data) as Frame
        this.sent.push(frame)
        if (frame.method === 'session/new') this.reply(frame, { sessionId: this.sessionId })
        else if (frame.method === 'initialize') this.reply(frame, this.initializeResult)
        else if (frame.method === 'session/close' && this.acknowledgeClose) {
          this.reply(frame, {})
        }
      },
      close: () => {
        this.closeCalls += 1
        if (this.closeCalls <= this.closeFailures) {
          throw new Error('socket close failed')
        }
      },
    }
  }

  disconnect(): void {
    this.events?.onClose(1006)
  }

  fail(): void {
    this.events?.onError(new Error('socket failed'))
  }

  private reply(frame: Frame, result: unknown): void {
    queueMicrotask(() =>
      this.events?.onMessage(
        JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }),
      ),
    )
  }
}

class LifecycleGatewayServer {
  readonly catalogFrames: Frame[] = []
  readonly childFrames: Frame[][] = []
  readonly urls: string[] = []
  readonly socketOptions: Array<AcpSocketOpts | undefined> = []
  private connections = 0
  private catalogEvents: AcpSocketEvents | undefined
  private readonly pendingChildPrompts: Array<() => void> = []

  constructor(private readonly holdChildPrompts = false) {}

  readonly factory: AcpSocketFactory = async (url, events, options) => {
    const connection = this.connections++
    this.urls.push(url)
    this.socketOptions.push(options)
    const frames = connection === 0 ? this.catalogFrames : []
    if (connection === 0) this.catalogEvents = events
    if (connection > 0) this.childFrames.push(frames)
    const sessionId = connection === 0
      ? 'catalog-session-1'
      : `child-session-${connection}`
    return {
      send: data => {
        const frame = JSON.parse(data) as Frame
        frames.push(frame)
        const reply = (result: unknown) => queueMicrotask(() =>
          events.onMessage(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result })),
        )
        if (frame.method === 'session/new') reply({ sessionId })
        else if (frame.method === 'initialize') {
          reply({
            protocolVersion: 2,
            agentCapabilities: {
              [ADE_INTEGRATION_CAPABILITIES_KEY]: [REMOTE_CAPABILITY],
            },
          })
        } else if (frame.method === 'session/prompt') {
          const finish = () => reply({ stopReason: 'end_turn' })
          if (this.holdChildPrompts && connection > 0) {
            this.pendingChildPrompts.push(finish)
          } else {
            finish()
          }
        } else if (frame.method === 'session/close' || frame.method === 'session/delete') {
          reply({})
        }
      },
      close() {},
    }
  }

  disconnectCatalog(): void {
    this.catalogEvents?.onClose(1006)
  }

  releaseNextChildPrompt(): void {
    this.pendingChildPrompts.shift()?.()
  }
}

const ENV_KEYS = [
  'LOOM_ACP_SUBSESSION_ENDPOINT',
  'LOOM_SUBSESSION_CREATE_MODE',
  'LOOM_WORKSPACE_ID',
  'ICODE_USER_ID',
  'ICODE_ADE_ID',
  'LOOM_ADE_ROLE',
  'LOOM_PROJECT_ID',
  'LOOM_API_CUSTOM_HEADERS',
] as const
const originalEnv = new Map<string, string | undefined>()

function configureRemoteEnv(): void {
  process.env.LOOM_ACP_SUBSESSION_ENDPOINT = 'wss://gateway.example/acp/connect'
  // 不显式注入模式：整组 IntegrationTool 生命周期测试同时守护 iCode 默认必须为 ACP。
  delete process.env.LOOM_SUBSESSION_CREATE_MODE
  process.env.LOOM_WORKSPACE_ID = 'workspace-1'
  process.env.ICODE_USER_ID = 'user-1'
  process.env.ICODE_ADE_ID = 'ade-1'
  process.env.LOOM_ADE_ROLE = 'Operator'
  process.env.LOOM_PROJECT_ID = 'project-1'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer test-token'
}

function disableRemoteEnv(): void {
  delete process.env.LOOM_ACP_SUBSESSION_ENDPOINT
}

function localRegistration(
  name: string,
  description = `本地 ${name} 完整说明`,
): LocalIntegrationRegistration {
  return {
    name,
    summary: `本地 ${name}`,
    description,
    async invoke() {
      return { content: `local:${name}`, truncated: false }
    },
  }
}

const schemaOptions = {
  getToolPermissionContext: async () => ({
    mode: 'default' as const,
    additionalWorkingDirectories: new Map(),
    alwaysAllowRules: {},
    alwaysDenyRules: {},
    alwaysAskRules: {},
    isBypassPermissionsModeAvailable: false,
  }),
  tools: [] as Tool[],
  agents: [],
}

async function search(query: string, tools: Tool[]): Promise<string[]> {
  const result = await ToolSearchTool.call(
    { query, max_results: 5 },
    {
      options: { tools },
      getAppState: () => ({ mcp: { clients: [] } }),
    } as unknown as ToolUseContext,
    undefined as never,
    undefined as never,
  )
  return result.data.matches
}

async function waitFor(
  predicate: () => boolean,
  maxWaitMs = 50,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error('condition not reached')
}

function retirementOwnerCounts(runtime: IntegrationGatewayRuntime): {
  invokers: number
  promises: number
} {
  const ownership = runtime as unknown as {
    retiredInvokers: Set<unknown>
    retirementPromises: Map<unknown, Promise<void>>
  }
  return {
    invokers: ownership.retiredInvokers.size,
    promises: ownership.retirementPromises.size,
  }
}

beforeEach(() => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key])
  configureRemoteEnv()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  originalEnv.clear()
})

describe('IntegrationGatewayRuntime', () => {
  it('目录连接只 bootstrap，连续调用使用两个独立 child 并逐次删除', async () => {
    const server = new LifecycleGatewayServer()
    const runtime = await IntegrationGatewayRuntime.create({
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })
    const tool = runtime.getIntegrationTools([])[0]!
    const context = { abortController: new AbortController() } as never
    process.env.LOOM_ACP_SUBSESSION_ENDPOINT = 'wss://changed.example/acp/connect'
    process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer changed-token'

    await tool.call(
      { task: '第一次调用' },
      context,
      undefined as never,
      undefined as never,
    )
    await tool.call(
      { task: '第二次调用' },
      context,
      undefined as never,
      undefined as never,
    )

    expect(
      server.catalogFrames.filter(frame => frame.method === 'session/new'),
    ).toHaveLength(1)
    expect(
      server.catalogFrames.filter(frame => frame.method === 'session/prompt'),
    ).toHaveLength(0)
    expect(
      server.childFrames.flat().filter(frame => frame.method === 'session/new'),
    ).toHaveLength(2)
    expect(
      server.childFrames.flat().filter(frame => frame.method === 'session/delete'),
    ).toHaveLength(2)
    expect(server.urls).toHaveLength(3)
    expect(server.urls.every(url => url.startsWith('wss://gateway.example/'))).toBe(true)
    expect(
      server.socketOptions.every(options =>
        options?.headers?.Authorization === 'Bearer test-token',
      ),
    ).toBe(true)

    await runtime.dispose()
  })

  it('目录断连禁用旧 tools，但不取消已经开始的独立 child', async () => {
    const server = new LifecycleGatewayServer(true)
    const runtime = await IntegrationGatewayRuntime.create({
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })
    const tool = runtime.getIntegrationTools([])[0]!
    const context = { abortController: new AbortController() } as never
    const active = tool.call(
      { task: '允许已开始的 child 完成' },
      context,
      undefined as never,
      undefined as never,
    )
    await waitFor(() =>
      server.childFrames.flat().some(frame => frame.method === 'session/prompt'),
    )

    server.disconnectCatalog()

    await expect(
      tool.call(
        { task: '断连后拒绝新调用' },
        context,
        undefined as never,
        undefined as never,
      ),
    ).rejects.toThrow('integration invoker disabled')
    expect(
      server.childFrames.flat().filter(frame => frame.method === 'session/cancel'),
    ).toHaveLength(0)
    server.releaseNextChildPrompt()
    await expect(active).resolves.toMatchObject({ data: { stopReason: 'end_turn' } })
    await waitFor(() => retirementOwnerCounts(runtime).invokers === 0)
    expect(retirementOwnerCounts(runtime)).toEqual({ invokers: 0, promises: 0 })

    await runtime.dispose()
  })

  it('runtime dispose 取消并等待 active child 的 close/delete', async () => {
    const unhandled: unknown[] = []
    const captureUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', captureUnhandled)
    const server = new LifecycleGatewayServer(true)
    try {
      const runtime = await IntegrationGatewayRuntime.create({
        socketFactory: server.factory,
        bootstrapTimeoutMs: 200,
      })
      const tool = runtime.getIntegrationTools([])[0]!
      const active = tool.call(
        { task: 'dispose 时取消' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
      )
      await waitFor(() =>
        server.childFrames.flat().some(frame => frame.method === 'session/prompt'),
      )
      server.disconnectCatalog()

      await runtime.dispose()

      await expect(active).rejects.toMatchObject({ code: 'cancelled', retryable: false })
      expect(
        server.childFrames.flat().filter(frame => frame.method === 'session/cancel'),
      ).toHaveLength(1)
      expect(
        server.childFrames.flat().filter(frame => frame.method === 'session/delete'),
      ).toHaveLength(1)
      expect(retirementOwnerCounts(runtime)).toEqual({ invokers: 0, promises: 0 })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', captureUnhandled)
    }
  })

  it('create 成功后合并本地与远端 tools，远端同名定义优先', async () => {
    const server = new FakeGatewayServer()
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [
            localRegistration('local-calendar'),
            localRegistration('gitlab-subagent', '本地同名说明'),
          ]
        },
      },
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })

    const tools = runtime.getIntegrationTools([])
    expect(tools.map(tool => tool.name)).toEqual([
      'local-calendar',
      'gitlab-subagent',
    ])
    expect(await tools[1]!.prompt(schemaOptions)).toBe('远端 GitLab 完整说明')
    expect(server.socketOptions).toEqual([
      { headers: { Authorization: 'Bearer test-token' } },
    ])

    await runtime.dispose()
  })

  it('远端 bootstrap 失败只保留本地 tools', async () => {
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('local-calendar')]
        },
      },
      socketFactory: async () => {
        throw new Error('connect failed')
      },
      bootstrapTimeoutMs: 20,
    })

    expect(runtime.getIntegrationTools([]).map(tool => tool.name)).toEqual([
      'local-calendar',
    ])
    await runtime.dispose()
  })

  it('bootstrap 断连竞态完成清理后不保留已 dispose 的 invoker 所有权', async () => {
    const runtime = await IntegrationGatewayRuntime.create({
      socketFactory: async (_url, events) => {
        const error = new Error('connect failed after callbacks installed')
        events.onError(error)
        throw error
      },
      bootstrapTimeoutMs: 20,
    })

    expect(runtime.getIntegrationTools([])).toEqual([])
    expect(retirementOwnerCounts(runtime)).toEqual({ invokers: 0, promises: 0 })

    await runtime.dispose()
  })

  it('远端名称与核心 alias 大小写冲突时关闭远端并用本地快照重算', async () => {
    const conflictingRemote = {
      ...REMOTE_CAPABILITY,
      name: 'core-alias',
    }
    const server = new FakeGatewayServer({
      protocolVersion: 2,
      agentCapabilities: {
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [conflictingRemote],
      },
    })
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('local-calendar')]
        },
      },
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })
    const beforeGeneration = runtime.generation
    const staleRemoteTool = runtime.getIntegrationTools([]).find(
      tool => tool.name === 'core-alias',
    )!
    const coreTools = [
      { name: 'CoreTool', aliases: ['CORE-ALIAS'] } as Tool,
    ]

    expect(runtime.getIntegrationTools(coreTools).map(tool => tool.name)).toEqual([
      'local-calendar',
    ])
    expect(runtime.generation).toBe(beforeGeneration + 1)
    expect(
      server.sent.filter(frame => frame.method === 'session/close'),
    ).toHaveLength(1)
    await expect(
      staleRemoteTool.call(
        { task: '冲突后旧 tool 不得创建 child' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
      ),
    ).rejects.toThrow('integration invoker disabled')
    await waitFor(() => server.closeCalls === 1)
    await waitFor(() => retirementOwnerCounts(runtime).invokers === 0)
    expect(retirementOwnerCounts(runtime)).toEqual({ invokers: 0, promises: 0 })

    await runtime.dispose()
  })

  it('远端失效后本地名称仍与核心冲突时返回空分区，不击穿主会话', async () => {
    const conflictingRemote = {
      ...REMOTE_CAPABILITY,
      name: 'core-alias',
    }
    const server = new FakeGatewayServer({
      protocolVersion: 2,
      agentCapabilities: {
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [conflictingRemote],
      },
    })
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('core-name')]
        },
      },
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })
    const coreTools = [
      { name: 'CORE-NAME', aliases: ['CORE-ALIAS'] } as Tool,
    ]

    expect(runtime.getIntegrationTools(coreTools)).toEqual([])
    expect(
      server.sent.filter(frame => frame.method === 'session/close'),
    ).toHaveLength(1)
    await waitFor(() => server.closeCalls === 1)

    await runtime.dispose()
  })

  it.each([
    [
      '空清单',
      {
        protocolVersion: 2,
        agentCapabilities: { [ADE_INTEGRATION_CAPABILITIES_KEY]: [] },
      },
    ],
    [
      '被 parser 拒绝的重复清单',
      {
        protocolVersion: 2,
        agentCapabilities: {
          [ADE_INTEGRATION_CAPABILITIES_KEY]: [
            REMOTE_CAPABILITY,
            { ...REMOTE_CAPABILITY, summary: 'duplicate' },
          ],
        },
      },
    ],
  ])('%s 时立即关闭远端 session，不维持连接', async (_name, initializeResult) => {
    const server = new FakeGatewayServer(initializeResult)
    const runtime = await IntegrationGatewayRuntime.create({
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })

    expect(runtime.getIntegrationTools([])).toEqual([])
    expect(
      server.sent.filter(frame => frame.method === 'session/close'),
    ).toHaveLength(1)
    await waitFor(() => server.closeCalls === 1)

    await runtime.dispose()
  })

  it('disconnect 原子清远端并增加 generation，已取得数组保持不变，下一轮读新快照', async () => {
    const server = new FakeGatewayServer()
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('local-calendar')]
        },
      },
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })
    const beforeGeneration = runtime.generation
    const currentTurn = runtime.getIntegrationTools([])

    server.disconnect()

    expect(runtime.generation).toBe(beforeGeneration + 1)
    expect(currentTurn.map(tool => tool.name)).toEqual([
      'local-calendar',
      'gitlab-subagent',
    ])
    const nextTurn = runtime.getIntegrationTools([])
    expect(nextTurn).not.toBe(currentTurn)
    expect(nextTurn.map(tool => tool.name)).toEqual(['local-calendar'])

    await expect(
      currentTurn[1]!.call(
        { task: '断连后不自动改走本地' },
        { abortController: new AbortController() } as never,
        undefined as never,
        undefined as never,
      ),
    ).rejects.toThrow('integration invoker disabled')
    await runtime.dispose()
  })

  it('目录 onError 首次关闭失败后由 runtime 保留 session 并重试回收', async () => {
    const server = new FakeGatewayServer(undefined, 'retry-close-session', true, 1)
    const runtime = await IntegrationGatewayRuntime.create({
      socketFactory: server.factory,
      bootstrapTimeoutMs: 200,
    })

    server.fail()
    await runtime.dispose()

    expect(server.closeCalls).toBe(2)
  })

  it('snapshot 替换精确删除旧 definition caches，不影响并存 runtime', async () => {
    const serverA = new FakeGatewayServer(
      {
        protocolVersion: 2,
        agentCapabilities: {
          [ADE_INTEGRATION_CAPABILITIES_KEY]: [
            { ...REMOTE_CAPABILITY, description: 'thread-a-keyword' },
          ],
        },
      },
      'session-a',
    )
    const serverB = new FakeGatewayServer(
      {
        protocolVersion: 2,
        agentCapabilities: {
          [ADE_INTEGRATION_CAPABILITIES_KEY]: [
            { ...REMOTE_CAPABILITY, description: 'thread-b-keyword' },
          ],
        },
      },
      'session-b',
    )
    const runtimeA = await IntegrationGatewayRuntime.create({
      socketFactory: serverA.factory,
      bootstrapTimeoutMs: 200,
    })
    const runtimeB = await IntegrationGatewayRuntime.create({
      socketFactory: serverB.factory,
      bootstrapTimeoutMs: 200,
    })
    const toolsA = runtimeA.getIntegrationTools([])
    const toolsB = runtimeB.getIntegrationTools([])
    await toolToAPISchema(toolsA[0]!, schemaOptions)
    await toolToAPISchema(toolsB[0]!, schemaOptions)
    expect(await search('thread-a-keyword', toolsA)).toEqual(['gitlab-subagent'])
    expect(await search('thread-b-keyword', toolsB)).toEqual(['gitlab-subagent'])
    const keyA = toolsA[0]!.definitionCacheKey!
    const keyB = toolsB[0]!.definitionCacheKey!

    serverA.disconnect()

    expect(
      [...getToolSchemaCache().keys()].some(key => key.startsWith(keyA)),
    ).toBe(false)
    expect(
      [...getToolSchemaCache().keys()].some(key => key.startsWith(keyB)),
    ).toBe(true)
    await runtimeA.dispose()
    expect(await search('thread-b-keyword', toolsB)).toEqual(['gitlab-subagent'])
    await runtimeB.dispose()
  })

  it('两个相同 definition 的 runtime 使用引用计数，释放 A 不删除 B 的 cache', async () => {
    disableRemoteEnv()
    const provider = {
      async listCapabilities() {
        return [localRegistration('shared-local', 'shared-definition')]
      },
    }
    const runtimeA = await IntegrationGatewayRuntime.create({ localProvider: provider })
    const runtimeB = await IntegrationGatewayRuntime.create({ localProvider: provider })
    const toolA = runtimeA.getIntegrationTools([])[0]!
    const toolB = runtimeB.getIntegrationTools([])[0]!
    expect(toolA.definitionCacheKey).toBe(toolB.definitionCacheKey)
    await toolToAPISchema(toolA, schemaOptions)
    await toolToAPISchema(toolB, schemaOptions)

    await runtimeA.dispose()

    expect(
      [...getToolSchemaCache().keys()].some(key =>
        key.startsWith(toolB.definitionCacheKey!),
      ),
    ).toBe(true)
    await runtimeB.dispose()
  })

  it('dispose 后旧 Tool 仍生成当次 Schema，但不写回无 owner cache', async () => {
    disableRemoteEnv()
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('retired-schema', 'retired-schema-description')]
        },
      },
    })
    const tool = runtime.getIntegrationTools([])[0]!
    const definitionKey = tool.definitionCacheKey!
    await runtime.dispose()
    const baseline = getToolSchemaCache().size

    const schema = await toolToAPISchema(tool, schemaOptions)

    expect(schema.description).toBe('retired-schema-description')
    expect(getToolSchemaCache().size).toBe(baseline)
    expect(
      [...getToolSchemaCache().keys()].some(key => key.startsWith(definitionKey)),
    ).toBe(false)
  })

  it('异步 Schema 生成期间释放 owner，完成后不重写 stale cache', async () => {
    disableRemoteEnv()
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('inflight-schema', 'inflight-schema-description')]
        },
      },
    })
    const tool = runtime.getIntegrationTools([])[0]!
    const definitionKey = tool.definitionCacheKey!
    const pendingSchema = toolToAPISchema(tool, schemaOptions)

    await runtime.dispose()
    const schema = await pendingSchema

    expect(schema.description).toBe('inflight-schema-description')
    expect(
      [...getToolSchemaCache().keys()].some(key => key.startsWith(definitionKey)),
    ).toBe(false)
  })

  it('dispose 后旧 ToolSearch description 不写入 memoize cache', async () => {
    disableRemoteEnv()
    const runtime = await IntegrationGatewayRuntime.create({
      localProvider: {
        async listCapabilities() {
          return [localRegistration('retired-search', 'retired-keyword')]
        },
      },
    })
    const retired = runtime.getIntegrationTools([])[0]!
    await runtime.dispose()

    expect(await search('retired-keyword', [retired])).toEqual([
      'retired-search',
    ])
    const sameKeyFreshTool = {
      ...retired,
      searchHint: undefined,
      prompt: async () => 'fresh-keyword',
    }
    expect(await search('fresh-keyword', [sameKeyFreshTool])).toEqual([
      'retired-search',
    ])
  })

  it('空 catalog 的 ready 不等待 2s close ACK，后台 close 无未处理 rejection', async () => {
    const server = new FakeGatewayServer(
      {
        protocolVersion: 2,
        agentCapabilities: { [ADE_INTEGRATION_CAPABILITIES_KEY]: [] },
      },
      'slow-close-session',
      false,
    )
    const unhandled: unknown[] = []
    const onUnhandled = (error: unknown) => unhandled.push(error)
    process.on('unhandledRejection', onUnhandled)
    const startedAt = Date.now()

    try {
      const runtime = await IntegrationGatewayRuntime.create({
        socketFactory: server.factory,
        bootstrapTimeoutMs: 5,
      })

      expect(Date.now() - startedAt).toBeLessThan(100)
      expect(
        server.sent.filter(frame => frame.method === 'session/close'),
      ).toHaveLength(1)
      await waitFor(() => server.closeCalls === 1, 2_500)
      expect(
        server.sent.filter(frame => JSON.stringify(frame) === HEARTBEAT_FRAME),
      ).toHaveLength(0)
      expect(unhandled).toEqual([])
      await runtime.dispose()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('空 catalog 的后台 close 仍由后续显式 dispose 汇合等待', async () => {
    const server = new FakeGatewayServer(
      {
        protocolVersion: 2,
        agentCapabilities: { [ADE_INTEGRATION_CAPABILITIES_KEY]: [] },
      },
      'explicit-dispose-session',
      false,
    )
    const runtime = await IntegrationGatewayRuntime.create({
      socketFactory: server.factory,
      bootstrapTimeoutMs: 5,
    })
    let disposeSettled = false

    const disposing = runtime.dispose().then(() => {
      disposeSettled = true
    })
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(disposeSettled).toBe(false)
    await disposing
    expect(server.closeCalls).toBe(1)
  })

  it('连续创建并释放 100 个 runtime 后动态 Schema cache 回到基线', async () => {
    disableRemoteEnv()
    const baseline = getToolSchemaCache().size

    for (let index = 0; index < 100; index += 1) {
      const runtime = await IntegrationGatewayRuntime.create({
        localProvider: {
          async listCapabilities() {
            return [
              localRegistration(
                `test-runtime-${index}`,
                `dynamic-definition-${index}`,
              ),
            ]
          },
        },
      })
      const tool = runtime.getIntegrationTools([])[0]!
      await toolToAPISchema(tool, schemaOptions)
      await runtime.dispose()
    }

    expect(getToolSchemaCache().size).toBe(baseline)
  })

  it('dispose 幂等且默认 local provider 为空', async () => {
    disableRemoteEnv()
    const runtime = await IntegrationGatewayRuntime.create()
    expect(runtime.getIntegrationTools([])).toEqual([])

    const first = runtime.dispose()
    const second = runtime.dispose()
    expect(second).toBe(first)
    await Promise.all([first, second])
    expect(runtime.getIntegrationTools([])).toEqual([])
  })
})
