/** 服务端现有知识库技能；客户端用搜索提示限定意图，不代表远端执行层只读。 */
export const KNOWLEDGE_MANAGEMENT_SKILL_NAME = 'knowledge-management'

export interface SkillResourceLink {
  type: 'resource_link'
  name: string
  uri: string
  _meta: { sourceType: 'skill' }
}

/** skill resource_link 构造 SSOT（内核侧）：ACP v2 baseline ContentBlock，出站不需能力协商。
 *  字段与 codec 侧 buildSkillResourceLink 靠 wire-contract fixture（prompt-skill.json）钉等价，
 *  改任一侧字段必须同步另一侧 + fixture。 */
export function buildSkillResourceLink(name: string): SkillResourceLink {
  return { type: 'resource_link', name, uri: `skill:${name}`, _meta: { sourceType: 'skill' } }
}
