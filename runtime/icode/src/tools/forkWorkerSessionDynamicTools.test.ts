import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as commandsModule from '../commands.js'
import type { Command } from '../commands.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import type { Tool, Tools } from '../Tool.js'
import type { AssistantMessage } from '../types/message.js'
import { FileStateCache } from '../utils/fileStateCache.js'
import { createAssistantMessage } from '../utils/messages.js'
import { processSlashCommand } from '../utils/processUserInput/processSlashCommand.js'
import type { ProcessUserInputContext } from '../utils/processUserInput/processUserInput.js'
import * as sdkEventQueueModule from '../utils/sdkEventQueue.js'
import * as skillUsageModule from '../utils/suggestions/skillUsageTracking.js'
import { runInProcessTeammate } from '../utils/swarm/inProcessRunner.js'
import * as diskOutputModule from '../utils/task/diskOutput.js'
import * as tasksModule from '../utils/tasks.js'
import * as perfettoModule from '../utils/telemetry/perfettoTracing.js'
import * as runAgentModule from './AgentTool/runAgent.js'
import { SkillTool } from './SkillTool/SkillTool.js'

const generalPurposeAgent = {
  agentType: 'general-purpose',
  whenToUse: 'general work',
  tools: ['*'],
  source: 'built-in',
  baseDir: 'built-in',
  getSystemPrompt: () => '',
} as const

const forkCommand: Command = {
  type: 'prompt',
  name: 'fork-demo',
  description: 'fork worker test command',
  progressMessage: 'running fork worker',
  contentLength: 7,
  source: 'userSettings',
  context: 'fork',
  userInvocable: true,
  getPromptForCommand: async () => [
    { type: 'text', text: 'inspect the workspace' },
  ],
}

const builtIn = { name: 'Read' } as Tool
const integration = {
  name: 'integration__calendar',
  isSessionDynamic: true,
} as Tool
const mcp = { name: 'mcp__demo__lookup', isMcp: true } as Tool
const parentTools: Tools = [builtIn, integration, mcp]

function createContext(commands: Command[] = []): ProcessUserInputContext {
  let appState = getDefaultAppState()
  appState = {
    ...appState,
    agentDefinitions: {
      activeAgents: [generalPurposeAgent],
      allAgents: [generalPurposeAgent],
    },
  } as never

  return {
    options: {
      commands,
      tools: parentTools,
      debug: false,
      mainLoopModel: 'claude-sonnet-5',
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: false,
      agentDefinitions: appState.agentDefinitions,
      ideInstallationStatus: null,
      theme: 'dark',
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
    setMessages: () => {},
    onChangeAPIKey: () => {},
  } as ProcessUserInputContext
}

function parentMessage(): AssistantMessage {
  return createAssistantMessage({ content: 'invoke fork skill' })
}

let capturedTools: Tools[]
let abortOnRunAgent: AbortController | undefined
const activeSpies: Array<{ mockRestore(): void }> = []

beforeEach(() => {
  capturedTools = []
  abortOnRunAgent = undefined
  activeSpies.push(
    spyOn(runAgentModule, 'runAgent').mockImplementation(((params: {
      availableTools: Tools
    }) => {
      capturedTools.push(params.availableTools)
      abortOnRunAgent?.abort()
      return (async function* () {})()
    }) as never),
    spyOn(skillUsageModule, 'recordSkillUsage').mockImplementation(() => {}),
  )
})

afterEach(() => {
  abortOnRunAgent = undefined
  for (const spy of activeSpies.splice(0)) spy.mockRestore()
})

describe('其他 fork worker 不继承 session-dynamic 工具', () => {
  it('context:fork slash command 仅向 worker 传内建与 MCP 工具', async () => {
    await processSlashCommand(
      '/fork-demo',
      [],
      [],
      [],
      createContext([forkCommand]),
      () => {},
    )

    expect(capturedTools).toHaveLength(1)
    expect(capturedTools[0]?.map(tool => tool.name)).toEqual([
      'Read',
      'mcp__demo__lookup',
    ])
  })

  it('context:fork SkillTool 仅向 worker 传内建与 MCP 工具', async () => {
    activeSpies.push(
      spyOn(commandsModule, 'getCommands').mockResolvedValue([forkCommand]),
    )

    await SkillTool.call(
      { skill: 'fork-demo' },
      createContext(),
      (async () => ({ behavior: 'allow' })) as never,
      parentMessage(),
    )

    expect(capturedTools).toHaveLength(1)
    expect(capturedTools[0]?.map(tool => tool.name)).toEqual([
      'Read',
      'mcp__demo__lookup',
    ])
  })

  it("tools:['*'] 的 in-process teammate 仅继承内建与 MCP 工具", async () => {
    activeSpies.push(
      spyOn(tasksModule, 'listTasks').mockResolvedValue([]),
      spyOn(diskOutputModule, 'evictTaskOutput').mockResolvedValue(undefined),
      spyOn(sdkEventQueueModule, 'emitTaskTerminatedSdk').mockImplementation(
        () => {},
      ),
      spyOn(perfettoModule, 'unregisterAgent').mockImplementation(() => {}),
    )
    const identity = {
      agentId: 'worker@test-team',
      agentName: 'worker',
      teamName: 'test-team',
      planModeRequired: false,
      parentSessionId: 'parent-session',
    }
    const lifecycleAbortController = new AbortController()
    abortOnRunAgent = lifecycleAbortController
    const context = createContext()
    context.setAppState(prev => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        worker: {
          type: 'in_process_teammate',
          id: 'worker',
          status: 'running',
          identity,
          prompt: 'inspect',
          permissionMode: 'default',
          pendingUserMessages: [],
          messages: [],
          isIdle: false,
          shutdownRequested: false,
          awaitingPlanApproval: false,
          lastReportedToolCount: 0,
          lastReportedTokenCount: 0,
          startTime: Date.now(),
        } as never,
      },
    }))

    await runInProcessTeammate({
      identity,
      taskId: 'worker',
      prompt: 'inspect',
      teammateContext: {
        ...identity,
        isInProcess: true,
        abortController: lifecycleAbortController,
      },
      toolUseContext: context,
      abortController: lifecycleAbortController,
      systemPrompt: 'worker prompt',
      systemPromptMode: 'replace',
    })

    expect(capturedTools).toHaveLength(1)
    expect(capturedTools[0]?.map(tool => tool.name)).toEqual([
      'Read',
      'mcp__demo__lookup',
    ])
  })
})
