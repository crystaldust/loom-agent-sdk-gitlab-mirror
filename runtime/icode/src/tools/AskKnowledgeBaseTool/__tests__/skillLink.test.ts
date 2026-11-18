import { describe, it, expect } from 'bun:test'
import { KNOWLEDGE_MANAGEMENT_SKILL_NAME, buildSkillResourceLink } from '../skillLink.js'

// skill resource_link 构造 SSOT（spec 2026-07-07 §3.1）：内核侧唯一构造入口，
// 其他 callsite 禁止手拼字面量；与 codec 侧 buildSkillResourceLink 靠 wire-contract fixture 钉等价。
describe('buildSkillResourceLink', () => {
  it('知识库技能引用使用服务端现有名称与 URI，不带双斜杠', () => {
    expect(buildSkillResourceLink(KNOWLEDGE_MANAGEMENT_SKILL_NAME)).toEqual({
      type: 'resource_link',
      name: 'knowledge-management',
      uri: 'skill:knowledge-management',
      _meta: { sourceType: 'skill' },
    })
  })

  it('name 与 uri 的 skill 名段保持一致（任意名）', () => {
    const link = buildSkillResourceLink('code-analyst')
    expect(link.name).toBe('code-analyst')
    expect(link.uri).toBe('skill:code-analyst')
  })
})
