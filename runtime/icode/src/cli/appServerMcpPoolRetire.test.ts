import { afterAll, describe, expect, it, spyOn } from 'bun:test'
import * as queryEngineModule from '../QueryEngine.js'
import * as mcpClientModule from '../services/mcp/client.js'
import * as mcpConfigModule from '../services/mcp/config.js'
import * as commandsModule from '../commands.js'
import * as modelModule from '../utils/model/model.js'
import * as agentsModule from '../tools/AgentTool/loadAgentsDir.js'
import { createProductionTurnRunner, type DaemonRuntime } from './appServerTurnRunner.js'

/**
 * bugs#1330 codex R1 P2：mcp/reconnect 整体替换 runtime.mcp 时，旧池的 connected client
 * 各自持有 stdio 子进程 / SSE 连接，只有 cleanup() 能收——直接丢引用就泄漏到 daemon 退出。
 * 而配置写盘 / 显式刷新现在每次都触发重载，泄漏从边缘变常态。
 *
 * 同时不能就地 cleanup：turn 在启动时捕获 runtime.mcp.clients 透传给 ask，就地收会打断在途
 * 工具调用——所以是「退休 + 空闲后回收」。
 */

let cleanupCalls: string[] = []
let poolSeq = 0
/** 模拟 connectToServer 的 memoize：同名 + 同配置 → 同一个连接对象（新旧池共享）。 */
let sharedConnection: Record<string, unknown> | null = null

function makeConnection(label: string): Record<string, unknown> {
  return {
    name: `srv-${label}`,
    type: 'connected',
    client: {} as never,
    capabilities: {},
    config: { type: 'stdio', command: 'x', scope: 'user' },
    cleanup: async () => {
      cleanupCalls.push(label)
    },
  }
}

function makePool(label: string): DaemonRuntime['mcp'] {
  return {
    clients: [
      makeConnection(label),
      // failed / needs-auth 分支没有 cleanup，回收时不许当成有
      { name: `broken-${label}`, type: 'failed', config: { type: 'stdio', command: 'x', scope: 'user' } },
      // 配置没变的 server：memoized connectToServer 把同一个对象交给新旧两个池
      ...(sharedConnection ? [sharedConnection] : []),
    ],
    tools: [],
    commands: [],
  } as unknown as DaemonRuntime['mcp']
}

const spies = [
  spyOn(mcpConfigModule, 'getAllMcpConfigs').mockImplementation((async () => ({ servers: {}, errors: [] })) as never),
  spyOn(mcpClientModule, 'prefetchAllMcpResources').mockImplementation((async () => {
    poolSeq++
    return makePool(`reloaded-${poolSeq}`)
  }) as never),
  spyOn(commandsModule, 'getCommands').mockImplementation((async () => []) as never),
  spyOn(commandsModule, 'getCommandName').mockImplementation(((c: { name: string }) => c.name) as never),
  spyOn(agentsModule, 'getAgentDefinitionsWithOverrides').mockImplementation((async () => ({
    activeAgents: [],
  })) as never),
  // turn 末尾的 token_usage 帧要解析模型；不桩会走 getDefaultMainLoopModel → 要求 API key。
  spyOn(modelModule, 'getMainLoopModel').mockImplementation((() => 'glm5_1_int4_awq') as never),
]

afterAll(() => {
  for (const s of spies) s.mockRestore()
})

function makeRuntime(): DaemonRuntime {
  return {
    commands: [] as never,
    baseTools: [],
    agents: [] as never,
    toolPermissionContext: { mode: 'default' } as never,
    mcp: makePool('bootstrap'),
    bootstrapCwd: process.cwd(),
  }
}

describe('daemon MCP 池重载后的资源回收（bugs#1330 codex R1 P2）', () => {
  it('无在途 turn 时，被替换的旧池立刻 cleanup（否则子进程泄漏到 daemon 退出）', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = null
    const runner = createProductionTurnRunner(makeRuntime(), () => {})

    await runner.reconnectMcp()
    expect(cleanupCalls).toEqual(['bootstrap'])

    await runner.reconnectMcp()
    expect(cleanupCalls).toEqual(['bootstrap', 'reloaded-1'])
  })

  it('有在途 turn 时推迟回收：turn 收口后才 cleanup（就地收会打断在途 MCP 工具调用）', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = null

    let releaseTurn: () => void = () => {}
    const turnGate = new Promise<void>(resolve => {
      releaseTurn = resolve
    })
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* () {
      await turnGate
    }) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      const iterator = runner.runTurn({
        threadId: 't1',
        text: 'hi',
        images: [],
        abortController: new AbortController(),
      })

      // 起跑 turn（进入 ask 后挂住）
      const firstFrame = iterator.next()
      await new Promise(r => setTimeout(r, 0))

      await runner.reconnectMcp()
      expect(cleanupCalls).toEqual([])

      releaseTurn()
      await firstFrame
      // 走完剩余帧 → generator 收口 → finally 减计数 → 排队的旧池回收
      for await (const _ of { [Symbol.asyncIterator]: () => iterator }) {
        void _
      }
      expect(cleanupCalls).toEqual(['bootstrap'])
    } finally {
      askSpy.mockRestore()
    }
  })

  it('turn 抛错也会释放在途计数（否则旧池永不回收，退化成改前的泄漏）', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = null
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* () {
      throw new Error('turn boom')
      // eslint-disable-next-line no-unreachable
      yield undefined as never
    }) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      const iterator = runner.runTurn({
        threadId: 't2',
        text: 'hi',
        images: [],
        abortController: new AbortController(),
      })
      await expect(iterator.next()).rejects.toThrow('turn boom')

      await runner.reconnectMcp()
      expect(cleanupCalls).toEqual(['bootstrap'])
    } finally {
      askSpy.mockRestore()
    }
  })

  // codex R2 P1：connectToServer 是 memoize 的（key = name + 配置 JSON），配置没变的 server
  // 由新旧两个池共享**同一个连接对象** —— 整池 cleanup 等于一次刷新断掉所有未变的 MCP server。
  it('新池仍在复用的连接不许回收（memoize 共享），只收孤儿并清它的缓存条目', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = {
      name: 'unchanged',
      type: 'connected',
      client: {} as never,
      capabilities: {},
      config: { type: 'stdio', command: 'same', scope: 'user' },
      cleanup: async () => {
        cleanupCalls.push('unchanged')
      },
    }
    const dropSpy = spyOn(mcpClientModule, 'dropServerConnectionCache').mockImplementation((() => {}) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      await runner.reconnectMcp()

      // 孤儿（bootstrap 那条）被收；共享的 unchanged 一次都不能收
      expect(cleanupCalls).toEqual(['bootstrap'])
      const droppedNames = dropSpy.mock.calls.map(c => c[0])
      expect(droppedNames).toContain('srv-bootstrap')
      expect(droppedNames).not.toContain('unchanged')
    } finally {
      dropSpy.mockRestore()
    }
  })

  // bugs#1330 同族散点：connectToServer memoize 会把上次那条 failed 结果原样交回，
  // 于是「重新连接」（只在 failed / needs-auth 行出现）在 daemon 路径永远不动。
  it('重载前清掉未连上 server 的 memoize 条目，connected 的不动（否则重连是空操作 / 健康连接被推倒）', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = null
    const dropSpy = spyOn(mcpClientModule, 'dropServerConnectionCache').mockImplementation((() => {}) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      await runner.reconnectMcp()

      // 重载**前**就要清 failed 那条（bootstrap 池里的 broken-bootstrap）
      const droppedNames = dropSpy.mock.calls.map(c => c[0])
      expect(droppedNames).toContain('broken-bootstrap')
      // connected 的 srv-bootstrap 只因为「退休后成了孤儿」被清，不是因为重载前的预清
      const preReloadDrops = dropSpy.mock.calls.filter(c => c[0] === 'srv-bootstrap')
      expect(preReloadDrops.length).toBe(1)
    } finally {
      dropSpy.mockRestore()
    }
  })

  // codex R6 P2：在途 turn 期间连着重载多次，同一个未变连接会被好几份旧池同时持有（memoize 共享）。
  // 逐池回收若不去重，会对同一 PID 反复发信号 / 反复关 client。
  it('同一连接被多份旧池持有时只回收一次', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = {
      name: 'unchanged',
      type: 'connected',
      client: {} as never,
      capabilities: {},
      config: { type: 'stdio', command: 'same', scope: 'user' },
      cleanup: async () => {
        cleanupCalls.push('unchanged')
      },
    }

    let releaseTurn: () => void = () => {}
    const turnGate = new Promise<void>(resolve => {
      releaseTurn = resolve
    })
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* () {
      await turnGate
    }) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      const iterator = runner.runTurn({
        threadId: 't3',
        text: 'hi',
        images: [],
        abortController: new AbortController(),
      })
      const firstFrame = iterator.next()
      await new Promise(r => setTimeout(r, 0))

      // 第一次重载：新池仍复用 unchanged（配置没变）→ 退休池 bootstrap 里有它
      await runner.reconnectMcp()
      // 第二次重载前把它从新池里拿掉（等价于用户删了这个 server / 改了它的配置）
      sharedConnection = null
      await runner.reconnectMcp()

      releaseTurn()
      await firstFrame
      for await (const _ of { [Symbol.asyncIterator]: () => iterator }) {
        void _
      }

      // 两份旧池（bootstrap / reloaded-1）都持有它，但只能收一次
      expect(cleanupCalls.filter(c => c === 'unchanged')).toHaveLength(1)
    } finally {
      askSpy.mockRestore()
    }
  })

  // codex R4 P1：needs-auth 节流（mcp-needs-auth-cache.json，15min TTL）在
  // getMcpToolsCommandsAndResources 里先于 connectToServer 短路——不清它，用户在别处完成 OAuth
  // 后点「重新连接」还要干等 15 分钟。
  it('重载时清 needs-auth 节流缓存（否则 OAuth 完成后重连仍被短路 15 分钟）', async () => {
    cleanupCalls = []
    poolSeq = 0
    sharedConnection = null
    const authClearSpy = spyOn(mcpClientModule, 'clearMcpAuthCache').mockImplementation((() => {}) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      await runner.reconnectMcp()
      expect(authClearSpy).toHaveBeenCalled()
    } finally {
      authClearSpy.mockRestore()
    }
  })

  // codex R3 P1：tools/resources/commands 三个缓存只按 name 键控。改同名 server 的 command / url /
  // headers 后，新连接的 prefetch 会命中旧条目 → 新运行态拿到绑在旧 client 上的工具（面板显旧工具、
  // 调用又按旧配置去连），而旧连接随后就被回收关掉。
  it('重载前清掉已连上 server 的 tools/commands 缓存（否则改同名配置后仍是旧 client 的工具）', async () => {
    cleanupCalls = []
    poolSeq = 0
    // 用「新旧池共享的连接」做断言目标：它不是孤儿，不会走回收路径的缓存清理，
    // 所以 dropServerFetchCaches('unchanged') 只可能来自重载前的预清。
    sharedConnection = {
      name: 'unchanged',
      type: 'connected',
      client: {} as never,
      capabilities: {},
      config: { type: 'stdio', command: 'same', scope: 'user' },
      cleanup: async () => {
        cleanupCalls.push('unchanged')
      },
    }
    const fetchDropSpy = spyOn(mcpClientModule, 'dropServerFetchCaches').mockImplementation((() => {}) as never)

    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      await runner.reconnectMcp()

      expect(fetchDropSpy.mock.calls.map(c => c[0])).toContain('unchanged')
      expect(cleanupCalls).not.toContain('unchanged')
    } finally {
      fetchDropSpy.mockRestore()
    }
  })
})
