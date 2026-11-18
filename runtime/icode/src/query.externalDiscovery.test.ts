import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import { query } from './query.js'
import * as queryConfig from './query/config.js'
import type { QueryDeps } from './query/deps.js'
import * as stopHooks from './query/stopHooks.js'
import { getDefaultAppState } from './state/AppStateStore.js'
import type { ToolUseContext, Tools } from './Tool.js'
import { ExternalCapabilitySearchTool } from './tools/ExternalCapabilitySearchTool/ExternalCapabilitySearchTool.js'
import { fakeExternalTool } from './tools/ExternalCapabilitySearchTool/testHelpers.js'
import type { Message } from './types/message.js'
import { FileStateCache } from './utils/fileStateCache.js'
import { enqueue, resetCommandQueue } from './utils/messageQueueManager.js'
import { createAssistantMessage, createUserMessage } from './utils/messages.js'
import { asSystemPrompt } from './utils/systemPromptType.js'

const restores: Array<() => void> = []
beforeEach(() => {
  const simple = process.env.LOOM_SIMPLE
  process.env.LOOM_SIMPLE = '1'
  restores.push(() => {
    if (simple === undefined) delete process.env.LOOM_SIMPLE
    else process.env.LOOM_SIMPLE = simple
  })
})
afterEach(() => {
  restores.splice(0).reverse().forEach(restore => restore())
  resetCommandQueue()
})

function context(tools: Tools = [ExternalCapabilitySearchTool]): ToolUseContext {
  let appState = getDefaultAppState()
  return {
    options: {
      commands: [], tools, debug: false, mainLoopModel: 'claude-sonnet-4-6',
      verbose: false, thinkingConfig: { type: 'disabled' }, mcpClients: [],
      mcpResources: {}, isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(), readFileState: new FileStateCache(10, 1024),
    getAppState: () => appState, setAppState: update => { appState = update(appState) },
    setInProgressToolUseIDs: () => {}, setResponseLength: () => {},
    updateFileHistoryState: () => {}, updateAttributionState: () => {}, messages: [],
  }
}

function search(round: number, suffix = '服务'): ToolUseBlock {
  return {
    type: 'tool_use', id: `search-${round}-${suffix}`, name: 'external_capability_search',
    input: { provider: `携程商旅企业版系统管理流程审批审批审批${suffix}`,
      capability: '差旅制度配置', access: 'unknown', authorization: 'unknown' },
  }
}

function gates(streaming: boolean) {
  const original = queryConfig.buildQueryConfig()
  const mock = spyOn(queryConfig, 'buildQueryConfig').mockReturnValue({
    ...original, gates: { ...original.gates, streamingToolExecution: streaming, emitToolUseSummaries: false },
  })
  restores.push(() => mock.mockRestore())
}

async function run(options: {
  context?: ToolUseContext
  blocks?: (round: number) => ToolUseBlock[]
  onFrame?: (frame: any, round: number) => void
  onCall?: (round: number) => void
  deps?: Partial<QueryDeps>
} = {}) {
  let calls = 0
  const frames: any[] = []
  const deps: QueryDeps = {
    callModel: (async function* () {
      calls++
      options.onCall?.(calls)
      yield createAssistantMessage({ content: options.blocks?.(calls) ?? [search(calls, ['服务', '工具', '功能'][calls % 3]!)] })
    }) as QueryDeps['callModel'],
    microcompact: (async messages => ({ messages })) as QueryDeps['microcompact'],
    autocompact: (async () => ({})) as QueryDeps['autocompact'],
    uuid: () => '00000000-0000-4000-8000-000000000001',
    ...options.deps,
  }
  for await (const frame of query({
    messages: [createUserMessage({ content: '连接外部系统并配置差旅流程' })],
    systemPrompt: asSystemPrompt(['test']), userContext: {}, systemContext: {},
    canUseTool: (async (_tool, input) => ({ behavior: 'allow', updatedInput: input })) as never,
    toolUseContext: options.context ?? context(), querySource: 'sdk', maxTurns: 6, deps,
  })) {
    frames.push(frame)
    options.onFrame?.(frame, calls)
  }
  return { calls, frames }
}

function results(frames: any[]) {
  return frames.filter(frame => frame.type === 'user').flatMap(frame =>
    Array.isArray(frame.message.content) ? frame.message.content.filter((block: any) => block.type === 'tool_result') : [])
}

describe('external capability search loop protection', () => {
  it.each([false, true])('stops repeated suffix searches after three completed rounds (streaming=%s)', async streaming => {
    gates(streaming)
    const { calls, frames } = await run()
    expect(calls).toBe(3)
    expect(results(frames)).toHaveLength(3)
    expect(results(frames).map(block => JSON.parse(block.content).reason)).toEqual(Array(3).fill('unsupported_write'))
    const final = frames.at(-1)
    expect(final.type).toBe('assistant')
    expect(final.message.content[0].text).toContain('尚未完成')
    expect(final.message.content[0].text).toContain('停止重复搜索')
    expect(final.isVirtual).not.toBe(true)
    expect(final.isApiErrorMessage).not.toBe(true)
    expect(final.message.stop_reason).not.toBe('tool_use')
  })

  it('counts parallel searches as one round and preserves every tool result', async () => {
    const { calls, frames } = await run({ blocks: round => ['服务', '工具', '功能'].map(suffix => search(round, suffix)) })
    expect(calls).toBe(3)
    expect(results(frames)).toHaveLength(9)
    expect(new Set(results(frames).map(block => block.tool_use_id)).size).toBe(9)
  })

  it('starts a new request with a fresh budget', async () => {
    const sharedContext = context()
    expect((await run({ context: sharedContext })).calls).toBe(3)
    expect((await run({ context: sharedContext })).calls).toBe(3)
  })

  it('does not stop a corrected query that discovers a dedicated capability', async () => {
    const dedicated = fakeExternalTool({ name: 'ctrip', summary: '携程 差旅制度配置', source: 'integration' })
    const { calls } = await run({ context: context([ExternalCapabilitySearchTool, dedicated]), blocks: round => {
      const block = search(round)
      if (round === 3) block.input = { provider: '携程', capability: '差旅制度配置', access: 'write', authorization: 'required' }
      return [block]
    } })
    expect(calls).toBe(6)
  })

  it('allows real work between searches instead of limiting the entire task', async () => {
    const work = fakeExternalTool({ name: 'read-policy', source: 'integration' })
    const { calls, frames } = await run({ context: context([ExternalCapabilitySearchTool, work]), blocks: round =>
      round === 3 ? [{ type: 'tool_use', id: 'policy', name: work.name, input: {} }] : [search(round)] })
    expect(calls).toBe(6)
    expect(results(frames).some(block => block.tool_use_id === 'policy')).toBe(true)
  })

  it('keeps the budget when compaction replaces the visible history', async () => {
    const { calls } = await run({ deps: {
      microcompact: (async () => ({ messages: [createUserMessage({ content: '压缩后的摘要', isMeta: true })] })) as QueryDeps['microcompact'],
    } })
    expect(calls).toBe(3)
  })

  it('does not reset on refreshed array identities but allows a changed tool catalog', async () => {
    const unchanged = context()
    unchanged.options.refreshTools = async () => [...unchanged.options.tools]
    expect((await run({ context: unchanged })).calls).toBe(3)
    let refreshes = 0
    const changed = context()
    const dedicated = fakeExternalTool({ name: 'new-service', source: 'integration' })
    changed.options.refreshTools = async () => ++refreshes >= 3
      ? [ExternalCapabilitySearchTool, dedicated] : [ExternalCapabilitySearchTool]
    expect((await run({ context: changed })).calls).toBe(6)
  })

  it.each(['prompt', 'task-notification'] as const)('only real queued user input resets the counter (%s)', async mode => {
    const { calls } = await run({ onCall: round => {
      if (round === 3) enqueue({ mode, value: '补充信息', priority: 'next' })
    } })
    expect(calls).toBe(mode === 'prompt' ? 6 : 3)
  })

  it('honors interruption before the protection message', async () => {
    const ctx = context()
    const { calls, frames } = await run({ context: ctx, onFrame: (frame, round) => {
      if (round === 3 && results([frame]).length > 0) ctx.abortController.abort()
    } })
    expect(calls).toBe(3)
    expect(JSON.stringify(frames)).toContain('Request interrupted by user')
    expect(JSON.stringify(frames)).not.toContain('停止重复搜索')
  })

  it('honors interruption during catalog refresh before starting stop hooks', async () => {
    const ctx = context()
    let refreshes = 0
    ctx.options.refreshTools = async () => {
      if (++refreshes === 3) ctx.abortController.abort()
      return ctx.options.tools
    }
    const hook = spyOn(stopHooks, 'handleStopHooks')
    restores.push(() => hook.mockRestore())
    const { calls, frames } = await run({ context: ctx })
    expect(calls).toBe(3)
    expect(hook).not.toHaveBeenCalled()
    expect(JSON.stringify(frames)).toContain('Request interrupted by user')
    expect(JSON.stringify(frames)).not.toContain('停止重复搜索')
  })

  it('runs stop hooks with paired history once without following their continuation request', async () => {
    const histories: Message[][] = []
    const mock = spyOn(stopHooks, 'handleStopHooks').mockImplementation(async function* (...args) {
      histories.push([...args[0], ...args[1], ...(args[8] ?? [])])
      yield createUserMessage({ content: 'hook asks to continue', isMeta: true })
      return { blockingErrors: [createUserMessage({ content: 'continue', isMeta: true })], preventContinuation: false }
    })
    restores.push(() => mock.mockRestore())
    const { calls, frames } = await run()
    expect(calls).toBe(3)
    expect(histories).toHaveLength(1)
    expect(results(histories[0]!)).toHaveLength(3)
    expect(frames.at(-1).message.content[0].text).toContain('尚未完成')
  })
})
