import { describe, expect, it } from 'bun:test'

import { ensureBootstrapMacro } from './bootstrapMacro.js'
// SSOT 在 utils/userInputOffload.ts：这两个纯函数原先放在 QueryEngine.ts，接第二个
// 拦截点（TUI 的 handlePromptSubmit）时随编排一起挪过去，两处拦截点共用同一份。
import {
  applyOffloadedText,
  estimateNonTextBlockTokens,
  extractPromptText,
} from './utils/userInputOffload.js'
import { NON_TEXT_BLOCK_TOKEN_ESTIMATE } from './constants/toolLimits.js'

// 只测两个纯函数本身，不涉及 offloadOversizedUserInput（那部分判定/落盘逻辑已在
// userInputOffload.*.test.ts 里覆盖）；不用 mock.module——本仓已统一迁移到
// spyOn + afterAll(mockRestore)（进程级污染，见 userInputOffload.threshold.test.ts），
// 这里两个函数是纯函数、不触碰任何具名导出，天然不需要 mock。
ensureBootstrapMacro()

describe('prompt text extraction and replacement', () => {
  it('extracts text from a string prompt', () => {
    expect(extractPromptText('hello')).toBe('hello')
  })

  it('extracts and joins text blocks from an array prompt', () => {
    const prompt = [
      { type: 'text', text: 'part one' },
      {
        type: 'image',
        source: { type: 'base64', data: 'x', media_type: 'image/png' },
      },
      { type: 'text', text: 'part two' },
    ] as any
    expect(extractPromptText(prompt)).toBe('part one\npart two')
  })

  it('replaces a string prompt wholesale', () => {
    expect(applyOffloadedText('original', 'replaced')).toBe('replaced')
  })

  it('replaces only text blocks and keeps images', () => {
    const prompt = [
      { type: 'text', text: 'original' },
      {
        type: 'image',
        source: { type: 'base64', data: 'x', media_type: 'image/png' },
      },
    ] as any
    const out = applyOffloadedText(prompt, 'replaced') as any[]
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ type: 'text', text: 'replaced' })
    expect(out[1].type).toBe('image')
  })

  it('collapses multiple text blocks into one on replacement', () => {
    const prompt = [
      { type: 'text', text: 'a' },
      { type: 'text', text: 'b' },
    ] as any
    const out = applyOffloadedText(prompt, 'replaced') as any[]
    expect(out).toEqual([{ type: 'text', text: 'replaced' }])
  })

  it('preserves image-before-text order (daemon path: appServerTurnRunner.buildPrompt)', () => {
    // buildPrompt 产出 [image..., text]（图片在前是 GUI 多模态约定，宿主侧 `@`
    // 文件引用解析依赖文本块在末尾）。替换正文不能把 text 提到最前面破坏这个顺序。
    const prompt = [
      {
        type: 'image',
        source: { type: 'base64', data: 'x', media_type: 'image/png' },
      },
      { type: 'text', text: 'original' },
    ] as any
    const out = applyOffloadedText(prompt, 'replaced') as any[]
    expect(out).toHaveLength(2)
    expect(out[0].type).toBe('image')
    expect(out[1]).toEqual({ type: 'text', text: 'replaced' })
  })
})

// 非文本块计价必须**按语义收**，不能按「碰到过哪个」枚举：PDF 走 document block
// （source.data 是 base64），tokenEstimation.ts 的 canonical 估值也是把 image 与
// document 同等对待的。只 filter 'image' 时「长文本 + PDF」整条绕过计价。
describe('estimateNonTextBlockTokens', () => {
  it('字符串 prompt 没有非文本块', () => {
    expect(estimateNonTextBlockTokens('hello')).toBe(0)
  })

  it('统计 image', () => {
    const prompt = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } },
      { type: 'text', text: 'hi' },
    ] as never
    expect(estimateNonTextBlockTokens(prompt)).toBe(NON_TEXT_BLOCK_TOKEN_ESTIMATE)
  })

  it('同样统计 document（PDF）', () => {
    const prompt = [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'x' } },
      { type: 'text', text: 'hi' },
    ] as never
    expect(estimateNonTextBlockTokens(prompt)).toBe(NON_TEXT_BLOCK_TOKEN_ESTIMATE)
  })

  it('image 与 document 混合时逐个累加', () => {
    const prompt = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } },
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'x' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } },
      { type: 'text', text: 'hi' },
    ] as never
    expect(estimateNonTextBlockTokens(prompt)).toBe(3 * NON_TEXT_BLOCK_TOKEN_ESTIMATE)
  })

  // 与 tokenEstimation.ts 的 canonical 估值对齐（那里对 image / document 都返回 2000，
  // 注释写明是 conservative estimate to avoid underestimating）。此前这里是 1_600，
  // 比 canonical 还低，而自己的注释却声称「宁可略高也不要略低」。
  it('估值不低于内核 canonical 的 2000', () => {
    expect(NON_TEXT_BLOCK_TOKEN_ESTIMATE).toBeGreaterThanOrEqual(2_000)
  })
})
