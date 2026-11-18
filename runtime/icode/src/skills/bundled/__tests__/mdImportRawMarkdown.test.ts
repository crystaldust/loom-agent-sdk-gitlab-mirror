import { describe, expect, test } from 'bun:test'
import { SKILL_PROMPT, SKILL_FILES as LOOM_API_FILES } from '../claudeApiContent.js'
import { SKILL_MD, SKILL_FILES as VERIFY_FILES } from '../verifyContent.js'
import { SKILL_FILES as CREATE_SKILL_FILES } from '../createUserSkill.js'

// LOOM 守护（CLAUDE.md「bundled skill 导入 .md 必须带 with { type: 'text' }」红线）：
// 漏写 attribute 时 Bun 默认 .md loader 会把 markdown 渲染成 HTML（标题→<h1>、代码块→
// <pre><code>、frontmatter --- → <hr>），技能喂给模型的就成了 HTML，且下游 buildPrompt 的
// `## xxx` indexOf / parseFrontmatter 全失效——纯运行时静默降级，无编译/类型拦截，属
// 「发版后才暴露」。本测试导入经 `with { type: 'text' }` 加载的全部 bundled 内容，断言它们
// 是 raw markdown 而非被渲染的 HTML。新增带 reference 的 bundled skill 时此守护一并覆盖。

// HTML 降级特征签名：markdown 被 Bun .md loader 渲染后必然出现这些块级标签
const HTML_DEGRADE_SIGNATURES = [/<h[1-6][\s>]/i, /<pre><code/i, /<\/p>/i, /<hr\s*\/?>/i]

function assertRawMarkdown(label: string, content: string): void {
  expect(typeof content, `${label} 应为字符串`).toBe('string')
  expect(content.length, `${label} 不应为空`).toBeGreaterThan(0)
  for (const sig of HTML_DEGRADE_SIGNATURES) {
    expect(
      sig.test(content),
      `${label} 含 HTML 降级特征 ${sig} —— 该 .md 导入很可能漏写 with { type: 'text' }`,
    ).toBe(false)
  }
}

describe('bundled skill .md 导入是 raw markdown（非 Bun HTML 渲染）', () => {
  test('claude-api SKILL_PROMPT 是 raw markdown', () => {
    assertRawMarkdown('claudeApiContent.SKILL_PROMPT', SKILL_PROMPT)
    // 正向锚点：raw 的 SKILL.md 以 markdown 标题开头，渲染成 HTML 后会变 <h1>
    expect(SKILL_PROMPT.includes('# ') || SKILL_PROMPT.startsWith('---')).toBe(true)
  })

  test('claude-api 全部 reference .md 文件是 raw markdown', () => {
    const entries = Object.entries(LOOM_API_FILES)
    expect(entries.length).toBeGreaterThan(0)
    for (const [name, content] of entries) {
      assertRawMarkdown(`claude-api/${name}`, content)
    }
  })

  test('verify SKILL_MD 与 reference .md 文件是 raw markdown', () => {
    assertRawMarkdown('verifyContent.SKILL_MD', SKILL_MD)
    for (const [name, content] of Object.entries(VERIFY_FILES)) {
      assertRawMarkdown(`verify/${name}`, content)
    }
  })

  test('create-user-skill reference .md 文件是 raw markdown', () => {
    const entries = Object.entries(CREATE_SKILL_FILES)
    expect(entries.length).toBeGreaterThan(0)
    for (const [name, content] of entries) {
      assertRawMarkdown(`create-user-skill/${name}`, content)
    }
  })
})
