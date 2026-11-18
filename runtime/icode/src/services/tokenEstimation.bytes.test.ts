import { describe, expect, it } from 'bun:test'
import {
  roughTokenCountEstimation,
  roughTokenCountEstimationForFileType,
} from './tokenEstimation.js'

// roughTokenCountEstimation 的除数名为 **bytes**PerToken，被除数就必须是字节数。
// 长期以来用的是 content.length（UTF-16 code unit 数）：ASCII 下两者相等，中文
// 1 字符 = 3 字节，于是中文内容被低估约 3 倍。低估会顺着调用面扩散——
// tokenCountWithEstimation 的 fallback、autocompact 触发时机、ContextMeter 读数、
// 超大用户输入的相对阈值预算、FileReadTool 的 token 闸全都建在它上面。
// Loom 是中文产品，这是系统性偏差而非边角情况。
describe('roughTokenCountEstimation 按 UTF-8 字节', () => {
  it('ASCII 的估算完全不变（长度即字节数）', () => {
    expect(roughTokenCountEstimation('x'.repeat(40_000))).toBe(10_000)
    expect(roughTokenCountEstimation('')).toBe(0)
  })

  it('中文按 3 字节/字算，不再低估 3 倍', () => {
    // 10,000 中文字符 = 30,000 字节 → 7,500 token；按字符算只有 2,500
    expect(roughTokenCountEstimation('配'.repeat(10_000))).toBe(7_500)
  })

  it('emoji（4 字节 / 2 code unit）也按字节算', () => {
    // 1,000 个 emoji = 4,000 字节 → 1,000 token；按 code unit 算是 500
    expect(roughTokenCountEstimation('😀'.repeat(1_000))).toBe(1_000)
  })

  it('自定义 bytesPerToken 仍按字节除', () => {
    // json 口径是 2 字节/token
    expect(roughTokenCountEstimation('配'.repeat(1_000), 2)).toBe(1_500)
  })

  // FileReadTool 的 token 闸走 ForFileType，落盘产物读回同样受这条影响：
  // 90,000 中文字符（270,000 字节）此前被估成 22,500 token 全量读回，
  // 真实约 67,500——落盘省下的上下文在读回时以更差的方式还回去。
  it('ForFileType 同样按字节，读回路径不再低估中文', () => {
    expect(roughTokenCountEstimationForFileType('配'.repeat(90_000), 'txt')).toBe(
      67_500,
    )
    // json 口径 2 字节/token
    expect(roughTokenCountEstimationForFileType('配'.repeat(1_000), 'json')).toBe(
      1_500,
    )
  })
})
