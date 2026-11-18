import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import type { CanUseToolFn } from '../../hooks/useCanUseTool.js'
import { findToolByName, type ToolUseContext } from '../../Tool.js'
import { AGENT_TOOL_NAME, LEGACY_AGENT_TOOL_NAME } from '../../tools/AgentTool/constants.js'
import type { AssistantMessage, Message } from '../../types/message.js'
import { all } from '../../utils/generators.js'
import { createSemaphore, getMaxConcurrentSubagents } from '../../utils/semaphore.js'
import { type MessageUpdateLazy, runToolUse } from './toolExecution.js'

function getMaxToolUseConcurrency(): number {
  return (
    parseInt(process.env.LOOM_MAX_TOOL_USE_CONCURRENCY || '', 10) || 10
  )
}

/**
 * LOOM PATCH（2026-08-04）tool_use → 承载它的 assistant 消息的**唯一**归属规则。
 * runTools 串行/并发两路与 queryLoop 黑名单拦截路径共用（blocked result 的 parentUuid、
 * requestId 配对键都取自归属消息）——此前三处各写一份 find，归属规则一变即静默分叉，
 * 错挂 transcript DAG。改归属语义只能改这里。
 */
export function findOwningAssistantMessage(
  assistantMessages: AssistantMessage[],
  toolUseId: string,
): AssistantMessage | undefined {
  return assistantMessages.find(m =>
    m.message.content.some(c => c.type === 'tool_use' && c.id === toolUseId),
  )
}

export type MessageUpdate = {
  message?: Message
  newContext: ToolUseContext
}

export async function* runTools(
  toolUseMessages: ToolUseBlock[],
  assistantMessages: AssistantMessage[],
  canUseTool: CanUseToolFn,
  toolUseContext: ToolUseContext,
): AsyncGenerator<MessageUpdate, void> {
  let currentContext: ToolUseContext = {
    ...toolUseContext,
    shellPollingHistory: [...toolUseContext.messages],
  }
  for (const { isConcurrencySafe, blocks } of partitionToolCalls(
    toolUseMessages,
    currentContext,
  )) {
    if (isConcurrencySafe) {
      const queuedContextModifiers: Record<
        string,
        ((context: ToolUseContext) => ToolUseContext)[]
      > = {}
      // Run read-only batch concurrently
      for await (const update of runToolsConcurrently(
        blocks,
        assistantMessages,
        canUseTool,
        currentContext,
      )) {
        if (update.contextModifier) {
          const { toolUseID, modifyContext } = update.contextModifier
          if (!queuedContextModifiers[toolUseID]) {
            queuedContextModifiers[toolUseID] = []
          }
          queuedContextModifiers[toolUseID].push(modifyContext)
        }
        yield {
          message: update.message,
          newContext: currentContext,
        }
      }
      for (const block of blocks) {
        const modifiers = queuedContextModifiers[block.id]
        if (!modifiers) {
          continue
        }
        for (const modifier of modifiers) {
          currentContext = modifier(currentContext)
        }
      }
      yield { newContext: currentContext }
    } else {
      // Run non-read-only batch serially
      for await (const update of runToolsSerially(
        blocks,
        assistantMessages,
        canUseTool,
        currentContext,
      )) {
        if (update.newContext) {
          currentContext = update.newContext
        }
        yield {
          message: update.message,
          newContext: currentContext,
        }
      }
    }
  }
}

type Batch = { isConcurrencySafe: boolean; blocks: ToolUseBlock[] }

/**
 * Partition tool calls into batches where each batch is either:
 * 1. A single non-read-only tool, or
 * 2. Multiple consecutive read-only tools
 */
function partitionToolCalls(
  toolUseMessages: ToolUseBlock[],
  toolUseContext: ToolUseContext,
): Batch[] {
  return toolUseMessages.reduce((acc: Batch[], toolUse) => {
    const tool = findToolByName(toolUseContext.options.tools, toolUse.name)
    const parsedInput = tool?.inputSchema.safeParse(toolUse.input)
    const isConcurrencySafe = parsedInput?.success
      ? (() => {
          try {
            return Boolean(tool?.isConcurrencySafe(parsedInput.data))
          } catch {
            // If isConcurrencySafe throws (e.g., due to shell-quote parse failure),
            // treat as not concurrency-safe to be conservative
            return false
          }
        })()
      : false
    if (isConcurrencySafe && acc[acc.length - 1]?.isConcurrencySafe) {
      acc[acc.length - 1]!.blocks.push(toolUse)
    } else {
      acc.push({ isConcurrencySafe, blocks: [toolUse] })
    }
    return acc
  }, [])
}

async function* runToolsSerially(
  toolUseMessages: ToolUseBlock[],
  assistantMessages: AssistantMessage[],
  canUseTool: CanUseToolFn,
  toolUseContext: ToolUseContext,
): AsyncGenerator<MessageUpdate, void> {
  let currentContext = toolUseContext

  for (const toolUse of toolUseMessages) {
    toolUseContext.setInProgressToolUseIDs(prev =>
      new Set(prev).add(toolUse.id),
    )
    for await (const update of runToolUse(
      toolUse,
      findOwningAssistantMessage(assistantMessages, toolUse.id)!,
      canUseTool,
      currentContext,
    )) {
      if (update.contextModifier) {
        currentContext = update.contextModifier.modifyContext(currentContext)
      }
      yield {
        message: update.message,
        newContext: currentContext,
      }
    }
    markToolUseAsComplete(toolUseContext, toolUse.id)
  }
}

async function* runToolsConcurrently(
  toolUseMessages: ToolUseBlock[],
  assistantMessages: AssistantMessage[],
  canUseTool: CanUseToolFn,
  toolUseContext: ToolUseContext,
): AsyncGenerator<MessageUpdateLazy, void> {
  // LOOM PATCH: subagent 专属并发信号量，叠加在全局 tool 并发池之上。
  // 信号量按调用创建（非全局），每次 turn/batch 独立；0/未设=不限。
  //
  // 已知 trade-off（无死锁）：agent 生成器在 yield 前先 await acquire()，排队中的 agent 会占住
  // all() 的一个并发槽位。当 batch 里 agent 数 > cap 且同批混有只读 Bash/Read/Grep、且 batch 体量
  // > 全局 cap（getMaxToolUseConcurrency，默认 10）时，这些只读工具可能被排队 agent 的槽位饿到、
  // 延迟启动。持有信号量者始终能推进 → 不会死锁，只是吞吐降级。宿主默认 subagentConcurrencyLimit=5
  // （env 注入），故默认即有 cap-5 信号量；但触发饿死需 batch>10 且 agent>5，实际罕见，按 trade-off
  // 接受，不为此重写内核并发调度（cap=0/未注入时本路径完全不创建信号量、零影响）。
  const agentSema = createSemaphore(getMaxConcurrentSubagents())
  const isAgent = (name: string) =>
    name === AGENT_TOOL_NAME || name === LEGACY_AGENT_TOOL_NAME

  yield* all(
    toolUseMessages.map(async function* (toolUse) {
      const release = isAgent(toolUse.name) ? await agentSema.acquire() : null
      try {
        toolUseContext.setInProgressToolUseIDs(prev =>
          new Set(prev).add(toolUse.id),
        )
        yield* runToolUse(
          toolUse,
          findOwningAssistantMessage(assistantMessages, toolUse.id)!,
          canUseTool,
          toolUseContext,
        )
      } finally {
        release?.()
        markToolUseAsComplete(toolUseContext, toolUse.id)
      }
    }),
    getMaxToolUseConcurrency(),
  )
}

function markToolUseAsComplete(
  toolUseContext: ToolUseContext,
  toolUseID: string,
) {
  toolUseContext.setInProgressToolUseIDs(prev => {
    const next = new Set(prev)
    next.delete(toolUseID)
    return next
  })
}
