import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'

import { ensureBootstrapMacro } from './bootstrapMacro.js'
import { QueryEngine } from './QueryEngine.js'
import { getDefaultAppState, type AppState } from './state/AppStateStore.js'
import type { Message } from './types/message.js'
import { FileStateCache } from './utils/fileStateCache.js'
import { createUserMessage } from './utils/messages.js'
import { getMainLoopModel, parseUserSpecifiedModel } from './utils/model/model.js'
import * as processUserInputModule from './utils/processUserInput/processUserInput.js'
import * as sessionStorageModule from './utils/sessionStorage.js'
import {
  resetShellCapabilitiesForTests,
  setShellCapabilitiesForTests,
} from './utils/shell/shellCapabilities.js'
import { posixSnapshot } from './utils/shell/shellCapabilities.testFixtures.js'
import * as userInputOffloadModule from './utils/userInputOffload.js'

ensureBootstrapMacro()

// 超大输入落盘的拦截点在**下游**的 processUserInput（base + hook 之后，见
// applyOversizedUserInputOffload 的头注释）。submitMessage 不再自己拦截，但它仍然
// 决定拦截点能拿到什么——这两条性质错了，落盘判定就整体失准，而 1700 多个既有用例
// 全绿也发现不了：
//   1) context.options.mainLoopModel 必须是 parseUserSpecifiedModel 归一化后的值
//      （alias / 大小写 / `[1m]` 后缀不归一化会查到错的 context window 与阈值）
//   2) 传下去的 messages 必须是**本轮消息 push 进 mutableMessages 之前**的历史
//      （取错会让相对阈值的「已用 token」失真）
//
// spyOn + afterAll(mockRestore)，不用 mock.module——先例见
// userInputOffload.threshold.test.ts 头注释。processUserInput 被替身：让 submitMessage
// 不必真的走完 slash 解析 / hooks / query 循环。recordTranscript 也替身掉，避免这个
// 仓库自己的项目会话目录被测试写入。

let capturedOffloadArgs: {
  model: string
  messages: readonly Message[]
} | null = null

let capturedProcessUserInputInput: unknown = null
let processUserInputReturnMessages: Message[] = []

const spies = [
  spyOn(processUserInputModule, 'processUserInput').mockImplementation(
    (async (args: {
      input: unknown
      messages?: Message[]
      context?: { options?: { mainLoopModel?: string } }
    }) => {
      capturedProcessUserInputInput = args.input
      capturedOffloadArgs = {
        model: args.context?.options?.mainLoopModel ?? '',
        messages: [...(args.messages ?? [])],
      }
      return {
        messages: processUserInputReturnMessages,
        shouldQuery: false,
        allowedTools: [],
        model: undefined,
        resultText: undefined,
      }
    }) as never,
  ),
  // 只避免真实磁盘写入，不是本文件的断言对象。
  spyOn(sessionStorageModule, 'recordTranscript').mockImplementation(
    (async () => null) as never,
  ),
]

// LOOM_API_API_KEY 的保存/恢复必须逐条 beforeEach/afterEach 配对（对齐
// QueryEngine.compactTokenUsage.test.ts），不能把 7 次 beforeEach 的捕获
// 和 1 次 afterAll 的恢复混在一起——那样第 2 条起 beforeEach 捕获到的已经是
// 上一条测试留下的 'test-key'，afterAll 恢复的也是 'test-key'，把这个环境
// 变量永久污染进同进程后续的所有测试文件（bun test src/ 单进程全量跑）。
let savedApiKey: string | undefined

beforeEach(() => {
  savedApiKey = process.env.LOOM_API_API_KEY
  process.env.LOOM_API_API_KEY = 'test-key'
  setShellCapabilitiesForTests(posixSnapshot)

  capturedOffloadArgs = null
  capturedProcessUserInputInput = null
  processUserInputReturnMessages = []
})

afterEach(() => {
  resetShellCapabilitiesForTests()
  if (savedApiKey === undefined) {
    delete process.env.LOOM_API_API_KEY
  } else {
    process.env.LOOM_API_API_KEY = savedApiKey
  }
})

afterAll(() => {
  spies.forEach(s => s.mockRestore())
})

function makeEngine(
  overrides: {
    initialMessages?: Message[]
    userSpecifiedModel?: string
  } = {},
): QueryEngine {
  let appState: AppState = getDefaultAppState()
  return new QueryEngine({
    cwd: process.cwd(),
    tools: [],
    commands: [],
    mcpClients: [],
    agents: [],
    canUseTool: (async () => ({ behavior: 'allow' })) as never,
    getAppState: () => appState,
    setAppState: updater => {
      appState = updater(appState)
    },
    initialMessages: overrides.initialMessages ?? [],
    readFileCache: new FileStateCache(100, 1024 * 1024),
    replayUserMessages: true,
    userSpecifiedModel: overrides.userSpecifiedModel,
  })
}

async function drain(
  engine: QueryEngine,
  prompt: string,
  options?: { uuid?: string },
): Promise<void> {
  for await (const _msg of engine.submitMessage(prompt, options)) {
    // drain only — this test cares about the offload/processUserInput call
    // args, not the yielded SDK messages.
  }
}

describe('submitMessage 接线：拦截点能拿到的两条关键入参', () => {
  it('model 用 parseUserSpecifiedModel 归一化后的值，不是原始 userSpecifiedModel', async () => {
    const engine = makeEngine({ userSpecifiedModel: 'opus' })
    for await (const _ of engine.submitMessage('hello')) void _
    expect(capturedOffloadArgs?.model).toBe(parseUserSpecifiedModel('opus'))
    expect(capturedOffloadArgs?.model).not.toBe('opus')
  })

  it('未指定 userSpecifiedModel 时退回 getMainLoopModel()', async () => {
    const engine = makeEngine()
    for await (const _ of engine.submitMessage('hello')) void _
    expect(capturedOffloadArgs?.model).toBe(getMainLoopModel())
  })

  it('messages 是本轮消息 push 之前的历史，不含当前这轮', async () => {
    const prior = createUserMessage({ content: 'earlier turn' }) as Message
    processUserInputReturnMessages = [
      createUserMessage({ content: 'this turn' }) as Message,
    ]
    const engine = makeEngine({ initialMessages: [prior] })
    for await (const _ of engine.submitMessage('this turn')) void _

    const seen = capturedOffloadArgs?.messages ?? []
    expect(seen).toHaveLength(1)
    expect(JSON.stringify(seen[0])).toContain('earlier turn')
    expect(JSON.stringify(seen)).not.toContain('this turn')
  })

  // 拦截点已挪到下游，submitMessage 必须**原样**把用户输入交给 processUserInput——
  // 它自己再动手改写就等于把旧架构的问题搬回来。
  it('submitMessage 不再自己改写正文，原样交给 processUserInput', async () => {
    const huge = 'H'.repeat(200_000)
    const engine = makeEngine()
    for await (const _ of engine.submitMessage(huge)) void _
    expect(capturedProcessUserInputInput).toBe(huge)
  })
})
