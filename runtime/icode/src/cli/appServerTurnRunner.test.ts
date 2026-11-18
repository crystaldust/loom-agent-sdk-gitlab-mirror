import { describe, it, expect, spyOn, beforeEach, afterAll } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as queryEngineModule from '../QueryEngine.js'
import type { DaemonRuntime } from './appServerTurnRunner.js'
import * as commandsModule from '../commands.js'
import * as agentsModule from '../tools/AgentTool/loadAgentsDir.js'
import * as modelModule from '../utils/model/model.js'
import { createProductionTurnRunner, makeValidatedEmit } from './appServerTurnRunner.js'
import { loadThreadRecovery } from './threadRecovery.js'
import { randomUUID } from '../utils/crypto.js'
import { EMPTY_USAGE } from '../services/api/emptyUsage.js'
import type { Message } from '../types/message.js'
import { createAssistantMessage } from '../utils/messages.js'

/**
 * Phase 6 守护：app-server daemon turn runner 的 thread/reloadCommands 缓存语义。
 *
 * reloadCommands 是宿主显式「磁盘已变、重读」信号（对齐 legacy /reload-plugins）。它必须穿透两层缓存——
 * 内核 memoize（clearCommandsCache / clearAgentDefinitionsCache）与本 runner 的 per-cwd 缓存——否则用户
 * 增删改项目级 commands/agents/skills 后 reload 仍回旧数据（Codex !303 [high]）。
 *
 * 用 spyOn + afterAll mockRestore 把相关函数换成可控桩（2026-07-10 从 mock.module 迁移：mock.module
 * 进程级生效且行为覆盖永不还原，同进程后续测试文件若触到 getCommands 会拿到本文件的假数据；spyOn 走
 * ESM live binding 拦具名调用，还原干净——先例见 appServerNormalizer.subactivity-failclosed.test.ts）。
 */

let clearCommandsCacheCalls = 0
let clearAgentCacheCalls = 0
let commandsVersion = 'v1'
let agentsVersion = 'v1'
let makeCommands = () => [
  { name: commandsVersion, description: 'd', source: 'builtin', userInvocable: true },
]

const spies = [
  spyOn(commandsModule, 'getCommands').mockImplementation((async (_cwd: string) => makeCommands()) as never),
  spyOn(commandsModule, 'getCommandName').mockImplementation(((c: { name: string }) => c.name) as never),
  spyOn(commandsModule, 'clearCommandsCache').mockImplementation((() => {
    clearCommandsCacheCalls++
  }) as never),
  spyOn(agentsModule, 'getAgentDefinitionsWithOverrides').mockImplementation((async (_cwd: string) => ({
    activeAgents: [{ agentType: agentsVersion }],
  })) as never),
  spyOn(agentsModule, 'clearAgentDefinitionsCache').mockImplementation((() => {
    clearAgentCacheCalls++
  }) as never),
]

afterAll(() => {
  for (const s of spies) s.mockRestore()
})

function makeRuntime(): DaemonRuntime {
  return {
    // 用与 getCwdState() 默认 cwd 不同的 bootstrapCwd seed，确保首个 reload 走 getCommands 桩（而非 seed），
    // 让「改版本号后第二次 reload 是否拿到新值」成为 per-cwd 缓存是否被清的判别点。
    commands: [{ name: 'seed', description: 's', source: 'builtin', userInvocable: true }] as never,
    baseTools: [],
    agents: [{ agentType: 'seed-agent' }] as never,
    toolPermissionContext: { mode: 'default' } as never,
    mcp: { clients: [], tools: [], commands: [] } as never,
    bootstrapCwd: '/seed-cwd-not-current',
  }
}

describe('appServerTurnRunner reloadCommands 缓存穿透 (Phase 6, Codex !303)', () => {
  beforeEach(() => {
    clearCommandsCacheCalls = 0
    clearAgentCacheCalls = 0
    commandsVersion = 'v1'
    agentsVersion = 'v1'
    makeCommands = () => [
      { name: commandsVersion, description: 'd', source: 'builtin', userInvocable: true },
    ]
  })

  it('reloadCommands 清内核 + per-cwd 缓存 → 磁盘改动（增删改 commands/agents）即时生效', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {})

    const first = await runner.reloadCommands()
    expect(first.commands.map((c) => c.name)).toEqual(['v1'])
    expect(first.agents.map((a) => a.name)).toEqual(['v1'])
    expect(clearCommandsCacheCalls).toBe(1)
    expect(clearAgentCacheCalls).toBe(1)

    // 模拟用户改了项目级 commands/agents（磁盘已变）。
    commandsVersion = 'v2'
    agentsVersion = 'v2'

    const second = await runner.reloadCommands()
    // 修复前：per-cwd 缓存仍命中 → 仍回 v1（stale）。修复后：两层缓存都清 → 重读拿到 v2。
    expect(second.commands.map((c) => c.name)).toEqual(['v2'])
    expect(second.agents.map((a) => a.name)).toEqual(['v2'])
    // 每次 reload 都显式清内核 memoize（clearCommandsCache / clearAgentDefinitionsCache）。
    expect(clearCommandsCacheCalls).toBe(2)
    expect(clearAgentCacheCalls).toBe(2)
  })

  it('reloadCommands 对齐 system_init：市场 skill source 映射为 loom-skill', async () => {
    makeCommands = () => [
      {
        name: 'windows-ui-test-automation',
        description: 'Windows UI test automation',
        source: 'projectSettings',
        loadedFrom: 'loom',
        userInvocable: true,
      },
    ]
    const runner = createProductionTurnRunner(makeRuntime(), () => {})

    const result = await runner.reloadCommands()

    expect(result.commands).toEqual([
      {
        name: 'windows-ui-test-automation',
        description: 'Windows UI test automation',
        source: 'loom-skill',
      },
    ])
  })

  it('reloadCommands 保留 MCP prompt source，避免重映射成 builtin', async () => {
    makeCommands = () => []
    const runtime = makeRuntime()
    runtime.mcp.commands = [
      {
        name: 'mcp__demo__prompt',
        description: 'MCP prompt',
        source: 'mcp',
      },
    ] as never
    const runner = createProductionTurnRunner(runtime, () => {})

    const result = await runner.reloadCommands()

    expect(result.commands).toEqual([
      {
        name: 'mcp__demo__prompt',
        description: 'MCP prompt',
        source: 'mcp',
      },
    ])
  })
})

describe('appServerTurnRunner sessions Map 生命周期 (E2 — sanity & 释放)', () => {
  it('thread 启动后 sessionCount 增加；disposeThread 后该 thread session 被释放（sessionCount 归零）', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {})

    // 初始：无活跃 thread
    expect(runner.sessionCount).toBe(0)

    // 启动 thread：getSession 内部懒建 session（通过 setThreadPermissionMode 触发）
    const threadId1 = 'tid-1'
    const threadId2 = 'tid-2'
    runner.setThreadPermissionMode(threadId1, 'bypassPermissions') // 触发 getSession(threadId1)
    expect(runner.sessionCount).toBe(1)

    runner.setThreadPermissionMode(threadId2, 'bypassPermissions') // 触发 getSession(threadId2)
    expect(runner.sessionCount).toBe(2)

    // thread/stop：disposeThread 释放对应 session
    await runner.disposeThread(threadId1)
    expect(runner.sessionCount).toBe(1)

    await runner.disposeThread(threadId2)
    expect(runner.sessionCount).toBe(0)
  })

  it('disposeThread 对未知 threadId 不抛；sessionCount 不变', async () => {
    const runner = createProductionTurnRunner(makeRuntime(), () => {})
    runner.setThreadPermissionMode('tid-x', 'default')
    expect(runner.sessionCount).toBe(1)
    // 释放不存在的 thread 不应抛
    await expect(runner.disposeThread('nope')).resolves.toBeUndefined()
    expect(runner.sessionCount).toBe(1)
    // 再释放合法 thread
    await runner.disposeThread('tid-x')
    expect(runner.sessionCount).toBe(0)
  })
})

describe('makeValidatedEmit 直发 fail-closed 校验 (review !328 P2)', () => {
  // permission_request 经 can_use_tool 回调直发（不经 normalizer.process()）；REQUIRED_FIELDS 要求 requestId/toolName/toolUseId/input。
  const validPR = { type: 'permission_request', requestId: 'r1', toolName: 'Bash', toolUseId: 't1', input: {} }
  const malformedPR = { type: 'permission_request', toolName: 'Bash', toolUseId: 't1', input: {} } // 缺 requestId

  it('off：直通 rawEmit，不校验、不 throw（含不合约事件）', () => {
    const calls: unknown[] = []
    const emit = makeValidatedEmit((_tid, ev) => calls.push(ev), 'off')
    emit('tid', malformedPR as never)
    expect(calls).toHaveLength(1) // 直通，prod 零开销不拦
  })

  it('throw：合约事件正常 emit；不合约（缺 requestId）即 throw', () => {
    const calls: unknown[] = []
    const emit = makeValidatedEmit((_tid, ev) => calls.push(ev), 'throw')
    expect(() => emit('tid', validPR as never)).not.toThrow()
    expect(calls).toHaveLength(1)
    expect(() => emit('tid', malformedPR as never)).toThrow(/requestId/)
  })

  it('warn：不合约仍 emit（写 stderr 诊断，不打断会话）', () => {
    const calls: unknown[] = []
    const emit = makeValidatedEmit((_tid, ev) => calls.push(ev), 'warn')
    expect(() => emit('tid', malformedPR as never)).not.toThrow()
    expect(calls).toHaveLength(1) // 仍 emit
  })
})

describe('runTurn 逐 token 流式（stream_event 源头开关）', () => {
  it('runTurn 注入 includePartialMessages: true —— daemon 出口产 stream_event，webview 打字效果的唯一源头', async () => {
    let captured: Record<string, unknown> | null = null
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* (
      opts: Record<string, unknown>,
    ) {
      captured = opts
    }) as never)
    // 桩住 turn 收尾的有效模型解析：ask() 被桩成立刻完成后，runTurn 会走到收尾的
    // buildDaemonTokenUsageFrame → getMainLoopModel()，而它经 isMaxSubscriber → 鉴权链，
    // 在干净环境（无 LOOM_API_API_KEY / LOOM_OAUTH_TOKEN）直接抛，令 test:icode 必红。
    // 本用例只断言 ask() 入参，模型解析与它无关（codex R4 P1）。
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockImplementation((() => 'claude-sonnet-5') as never)
    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      const events: unknown[] = []
      for await (const ev of runner.runTurn({
        threadId: 'tp-partial',
        text: 'hi',
        abortController: new AbortController(),
      } as never)) {
        events.push(ev)
      }
      expect(captured).not.toBeNull()
      expect((captured as Record<string, unknown>).includePartialMessages).toBe(true)
    } finally {
      askSpy.mockRestore()
      modelSpy.mockRestore()
    }
  })

  it('普通 append 与身份 prompt 独立注入，身份文件失败会抛错', async () => {
    let captured: Record<string, unknown> | null = null
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation((async function* (
      opts: Record<string, unknown>,
    ) {
      captured = opts
    }) as never)
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockImplementation((() => 'claude-sonnet-5') as never)
    const dir = mkdtempSync(join(tmpdir(), 'loom-app-server-identity-'))
    const appendFile = join(dir, 'append.md')
    const identityFile = join(dir, 'identity.md')
    writeFileSync(appendFile, 'MEMORY', 'utf8')
    writeFileSync(identityFile, 'LOOM_ID', 'utf8')
    try {
      const runner = createProductionTurnRunner(makeRuntime(), () => {})
      runner.setAppendSystemPromptFile('tp-identity', appendFile)
      runner.setIdentitySystemPromptFile('tp-identity', identityFile)

      for await (const _event of runner.runTurn({
        threadId: 'tp-identity',
        text: 'hi',
        abortController: new AbortController(),
      } as never)) {
        // drain
      }

      expect(captured).toMatchObject({
        appendSystemPrompt: 'MEMORY',
        identitySystemPrompt: 'LOOM_ID',
      })
      expect(() => runner.setIdentitySystemPromptFile('tp-missing', join(dir, 'missing.md'))).toThrow(
        'identity system prompt file invalid',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
      askSpy.mockRestore()
      modelSpy.mockRestore()
    }
  })
})

describe('native recovery commit boundary', () => {
  it('publishes each turn current usage before result so hosts persist the matching checkpoint waterline', async () => {
    let turn = 0
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation(async function* (opts) {
      turn++
      const assistant = createAssistantMessage({
        content: `answer ${turn}`,
        usage: { ...EMPTY_USAGE, input_tokens: turn * 1000, output_tokens: 100 },
      })
      assistant.message.model = 'claude-sonnet-4-6'
      opts.mutableMessages!.push(assistant)
      yield {
        type: 'result', subtype: 'success', duration_ms: 1, duration_api_ms: 1, is_error: false,
        num_turns: 1, result: 'complete', stop_reason: 'end_turn', total_cost_usd: 0,
        usage: EMPTY_USAGE, modelUsage: {}, permission_denials: [], session_id: 'usage-order', uuid: randomUUID(),
      }
    })
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockReturnValue('claude-sonnet-4-6')
    const runner = createProductionTurnRunner(makeRuntime(), () => {})
    try {
      for (const expectedCurrent of [1100, 2100]) {
        const events: Record<string, unknown>[] = []
        for await (const event of runner.runTurn({ threadId: 'usage-order', text: 'hi', abortController: new AbortController() })) {
          events.push(event)
        }
        const usage = events.filter(event => event.type === 'token_usage')
        expect(usage).toHaveLength(1)
        expect(usage[0]!.current).toBe(expectedCurrent)
        expect(events.indexOf(usage[0]!)).toBeLessThan(events.findIndex(event => event.type === 'result'))
      }
    } finally {
      await runner.disposeThread('usage-order')
      askSpy.mockRestore()
      modelSpy.mockRestore()
    }
  })

  it('keeps the previous checkpoint until the complete compacted context reaches the root result', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-compact-recovery-'))
    const file = join(dir, 'context.json')
    const threadId = 'compact-checkpoint'
    const boundary: Message = { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 1000 } }
    const summary: Message = { type: 'user', isCompactSummary: true, message: { content: 'summary' } }
    const retained: Message = { type: 'user', message: { content: 'retained tail' } }
    const askSpy = spyOn(queryEngineModule, 'ask').mockImplementation(async function* (opts) {
      const messages = opts.mutableMessages
      if (!messages) throw new Error('Expected shared native messages')
      messages.splice(0, messages.length, boundary)
      yield { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 1000 }, session_id: threadId, uuid: randomUUID() }
      messages.push(summary)
      yield { type: 'user', message: { role: 'user', content: 'summary' }, parent_tool_use_id: null, session_id: threadId, uuid: randomUUID() }
      messages.push(retained)
      yield { type: 'user', message: { role: 'user', content: 'retained tail' }, parent_tool_use_id: null, session_id: threadId, uuid: randomUUID() }
      yield {
        type: 'result', subtype: 'success', duration_ms: 1, duration_api_ms: 1, is_error: false,
        num_turns: 1, result: 'complete', stop_reason: 'end_turn', total_cost_usd: 0,
        usage: EMPTY_USAGE, modelUsage: {}, permission_denials: [], session_id: threadId, uuid: randomUUID(),
      }
    })
    const modelSpy = spyOn(modelModule, 'getMainLoopModel').mockReturnValue('claude-sonnet-4-6')
    const runner = createProductionTurnRunner(makeRuntime(), () => {})
    try {
      runner.setRecoveryFile(threadId, file)
      await runner.seedInitialMessages(threadId, [{ role: 'user', text: 'previous complete context' }])
      const original = loadThreadRecovery(file, threadId)?.messages
      let intermediateFrames = 0
      for await (const event of runner.runTurn({ threadId, text: 'compact', abortController: new AbortController() })) {
        if (event.type === 'system' || event.type === 'user') {
          expect(loadThreadRecovery(file, threadId)?.messages).toEqual(original)
          intermediateFrames++
        } else if (event.type === 'result') {
          expect(loadThreadRecovery(file, threadId)?.messages).toEqual([boundary, summary, retained])
        }
      }
      expect(intermediateFrames).toBe(3)
    } finally {
      await runner.disposeThread(threadId)
      askSpy.mockRestore()
      modelSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
