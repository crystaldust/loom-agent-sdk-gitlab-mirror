import { describe, expect, it } from 'bun:test'
import { truncateSessionMemoryForCompact } from './prompts.js'

// MAX_SECTION_LENGTH（2000）是 **token** 上限：同文件的 analyzeSectionSizes /
// generateSectionReminders 用 roughTokenCountEstimation（UTF-8 字节口径）去比它。压缩时的
// 分节预算必须同口径，否则中文笔记会出现「提示说这一节 ~6000 token 超了限，压缩时却一个
// 字都没砍」——按字符算的 8,000 预算对中文相当于 24,000 字节 ≈ 6,000 token，超预算 3 倍。
const BUDGET_BYTES = 2000 * 4

// ⚠️ **fixture 必须是生产上真实会出现的分节形状。**
// 模板（DEFAULT_SESSION_MEMORY_TEMPLATE）每个 `#` 分节下的第一行恒是斜体 `_description_`
// 说明行，更新 prompt 反复要求「NEVER modify, delete… the italic _section description_
// lines」。上一版这个文件用的是 `# Worklog\n<正文>`（没有说明行）——生产上不存在的形状，
// 于是把一条只在那种形状下才生效的补丁放了过去。
const DESC = '_Step by step, what was attempted, done? Very terse summary for each step_'

function realSection(body: string): string {
  return `# Worklog\n${DESC}\n${body}`
}

function bodyOf(truncated: string): string {
  return truncated
    .replace('# Worklog\n', '')
    .replace(`${DESC}\n`, '')
    .replace('\n[... section truncated for length ...]', '')
}

describe('truncateSessionMemoryForCompact 按 UTF-8 字节算分节预算', () => {
  it('中文超预算的分节真的被砍', () => {
    const { truncatedContent, wasTruncated } = truncateSessionMemoryForCompact(
      realSection(Array.from({ length: 400 }, () => '配'.repeat(10)).join('\n')),
    )
    expect(wasTruncated).toBe(true)
    expect(Buffer.byteLength(truncatedContent, 'utf8')).toBeLessThan(12_000)
    expect(truncatedContent).toContain('section truncated')
  })

  it('中文未超预算的分节原样保留', () => {
    const content = realSection(
      Array.from({ length: 100 }, () => '配'.repeat(10)).join('\n'),
    )
    const { truncatedContent, wasTruncated } =
      truncateSessionMemoryForCompact(content)
    expect(wasTruncated).toBe(false)
    expect(truncatedContent).toBe(content)
  })

  // 回归闸：整节正文是**一段没硬换行的中文长段落**（Markdown 段落不折行，2,880 字 =
  // 8,640 字节）。只按行边界砍会把它整条丢掉，该节内容归零；而说明行的存在让
  // 「一行都没留下」这类补丁式判据永远不生效——所以砍到剩余预算是无条件的。
  it('说明行 + 中文单长段落：说明行保留，段落被切到剩余预算而不是整条丢掉', () => {
    const { truncatedContent, wasTruncated } = truncateSessionMemoryForCompact(
      realSection('配'.repeat(2_880)),
    )
    expect(wasTruncated).toBe(true)
    expect(truncatedContent).toContain(DESC)
    const body = bodyOf(truncatedContent)
    expect(body.length).toBeGreaterThan(1_000)
    expect(Buffer.byteLength(truncatedContent, 'utf8')).toBeLessThanOrEqual(
      BUDGET_BYTES + Buffer.byteLength('# Worklog\n', 'utf8') + 100,
    )
  })

  it('首行为空行 + 中文长段落同样保住内容', () => {
    const { truncatedContent } = truncateSessionMemoryForCompact(
      `# Worklog\n\n${'配'.repeat(2_880)}`,
    )
    const body = truncatedContent
      .replace('# Worklog\n', '')
      .replace('\n[... section truncated for length ...]', '')
    expect(body.replace(/\n/g, '').length).toBeGreaterThan(1_000)
  })

  it('ASCII 行为不变（长度即字节数）', () => {
    const underBudget = realSection('a'.repeat(BUDGET_BYTES - 200))
    expect(truncateSessionMemoryForCompact(underBudget).wasTruncated).toBe(false)

    const overBudget = realSection(
      Array.from({ length: 200 }, () => 'a'.repeat(100)).join('\n'),
    )
    expect(truncateSessionMemoryForCompact(overBudget).wasTruncated).toBe(true)
  })
})
