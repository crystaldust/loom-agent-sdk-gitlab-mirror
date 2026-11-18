import { describe, expect, it } from 'bun:test'

import { formatReplacementValue } from './useTypeahead.js'

// 守护 TUI 文件补全插入格式与内核 extractAtMentionedFiles \" 转义语法的对齐
// （MR !379 review 反馈；webview 侧对位是 formatFileRef.test.ts）。
describe('formatReplacementValue @ 引用引号形态', () => {
  it('含引号文件名转义为 \\" 插入', () => {
    expect(
      formatReplacementValue({
        displayText: 'foo "bar".md',
        mode: 'file',
        hasAtPrefix: true,
        needsQuotes: true,
        isComplete: true,
      }),
    ).toBe('@"foo \\"bar\\".md" ')
  })

  it('bash 形态维持原样不做 @ 转义', () => {
    expect(
      formatReplacementValue({
        displayText: 'my file.md',
        mode: 'bash',
        hasAtPrefix: false,
        needsQuotes: true,
        isComplete: true,
      }),
    ).toBe('"my file.md" ')
  })
})
