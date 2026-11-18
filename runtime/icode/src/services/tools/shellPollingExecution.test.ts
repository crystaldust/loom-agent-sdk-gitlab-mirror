import { afterEach, beforeEach, describe, expect, test, spyOn } from 'bun:test'
import { z } from 'zod/v4'
import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import { buildTool, type ToolUseContext } from '../../Tool.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { FileStateCache } from '../../utils/fileStateCache.js'
import { createAssistantMessage, createUserMessage } from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { query } from '../../query.js'
import * as queryConfig from '../../query/config.js'
import type { QueryDeps } from '../../query/deps.js'
import type { Message } from '../../types/message.js'
import { runTools } from './toolOrchestration.js'
import { StreamingToolExecutor } from './StreamingToolExecutor.js'
import { SHELL_POLLING_BLOCK_MARKER } from './shellPollingGuard.js'

const command = 'sleep 30; cat output.txt'
const calls: string[] = []
const restores: Array<() => void> = []

beforeEach(() => {
  calls.length = 0
  const simple = process.env.LOOM_SIMPLE
  process.env.LOOM_SIMPLE = '1'
  restores.push(() => {
    if (simple === undefined) delete process.env.LOOM_SIMPLE
    else process.env.LOOM_SIMPLE = simple
  })
})
afterEach(() => restores.splice(0).reverse().forEach(restore => restore()))

function fakeTool(name: string) {
  return buildTool({
    name, maxResultSizeChars: 1000,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    async description() { return name },
    async prompt() { return name },
    inputSchema: z.object({ command: z.string() }),
    outputSchema: z.object({ stdout: z.string(), failed: z.boolean() }),
    async call(input) {
      calls.push(name)
      return { data: { stdout: 'unchanged', failed: input.command === 'fail' } }
    },
    renderToolUseMessage: () => null,
    mapToolResultToToolResultBlockParam(output, toolUseID) {
      return { type: 'tool_result', tool_use_id: toolUseID, content: output.stdout, is_error: output.failed }
    },
  })
}

function block(id: string, name = 'Bash', cmd = command): ToolUseBlock {
  return { type: 'tool_use', id, name, input: { command: cmd }, caller: { type: 'direct' } }
}

function context(prior = 8): ToolUseContext {
  let appState = getDefaultAppState()
  return {
    options: {
      commands: [], tools: [fakeTool('Bash'), fakeTool('ReviewWrite'), fakeTool('ReviewRead')],
      debug: false, mainLoopModel: 'claude-sonnet-4-6', verbose: false,
      thinkingConfig: { type: 'disabled' }, mcpClients: [], mcpResources: {},
      isNonInteractiveSession: true, agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(), readFileState: new FileStateCache(10, 1024),
    getAppState: () => appState, setAppState: update => { appState = update(appState) },
    setInProgressToolUseIDs: () => {}, setResponseLength: () => {},
    updateFileHistoryState: () => {}, updateAttributionState: () => {},
    messages: Array.from({ length: prior }, (_, i) => [
      createAssistantMessage({ content: [block(`prior-${i}`)] }),
      createUserMessage({ content: [{ type: 'tool_result', tool_use_id: `prior-${i}`, content: 'unchanged' }] }),
    ]).flat(),
  }
}

const allow = (async (_tool, input) => ({ behavior: 'allow', updatedInput: input })) as Parameters<typeof runTools>[2]

function results(messages: Message[]) {
  return messages.flatMap(message => message.type === 'user' && Array.isArray(message.message.content)
    ? message.message.content.filter(b => b.type === 'tool_result')
    : [])
}

async function execute(streaming: boolean, blocks: ToolUseBlock[], ctx = context()) {
  const owner = createAssistantMessage({ content: blocks })
  const messages: Message[] = []
  if (streaming) {
    const executor = new StreamingToolExecutor(ctx.options.tools, allow, ctx)
    for (const b of blocks) executor.addTool(b, owner)
    for await (const update of executor.getRemainingResults()) {
      if (update.message) messages.push(update.message)
    }
  } else {
    for await (const update of runTools(blocks, [owner], allow, ctx)) {
      if (update.message) messages.push(update.message)
    }
  }
  return results(messages)
}

describe('Shell 轮询护栏的真实执行链路', () => {
  test('策略拒绝不会中断已经在运行的独立工具', async () => {
    const ctx = context()
    let startRead!: () => void
    let finishRead!: () => void
    const started = new Promise<void>(resolve => { startRead = resolve })
    const finished = new Promise<void>(resolve => { finishRead = resolve })
    let aborted = false
    ctx.options.tools = ctx.options.tools.map(tool => ({
      ...tool,
      isConcurrencySafe: () => true,
      ...(tool.name === 'ReviewRead' ? {
        async call(_input: unknown, toolContext: ToolUseContext) {
          toolContext.abortController.signal.addEventListener('abort', () => {
            aborted = true
            finishRead()
          }, { once: true })
          startRead()
          await finished
          return { data: { stdout: 'read completed', failed: false } }
        },
      } : {}),
    }))
    const blocks = [block('active-read', 'ReviewRead'), block('denied-poll')]
    const owner = createAssistantMessage({ content: blocks })
    const executor = new StreamingToolExecutor(ctx.options.tools, allow, ctx)
    executor.addTool(blocks[0]!, owner)
    await started
    executor.addTool(blocks[1]!, owner)
    const messages: Message[] = []
    for await (const update of executor.getRemainingResults()) {
      if (update.message) {
        messages.push(update.message)
        if (results([update.message]).some(b => b.tool_use_id === 'denied-poll')) finishRead()
      }
    }
    expect(aborted).toBe(false)
    expect(results(messages).find(b => b.tool_use_id === 'active-read')?.content).toBe('read completed')
  })

  test('策略拒绝不取消其他工具，真正的 Bash 错误仍取消同批次工具', async () => {
    const denied = await execute(true, [block('poll'), block('read', 'ReviewRead')])
    expect(denied[0]?.content).toContain(SHELL_POLLING_BLOCK_MARKER)
    expect(denied[0]?.is_error).toBe(true)
    expect(denied[1]?.is_error).toBe(false)
    expect(calls).toEqual(['ReviewRead'])
    calls.length = 0
    const failed = await execute(true, [block('failure', 'Bash', 'fail'), block('read', 'ReviewRead')])
    expect(failed[1]?.content).toContain('Cancelled: parallel tool call')
    expect(calls).toEqual(['Bash'])
  })

  for (const streaming of [false, true]) {
    test(`新执行批次不继承其他会话的临时记录，streaming=${streaming}`, async () => {
      const ctx = context(0)
      ctx.shellPollingHistory = context(8).messages
      const output = await execute(streaming, [block('fresh-poll')], ctx)
      expect(output[0]?.is_error).toBe(false)
      expect(calls).toEqual(['Bash'])
      expect(ctx.shellPollingHistory).toHaveLength(16)
    })

    test(`同批次已完成的其他工具打断计数，streaming=${streaming}`, async () => {
      const ctx = context()
      const originalHistory = [...ctx.messages]
      const output = await execute(streaming, [block('write', 'ReviewWrite'), block('poll')], ctx)
      expect(output.every(b => !b.is_error)).toBe(true)
      expect(calls).toEqual(['ReviewWrite', 'Bash'])
      expect(ctx.messages).toEqual(originalHistory)
    })

    test(`同批次串行轮询逐次计数，streaming=${streaming}`, async () => {
      const output = await execute(streaming, Array.from({ length: 10 }, (_, n) => block(`poll-${n}`)), context(0))
      expect(calls).toHaveLength(8)
      expect(output.filter(b => String(b.content).includes(SHELL_POLLING_BLOCK_MARKER))).toHaveLength(2)
    })

    test(`跨 query 轮次保持提醒与拦截，streaming=${streaming}`, async () => {
      const cfg = queryConfig.buildQueryConfig()
      const configSpy = spyOn(queryConfig, 'buildQueryConfig').mockReturnValue({
        ...cfg, gates: { ...cfg.gates, streamingToolExecution: streaming, emitToolUseSummaries: false },
      })
      restores.push(() => configSpy.mockRestore())
      let modelCalls = 0
      const messages: Message[] = []
      const deps: QueryDeps = {
        callModel: (async function* () {
          yield createAssistantMessage({ content: [block(`query-${++modelCalls}`)] })
        }) as QueryDeps['callModel'],
        microcompact: (async messages => ({ messages })) as QueryDeps['microcompact'],
        autocompact: async () => ({ wasCompacted: false }),
        uuid: () => '00000000-0000-4000-8000-000000000001',
      }
      for await (const message of query({
        messages: [createUserMessage({ content: 'Wait for a local task.' })],
        systemPrompt: asSystemPrompt(['test']), userContext: {}, systemContext: {},
        canUseTool: allow, toolUseContext: context(0), querySource: 'sdk', maxTurns: 10, deps,
      })) messages.push(message as Message)
      expect(modelCalls).toBe(10)
      expect(calls).toHaveLength(8)
      expect(results(messages).filter(b => String(b.content).includes(SHELL_POLLING_BLOCK_MARKER))).toHaveLength(2)
      expect(messages.filter(m => m.type === 'user' && m.isMeta && String(m.message.content).includes('same command'))).toHaveLength(6)
    })
  }
})
