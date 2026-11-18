import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import * as autoCompactModule from '../services/compact/autoCompact.js'
import * as tokensModule from './tokens.js'
import * as toolResultStorageModule from './toolResultStorage.js'
import {
  applyOversizedUserInputOffload,
  estimatePastedImageTokens,
} from './userInputOffload.js'

// 拦截点本体的**算法**用例：非文本块计价、块顺序、批次累积。
//
// ⚠️ 这个文件手工构造 result 形状，因此**只测算法、不测「目标选对没选对」**——后者
// 曾经两次被手工 fixture 放过（fixture 造的形状生产上不存在），已改由
// `userInputOffload.realShape.test.ts` 驱动真实 processUserInput 钉住。改这里的
// helper 时别顺手把目标选取也搬回来测。
let sessionDir: string
let mockWindow = 1_000_000
let mockUsed = 0

const spies = [
  spyOn(toolResultStorageModule, 'getSessionDir').mockImplementation(
    (() => sessionDir) as never,
  ),
  spyOn(autoCompactModule, 'getEffectiveContextWindowSize').mockImplementation(
    (() => mockWindow) as never,
  ),
  spyOn(tokensModule, 'tokenCountWithEstimation').mockImplementation(
    (() => mockUsed) as never,
  ),
]

afterAll(() => {
  spies.forEach(s => s.mockRestore())
})

beforeEach(async () => {
  sessionDir = await mkdtemp(join(tmpdir(), 'offload-ip-'))
  mockWindow = 1_000_000
  mockUsed = 0
})

const HUGE = 'H'.repeat(200_000)

// 生产侧的 offloadTarget 由 processUserInputBase 指认（见 processUserInput.ts）。
// 这里只造出「拦截点拿到的那一条」，不模拟整个 result。
function userMessageResult(content: unknown) {
  const target = { type: 'user', message: { content } }
  return { offloadTarget: target, messages: [target] }
}

function textOf(result: { messages: Array<{ message?: { content?: unknown } }> }): string {
  return JSON.stringify(result.messages[0]?.message?.content ?? '')
}

describe('applyOversizedUserInputOffload（下游单点拦截）', () => {
  it('把超阈值正文换成预览 + 引用块', async () => {
    const result = userMessageResult(HUGE)
    await applyOversizedUserInputOffload(result, { model: 'm', messages: [] })
    expect(textOf(result)).toContain('persisted-output')
    expect(textOf(result).length).toBeLessThan(20_000)
  })

  it('普通长度正文原样不动', async () => {
    const result = userMessageResult('just a question')
    await applyOversizedUserInputOffload(result, { model: 'm', messages: [] })
    expect(result.messages[0]!.message!.content).toBe('just a question')
  })

  // 图片计价：新架构下图片已经是消息里的真实 content block，不用再去数
  // cmd.pastedContents，也就不会漏掉 document（PDF）或数组形态的 prompt。
  it('按消息里的真实非文本块计价，图片能把判定推过阈值', async () => {
    // 剩余 62,500 token，预算 25,000
    mockWindow = 62_500
    const text = 'r'.repeat(40_000) // 10,000 token，单独不触发

    const withoutImages = userMessageResult([{ type: 'text', text }])
    await applyOversizedUserInputOffload(withoutImages, { model: 'm', messages: [] })
    expect(textOf(withoutImages)).not.toContain('persisted-output')

    const withImages = userMessageResult([
      { type: 'text', text },
      ...Array.from({ length: 8 }, () => ({
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data: 'x' },
      })),
    ])
    await applyOversizedUserInputOffload(withImages, { model: 'm', messages: [] })
    // 8 × 2000 = 16,000，合计 26,000 > 25,000
    expect(textOf(withImages)).toContain('persisted-output')
  })

  it('PDF（document block）同样计价，不只认 image', async () => {
    mockWindow = 62_500
    const text = 'r'.repeat(40_000)
    const withPdfs = userMessageResult([
      { type: 'text', text },
      ...Array.from({ length: 8 }, () => ({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: 'x' },
      })),
    ])
    await applyOversizedUserInputOffload(withPdfs, { model: 'm', messages: [] })
    expect(textOf(withPdfs)).toContain('persisted-output')
  })

  it('替换时保留非文本块与它们的相对顺序', async () => {
    const result = userMessageResult([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } },
      { type: 'text', text: HUGE },
    ])
    await applyOversizedUserInputOffload(result, { model: 'm', messages: [] })
    const blocks = result.messages[0]!.message!.content as Array<{ type: string }>
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!.type).toBe('image')
    expect(blocks[1]!.type).toBe('text')
  })

  // 批次累积：编排层（handlePromptSubmit）算出的成本要真的参与判定
  it('extraTokens 参与判定，能把本来不触发的输入推过阈值', async () => {
    mockWindow = 62_500 // 预算 25,000
    const text = 'r'.repeat(40_000) // 10,000 token

    const alone = userMessageResult(text)
    await applyOversizedUserInputOffload(alone, { model: 'm', messages: [] })
    expect(textOf(alone)).not.toContain('persisted-output')

    const withBatch = userMessageResult(text)
    await applyOversizedUserInputOffload(withBatch, {
      model: 'm',
      messages: [],
      extraTokens: 20_000,
    })
    expect(textOf(withBatch)).toContain('persisted-output')
  })
})

// TUI 批次累积用的粘贴图片计价。与 estimateNonTextBlockTokens 同源：只数**有效图片**。
// 数条目数会把两类东西算错——粘贴文本（已被 expandPastedTextRefs 内联进命令正文，重复
// 计价）和 0 字节空图（下游一个 block 都不产生）。两个偏差都是高估，会让后续命令被误判
// 成要落盘、凭空多一次 Read 往返。
describe('estimatePastedImageTokens', () => {
  const img = (id: number, content = 'x'.repeat(100)) => ({
    id,
    type: 'image' as const,
    content,
    mediaType: 'image/png' as const,
  })
  const txt = (id: number) => ({
    id,
    type: 'text' as const,
    content: 'y'.repeat(50_000),
  })

  it('只数有效图片，粘贴文本不计', () => {
    expect(
      estimatePastedImageTokens({ 1: img(1), 2: txt(2), 3: txt(3) }),
    ).toBe(2_000)
  })

  it('多张图片按张数累加', () => {
    expect(estimatePastedImageTokens({ 1: img(1), 2: img(2) })).toBe(4_000)
  })

  it('空内容的图片不计（下游一个 block 都不产生）', () => {
    expect(estimatePastedImageTokens({ 1: img(1, ''), 2: img(2) })).toBe(2_000)
  })

  it('undefined / 空记录得 0', () => {
    expect(estimatePastedImageTokens(undefined)).toBe(0)
    expect(estimatePastedImageTokens({})).toBe(0)
  })
})
