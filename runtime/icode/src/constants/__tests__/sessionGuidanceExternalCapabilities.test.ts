import { describe, expect, it } from 'bun:test'
import { getSessionSpecificGuidanceSection } from '../prompts.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from '../../tools/ExternalCapabilitySearchTool/constants.js'

describe('Session-specific guidance 的外部能力发现 bullet', () => {
  const section = (tools: string[]) =>
    getSessionSpecificGuidanceSection(new Set(tools), []) ?? ''

  it('工具可见时生成私有外部能力路由规则', () => {
    const guidance = section([EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME])

    expect(guidance).toContain(EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME)
    expect(guidance).toContain('authenticated or private external system')
    expect(guidance).toContain('sign-in')
    expect(guidance).toContain('organization authorization')
    expect(guidance).toContain('enterprise intranet')
    expect(guidance).toContain('before Bash, WebFetch, or browser tools')
    expect(guidance).toContain('toolSearchQuery')
    expect(guidance).toContain('specialized capability')
    expect(guidance).toContain('background job')
    expect(guidance).toContain('fork')
    expect(guidance).toContain('does not own the main-session IntegrationTool')
    expect(guidance).toContain('public web')
    expect(guidance).toContain('local code')
    expect(guidance).toContain('provider product name')
    expect(guidance).toContain('action-category keywords in capability')
    expect(guidance).toContain('classify the requested operation with access')
    expect(guidance).toContain('one evidence-based correction')
    expect(guidance).toContain('Do not append suffixes or enumerate synonyms')
    expect(guidance).toContain('remains incomplete')
    expect(guidance).toContain('does not prove that the user lacks permission')
  })

  it('工具不可见时整条 guidance 消失', () => {
    expect(section(['Read', 'WebFetch'])).not.toContain(
      EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME,
    )
  })
})
