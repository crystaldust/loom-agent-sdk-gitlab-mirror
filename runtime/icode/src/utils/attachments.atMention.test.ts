import { describe, expect, it } from 'bun:test'

import { extractAtMentionedFiles } from './attachments.js'

/**
 * 守护 @ 引用引号形态的转义支持（2026-07-03，MR !379 review 反馈）：
 * 文件名同时含 `"` 与空格时，裸形态被内核按空白截断（@foo "bar".md → 只解析出 foo），
 * 旧引号形态 [^"]+ 又在首个 `"` 截断——两种形态都表达不了。引号形态支持 \" 转义补齐；
 * 反斜杠后不是 `"` 时保持字面量，legacy 手输 Windows 路径解析不变。
 */
describe('extractAtMentionedFiles 引号形态转义', () => {
  it('解析含转义引号的路径（文件名带 " 且带空格）', () => {
    expect(extractAtMentionedFiles('翻译 @"foo \\"bar\\".md" 一下')).toEqual([
      'foo "bar".md',
    ])
  })

  it('文件名以引号结尾也可表达', () => {
    expect(extractAtMentionedFiles('@"a b\\"" ok')).toEqual(['a b"'])
  })

  it('legacy：Windows 反斜杠路径不受转义规则影响', () => {
    expect(extractAtMentionedFiles('看 @"C:\\Users\\me\\my file.txt"')).toEqual([
      'C:\\Users\\me\\my file.txt',
    ])
  })

  it('legacy：尾随反斜杠的引号引用仍按旧语义解析（回溯到字面反斜杠）', () => {
    expect(extractAtMentionedFiles('目录 @"C:\\repos\\"')).toEqual(['C:\\repos\\'])
  })

  it('同一行多个引号引用互不吞并', () => {
    expect(extractAtMentionedFiles('@"a b.md" 和 @"c d.md"')).toEqual([
      'a b.md',
      'c d.md',
    ])
  })

  it('agent 提及仍被跳过', () => {
    expect(extractAtMentionedFiles('@"code-reviewer (agent)" 看看')).toEqual([])
  })

  it('中文文件名引号形态（babbea3a 场景）', () => {
    expect(extractAtMentionedFiles('@"【日语】news.md" 翻译成中文')).toEqual([
      '【日语】news.md',
    ])
  })

  it('裸形态仍按空白截断（既有语义不变）', () => {
    expect(extractAtMentionedFiles('foo bar @baz.md moo')).toEqual(['baz.md'])
  })
})
