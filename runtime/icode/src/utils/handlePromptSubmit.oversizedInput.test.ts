import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import type { Message } from '../types/message.js'
import { handlePromptSubmit } from './handlePromptSubmit.js'
import * as processUserInputModule from './processUserInput/processUserInput.js'

ensureBootstrapMacro()

// 超大输入的**替换**已经不在这里了——拦截点挪到下游的 processUserInput（base + hook
// 之后，见 applyOversizedUserInputOffload 的头注释）。handlePromptSubmit 现在只剩一件
// 与它相关的职责：把「同批次已判定过的成本」透传下去。
//
// 为什么这条职责留在这里：queueProcessor 的 dequeueAllMatching 会把同 mode 的多条命令
// 一次取出，逐条走 processUserInput，却只有**一次** onQuery 把它们一起发出。单条判定
// 看不到这个事实，N 条各自过闸、合计却能超窗。这是编排层才知道的信息，不是下游语义的
// 复刻，故不构成「拦截点重复推导下游」那一类问题。
let capturedArgs: Array<{ input: unknown; extraOffloadTokens?: number }> = []

const processUserInputSpy = spyOn(
  processUserInputModule,
  'processUserInput',
).mockImplementation((async (args: {
  input: unknown
  extraOffloadTokens?: number
}) => {
  capturedArgs.push({
    input: args.input,
    extraOffloadTokens: args.extraOffloadTokens,
  })
  return { messages: [], shouldQuery: false, allowedTools: [] }
}) as never)

afterAll(() => {
  processUserInputSpy.mockRestore()
})

function submit(values: string[], mode: 'prompt' | 'bash' = 'prompt') {
  const messages: Message[] = []
  return handlePromptSubmit({
    queuedCommands: values.map(value => ({ value, mode })),
    messages,
    mainLoopModel: 'claude-sonnet-4-5-20250929',
    ideSelection: undefined,
    querySource: 'user' as never,
    commands: [],
    queryGuard: {
      reserve: () => {},
      cancelReservation: () => {},
      isActive: () => false,
      end: () => {},
    } as never,
    setToolJSX: () => {},
    getToolUseContext: () => ({}) as never,
    setUserInputOnProcessing: () => {},
    setAbortController: () => {},
    onQuery: async () => {},
    setAppState: () => {},
    helpers: {
      setCursorOffset: () => {},
      clearBuffer: () => {},
      resetHistory: () => {},
    },
    onInputChange: () => {},
    setPastedContents: () => {},
  } as never)
}

describe('handlePromptSubmit：把批次成本透传给下游拦截点', () => {
  beforeEach(() => {
    capturedArgs = []
  })

  // 拦截点已挪到下游，这一层必须**原样**把用户输入交给 processUserInput——
  // 自己动手改写就等于把旧架构（拦在分类之前）搬回来。
  it('不再自己改写正文，原样交给 processUserInput', async () => {
    const huge = 'x'.repeat(200_000)
    await submit([huge])
    expect(capturedArgs).toHaveLength(1)
    expect(capturedArgs[0]!.input).toBe(huge)
  })

  it('第一条的 extraOffloadTokens 是 0，之后逐条累积', async () => {
    // 每条 40,000 字符 = 40,000 字节 = 10,000 token
    const each = 'q'.repeat(40_000)
    await submit([each, each, each])

    expect(capturedArgs).toHaveLength(3)
    expect(capturedArgs[0]!.extraOffloadTokens).toBe(0)
    expect(capturedArgs[1]!.extraOffloadTokens).toBe(10_000)
    expect(capturedArgs[2]!.extraOffloadTokens).toBe(20_000)
  })

  it('单条时不累积任何额外成本', async () => {
    await submit(['just one'])
    expect(capturedArgs[0]!.extraOffloadTokens).toBe(0)
  })
})
