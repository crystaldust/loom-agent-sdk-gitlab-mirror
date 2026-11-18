import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBootstrapMacro } from './bootstrapMacro.js'
import { ask } from './QueryEngine.js'
import { openSessionChanges } from './services/sessionChanges/service.js'
import type { SessionChangesService } from './services/sessionChanges/types.js'
import { openTurnReview } from './services/turnReview/service.js'
import type { TurnReviewBinding } from './services/turnReview/types.js'
import { getDefaultAppState } from './state/AppStateStore.js'
import { FileStateCache } from './utils/fileStateCache.js'
import { createAssistantMessage } from './utils/messages.js'
import * as queryModule from './query.js'
import * as processUserInputModule from './utils/processUserInput/processUserInput.js'
import * as sessionStorageModule from './utils/sessionStorage.js'
import { resetShellCapabilitiesForTests, setShellCapabilitiesForTests } from './utils/shell/shellCapabilities.js'
import { posixSnapshot } from './utils/shell/shellCapabilities.testFixtures.js'

ensureBootstrapMacro()

let root: string
let service: SessionChangesService | undefined
let savedApiKey: string | undefined
let received: Array<SessionChangesService | undefined>
let queryReceived: Array<SessionChangesService | undefined>
let receivedReview: Array<TurnReviewBinding | undefined>
let queryReceivedReview: Array<TurnReviewBinding | undefined>
let restoreSpies: () => void

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'loom-ask-sc-'))
  savedApiKey = process.env.LOOM_API_API_KEY
  process.env.LOOM_API_API_KEY = 'test-key'
  setShellCapabilitiesForTests(posixSnapshot)
  received = []
  queryReceived = []
  receivedReview = []
  queryReceivedReview = []
  // 在工具上下文的消费边界截取参数，避免本测试访问模型或写会话日志。
  // ask 和 QueryEngine 均保持真实执行；完整写入行为由真实 daemon smoke 验证。
  const inputSpy = spyOn(processUserInputModule, 'processUserInput').mockImplementation((async (args) => {
    received.push(args.context.sessionChanges)
    receivedReview.push(args.context.turnReview)
    return { messages: [], shouldQuery: true, allowedTools: [] }
  }) as typeof processUserInputModule.processUserInput)
  const querySpy = spyOn(queryModule, 'query').mockImplementation(async function* ({ toolUseContext }) {
    queryReceived.push(toolUseContext.sessionChanges)
    queryReceivedReview.push(toolUseContext.turnReview)
    yield createAssistantMessage({ content: 'done' })
  })
  const transcriptSpy = spyOn(sessionStorageModule, 'recordTranscript').mockImplementation((async () => null) as never)
  restoreSpies = () => { inputSpy.mockRestore(); querySpy.mockRestore(); transcriptSpy.mockRestore() }
})

afterEach(async () => {
  restoreSpies()
  await service?.dispose()
  service = undefined
  resetShellCapabilitiesForTests()
  if (savedApiKey === undefined) delete process.env.LOOM_API_API_KEY
  else process.env.LOOM_API_API_KEY = savedApiKey
  rmSync(root, { recursive: true, force: true })
})

describe('ask 会话变更服务传递', () => {
  it('passes the fixed parent turn binding through both actual QueryEngine contexts', async () => {
    const opened = openTurnReview({ sessionId: 'review', cwd: root, configDir: root })
    if (opened.available === false) throw new Error(opened.reason)
    const binding = { service: opened.service, turnId: 'fixed-parent-turn' }
    opened.service.beginTurn(binding.turnId)
    let appState = getDefaultAppState()
    let cache = new FileStateCache(100, 1024 * 1024)
    try {
      for await (const message of ask({ commands: [], prompt: 'hello', cwd: root, tools: [], mcpClients: [], canUseTool: (async () => ({ behavior: 'allow' })) as never, getAppState: () => appState, setAppState: update => { appState = update(appState) }, getReadFileCache: () => cache, setReadFileCache: value => { cache = value }, turnReview: binding })) void message
      expect(receivedReview).toEqual([binding])
      expect(queryReceivedReview).toEqual([binding])
      expect(queryReceivedReview[0]).toBe(binding)
    } finally { await opened.service.dispose() }
  })
  it.each([true, false])('统计启用=%s：保持原服务引用，未启用时不创建服务', async enabled => {
    if (enabled) {
      const opened = openSessionChanges({ sessionId: 'ask-session', cwd: root, configDir: root })
      if (!opened.available) throw new Error(opened.reason)
      service = opened.service
    }
    let appState = getDefaultAppState()
    let readFileCache = new FileStateCache(100, 1024 * 1024)
    for await (const message of ask({
      commands: [], prompt: 'hello', cwd: root, tools: [], mcpClients: [],
      canUseTool: (async () => ({ behavior: 'allow' })) as never,
      getAppState: () => appState,
      setAppState: update => { appState = update(appState) },
      getReadFileCache: () => readFileCache,
      setReadFileCache: value => { readFileCache = value },
      sessionChanges: service,
    })) void message
    expect(received).toHaveLength(1)
    expect(received[0]).toBe(service)
    expect(queryReceived).toHaveLength(1)
    expect(queryReceived[0]).toBe(service)
  })
})
