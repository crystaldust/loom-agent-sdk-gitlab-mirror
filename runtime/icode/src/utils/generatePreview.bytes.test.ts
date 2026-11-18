import { describe, expect, it } from 'bun:test'
import {
  generatePreview,
  PREVIEW_SIZE_BYTES,
} from './toolResultStorage.js'

// `generatePreview(content, maxBytes)` 的参数名与常量名（PREVIEW_SIZE_BYTES）都说字节，
// 实现却按 `content.length`（UTF-16 code unit）判和切——中文预览因此占约 3 倍于设计意图
// 的字节，四个调用点（tool result 落盘、Bash、PowerShell、超大用户输入）全中。
//
// 折算收进函数内部而不是让调用点各自折算：超大用户输入那条路径曾经在调用点自己算了一遍，
// 另外三处仍直传常量——「每个调用点各修一遍」正是这类缺陷会漏的形态。
describe('generatePreview 按 UTF-8 字节预算', () => {
  it('中文预览不超过字节预算', () => {
    const { preview, hasMore } = generatePreview(
      '配'.repeat(60_000),
      PREVIEW_SIZE_BYTES,
    )
    expect(hasMore).toBe(true)
    expect(Buffer.byteLength(preview, 'utf8')).toBeLessThanOrEqual(
      PREVIEW_SIZE_BYTES,
    )
    // 旧实现按 code unit 切，会给出 2,000 个中文字符 = 6,000 字节
    expect(preview.length).toBeLessThan(1_000)
  })

  it('ASCII 行为不变（长度即字节数）', () => {
    const { preview, hasMore } = generatePreview(
      'a'.repeat(60_000),
      PREVIEW_SIZE_BYTES,
    )
    expect(hasMore).toBe(true)
    expect(preview.length).toBe(PREVIEW_SIZE_BYTES)
  })

  it('内容本身不超预算时原样返回、hasMore=false（按字节判，不按字符）', () => {
    // 700 个中文 = 2,100 字节 > 2,000，必须判成要截断；按字符判会误判成不用截
    expect(generatePreview('配'.repeat(700), PREVIEW_SIZE_BYTES).hasMore).toBe(
      true,
    )
    // 600 个中文 = 1,800 字节 < 2,000
    const small = generatePreview('配'.repeat(600), PREVIEW_SIZE_BYTES)
    expect(small.hasMore).toBe(false)
    expect(small.preview).toBe('配'.repeat(600))
  })

  it('切点落在 code point 边界，UTF-8 往返不产生 U+FFFD', () => {
    const { preview } = generatePreview('🀄'.repeat(5_000), PREVIEW_SIZE_BYTES)
    expect(Buffer.from(preview, 'utf8').toString('utf8')).toBe(preview)
    expect(preview).not.toContain('�')
  })
})
