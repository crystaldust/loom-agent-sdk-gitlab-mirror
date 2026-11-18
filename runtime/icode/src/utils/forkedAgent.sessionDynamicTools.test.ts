import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import * as queryModule from '../query.js'
import * as queryDepsModule from '../query/deps.js'
import type { QueryDeps } from '../query/deps.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import type { Tool, Tools, ToolUseContext } from '../Tool.js'
import { SYNTHETIC_OUTPUT_TOOL_NAME } from '../tools/SyntheticOutputTool/SyntheticOutputTool.js'
import { TestingPermissionTool } from '../tools/testing/TestingPermissionTool.js'
import { FileStateCache } from './fileStateCache.js'
import { runForkedAgent } from './forkedAgent.js'
import { execAgentHook } from './hooks/execAgentHook.js'
import { createAssistantMessage, createUserMessage } from './messages.js'
import { asSystemPrompt } from './systemPromptType.js'

function fakeTool(
  name: string,
  options: { isSessionDynamic?: boolean; isMcp?: boolean } = {},
): Tool {
  return {
    ...TestingPermissionTool,
    name,
    ...options,
  } as Tool
}

const builtIn = fakeTool('Read')
const integration = fakeTool('integration__calendar', {
  isSessionDynamic: true,
})
const mcp = fakeTool('mcp__demo__lookup', { isMcp: true })
const parentTools: Tools = [
  builtIn,
  integration,
  mcp,
  fakeTool('external_capability_search'),
  fakeTool('ask_knowledge_base'),
  fakeTool('ade_subsession'),
]

function createParentContext(
  tools: Tools = parentTools,
  refreshTools?: ToolUseContext['options']['refreshTools'],
): ToolUseContext {
  let appState = getDefaultAppState()
  return {
    options: {
      commands: [],
      tools,
      debug: false,
      mainLoopModel: 'claude-sonnet-5',
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: false,
      agentDefinitions: { activeAgents: [], allAgents: [] },
      refreshTools,
    },
    abortController: new AbortController(),
    readFileState: new FileStateCache(10, 1024),
    getAppState: () => appState,
    setAppState: updater => {
      appState = updater(appState)
    },
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
  }
}

let querySpy: ReturnType<typeof spyOn> | undefined
let productionDepsSpy: ReturnType<typeof spyOn> | undefined

afterEach(() => {
  querySpy?.mockRestore()
  querySpy = undefined
  productionDepsSpy?.mockRestore()
  productionDepsSpy = undefined
})

function twoTurnDeps(seenTools: Tools[]): QueryDeps {
  let turn = 0
  return {
    callModel: (async function* ({ tools }: { tools: Tools }) {
      seenTools.push(tools)
      turn++
      if (turn === 1) {
        yield createAssistantMessage({
          content: [
            {
              type: 'tool_use',
              id: 'read-1',
              name: 'Read',
              input: {},
            },
          ],
        })
        return
      }
      yield createAssistantMessage({ content: 'done' })
    }) as QueryDeps['callModel'],
    microcompact: (async messages => ({ messages })) as QueryDeps['microcompact'],
    autocompact: (async () => ({
      wasCompacted: false,
    })) as QueryDeps['autocompact'],
    uuid: () => '00000000-0000-4000-8000-000000000001',
  }
}

async function runTwoTurnFork({
  parentContext,
  overrideOptions,
}: {
  parentContext: ToolUseContext
  overrideOptions?: ToolUseContext['options']
}): Promise<Tools[]> {
  const seenTools: Tools[] = []
  productionDepsSpy = spyOn(
    queryDepsModule,
    'productionDeps',
  ).mockReturnValue(twoTurnDeps(seenTools))

  await runForkedAgent({
    promptMessages: [createUserMessage({ content: 'summarize' })],
    cacheSafeParams: {
      systemPrompt: asSystemPrompt(['parent prompt']),
      userContext: {},
      systemContext: {},
      toolUseContext: parentContext,
      forkContextMessages: [],
    },
    canUseTool: (async (_tool, input) => ({
      behavior: 'allow',
      updatedInput: input,
    })) as never,
    querySource: 'compact',
    forkLabel: 'test',
    skipTranscript: true,
    maxTurns: 3,
    ...(overrideOptions && { overrides: { options: overrideOptions } }),
  })

  return seenTools
}

function toolNamesByTurn(seenTools: Tools[]): string[][] {
  return seenTools.map(tools => tools.map(tool => tool.name))
}

describe('runForkedAgent 不继承 session-dynamic 工具', () => {
  it('创建 child context 时仅保留内建与 MCP 工具', async () => {
    let childContext: ToolUseContext | undefined
    querySpy = spyOn(queryModule, 'query').mockImplementation(
      (async function* (params: { toolUseContext: ToolUseContext }) {
        childContext = params.toolUseContext
      }) as never,
    )

    const parentContext = createParentContext()
    await runForkedAgent({
      promptMessages: [createUserMessage({ content: 'summarize' })],
      cacheSafeParams: {
        systemPrompt: asSystemPrompt(['parent prompt']),
        userContext: {},
        systemContext: {},
        toolUseContext: parentContext,
        forkContextMessages: [],
      },
      canUseTool: (async () => ({ behavior: 'deny' })) as never,
      querySource: 'compact',
      forkLabel: 'test',
      skipTranscript: true,
    })

    expect(childContext?.options.tools.map(tool => tool.name)).toEqual([
      'Read',
      'mcp__demo__lookup',
      'ade_subsession',
    ])
    expect(
      childContext?.options.tools.find(
        tool => tool.name === 'integration__calendar',
      ),
    ).toBeUndefined()
    expect(childContext?.options.refreshTools).toBeUndefined()
  })

  it('parent refreshTools 两轮都过滤动态和 main-loop-only 工具，并保留 Read/MCP/ade_subsession', async () => {
    const refreshedTools: Tools = [
      fakeTool('Read'),
      fakeTool('integration__mail', { isSessionDynamic: true }),
      fakeTool('mcp__demo__lookup', { isMcp: true }),
      fakeTool('external_capability_search'),
      fakeTool('ask_knowledge_base'),
      fakeTool('ade_subsession'),
    ]
    const seenTools = await runTwoTurnFork({
      parentContext: createParentContext(parentTools, () => refreshedTools),
    })

    expect(toolNamesByTurn(seenTools)).toEqual([
      ['Read', 'mcp__demo__lookup', 'ade_subsession'],
      ['Read', 'mcp__demo__lookup', 'ade_subsession'],
    ])
  })

  it('overrides.options refreshTools 两轮都过滤动态工具并保留 Read/MCP', async () => {
    const parentContext = createParentContext()
    const overrideTools: Tools = [
      fakeTool('Read'),
      fakeTool('integration__calendar', { isSessionDynamic: true }),
      fakeTool('mcp__override__lookup', { isMcp: true }),
    ]
    const refreshedOverrideTools: Tools = [
      fakeTool('Read'),
      fakeTool('integration__mail', { isSessionDynamic: true }),
      fakeTool('mcp__override__lookup', { isMcp: true }),
    ]
    const seenTools = await runTwoTurnFork({
      parentContext,
      overrideOptions: {
        ...parentContext.options,
        tools: overrideTools,
        refreshTools: () => refreshedOverrideTools,
      },
    })

    expect(toolNamesByTurn(seenTools)).toEqual([
      ['Read', 'mcp__override__lookup'],
      ['Read', 'mcp__override__lookup'],
    ])
  })
})

describe('hook agent 两轮使用同一安全工具构造', () => {
  it('refresh 后持续排除动态工具，并保留稳定工具、环境允许的 Agent 与同一 StructuredOutput', async () => {
    const parentStructuredOutput = fakeTool(SYNTHETIC_OUTPUT_TOOL_NAME)
    const refreshedParentStructuredOutput = fakeTool(
      SYNTHETIC_OUTPUT_TOOL_NAME,
    )
    const agentTool = fakeTool('Agent')
    const initialTools: Tools = [
      builtIn,
      integration,
      mcp,
      agentTool,
      parentStructuredOutput,
    ]
    const refreshedTools: Tools = [
      fakeTool('Read'),
      fakeTool('integration__mail', { isSessionDynamic: true }),
      fakeTool('mcp__demo__lookup', { isMcp: true }),
      fakeTool('Agent'),
      refreshedParentStructuredOutput,
    ]
    const seenTools: Tools[] = []
    productionDepsSpy = spyOn(
      queryDepsModule,
      'productionDeps',
    ).mockReturnValue(twoTurnDeps(seenTools))

    const result = await execAgentHook(
      {
        type: 'agent',
        prompt: 'verify $ARGUMENTS',
        model: 'claude-sonnet-5',
      } as never,
      'Stop',
      'Stop' as never,
      '{}',
      new AbortController().signal,
      createParentContext(initialTools, () => refreshedTools),
      undefined,
      [],
    )

    expect(result.outcome).toBe('cancelled')
    expect(seenTools).toHaveLength(2)
    for (const tools of seenTools) {
      const names = tools.map(tool => tool.name)
      expect(names).toContain('Read')
      expect(names).toContain('mcp__demo__lookup')
      expect(tools.some(tool => tool.isSessionDynamic === true)).toBe(false)
      // ant 明确允许 nested Agent；其他用户仍由 ALL_AGENT_DISALLOWED_TOOLS 过滤。
      expect(names.includes('Agent')).toBe(process.env.USER_TYPE === 'ant')
    }
    const firstStructured = seenTools[0]?.find(
      tool => tool.name === SYNTHETIC_OUTPUT_TOOL_NAME,
    )
    const secondStructured = seenTools[1]?.find(
      tool => tool.name === SYNTHETIC_OUTPUT_TOOL_NAME,
    )
    expect(firstStructured).toBeDefined()
    expect(secondStructured).toBe(firstStructured)
    expect(firstStructured).not.toBe(parentStructuredOutput)
    expect(secondStructured).not.toBe(refreshedParentStructuredOutput)
  })
})
