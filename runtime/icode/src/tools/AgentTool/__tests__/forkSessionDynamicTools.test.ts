// AgentTool.js 必须先 import：agentToolUtils ↔ AgentTool 有既有的循环初始化，
// 直接 import agentToolUtils 会 `Cannot access 'agentToolResultSchema' before initialization`。
import '../AgentTool.js'
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { getDefaultAppState } from '../../../state/AppStateStore.js'
import type { Tool, Tools, ToolUseContext } from '../../../Tool.js'
import * as localAgentTaskModule from '../../../tasks/LocalAgentTask/LocalAgentTask.js'
import type { AssistantMessage } from '../../../types/message.js'
import { createAssistantMessage } from '../../../utils/messages.js'
import * as sessionStorageModule from '../../../utils/sessionStorage.js'
import { asSystemPrompt } from '../../../utils/systemPromptType.js'
import * as toolsModule from '../../../tools.js'
import { AgentTool } from '../AgentTool.js'
import * as agentToolUtilsModule from '../agentToolUtils.js'
import { FORK_AGENT } from '../forkSubagent.js'
import * as forkSubagentModule from '../forkSubagent.js'
import { resumeAgentBackground } from '../resumeAgent.js'
import * as runAgentModule from '../runAgent.js'

const activeSpies: Array<{ mockRestore(): void }> = []

afterEach(() => {
  for (const spy of activeSpies.splice(0)) spy.mockRestore()
})

function fakeTool(
  name: string,
  options: { isSessionDynamic?: boolean; isMcp?: boolean } = {},
): Tool {
  return {
    name,
    ...options,
  } as Tool
}

function createContext(tools: Tools): ToolUseContext {
  let appState = getDefaultAppState()
  appState = {
    ...appState,
    mcp: {
      ...appState.mcp,
      tools: tools.filter(tool => tool.isMcp),
    },
  }

  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: 'claude-sonnet-5',
      tools,
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: false,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(),
    readFileState: {} as never,
    getAppState: () => appState,
    setAppState: updater => {
      appState = updater(appState)
    },
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
    renderedSystemPrompt: asSystemPrompt(['parent prompt']),
    toolUseId: 'parent-tool-use',
  }
}

function assistantAgentCall(): AssistantMessage {
  return createAssistantMessage({
    content: [
      {
        type: 'tool_use',
        id: 'agent-call-1',
        name: 'Agent',
        input: { prompt: 'inspect', description: 'inspect fork' },
      },
    ],
  })
}

function captureBackgroundRunAgentTools(): {
  getCapturedTools(): Tools | undefined
} {
  let capturedTools: Tools | undefined
  activeSpies.push(
    spyOn(runAgentModule, 'runAgent').mockImplementation(((params: {
      availableTools?: Tools
    }) => {
      capturedTools = params.availableTools
      return (async function* () {})()
    }) as never),
    spyOn(
      agentToolUtilsModule,
      'runAsyncAgentLifecycle',
    ).mockImplementation((async (params: {
      makeStream: (onCacheSafeParams: undefined) => AsyncGenerator<unknown>
    }) => {
      params.makeStream(undefined)
    }) as never),
    spyOn(localAgentTaskModule, 'registerAsyncAgent').mockImplementation(
      ((params: { agentId: string }) => ({
        agentId: params.agentId,
        abortController: new AbortController(),
      })) as never,
    ),
  )
  return { getCapturedTools: () => capturedTools }
}

describe('fork worker 不继承 session-dynamic 工具', () => {
  const builtIn = fakeTool('Read')
  const integration = fakeTool('integration__calendar', {
    isSessionDynamic: true,
  })
  const mcp = fakeTool('mcp__demo__lookup', { isMcp: true })
  const parentTools = [builtIn, integration, mcp]

  it('fork spawn 过滤主会话动态工具，并保留内建/MCP 工具', async () => {
    const captured = captureBackgroundRunAgentTools()
    activeSpies.push(
      spyOn(forkSubagentModule, 'isForkSubagentEnabled').mockReturnValue(true),
      spyOn(toolsModule, 'assembleToolPool').mockReturnValue([builtIn, mcp]),
    )

    const context = createContext(parentTools)
    await AgentTool.call(
      { prompt: 'inspect', description: 'inspect fork' },
      context,
      (async () => ({ behavior: 'allow' })) as never,
      assistantAgentCall(),
    )

    expect(captured.getCapturedTools()?.map(tool => tool.name)).toEqual([
      'Read',
      'mcp__demo__lookup',
    ])
  })

  it('fork resume 过滤主会话动态工具，并保留内建/MCP 工具', async () => {
    const captured = captureBackgroundRunAgentTools()
    activeSpies.push(
      spyOn(sessionStorageModule, 'getAgentTranscript').mockResolvedValue({
        messages: [],
        contentReplacements: [],
      }),
      spyOn(sessionStorageModule, 'readAgentMetadata').mockResolvedValue({
        agentType: FORK_AGENT.agentType,
        description: 'inspect fork',
      }),
    )

    await resumeAgentBackground({
      agentId: 'fork-agent-1',
      prompt: 'continue',
      toolUseContext: createContext(parentTools),
      canUseTool: (async () => ({ behavior: 'allow' })) as never,
    })

    expect(captured.getCapturedTools()?.map(tool => tool.name)).toEqual([
      'Read',
      'mcp__demo__lookup',
    ])
  })
})
