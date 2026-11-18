import { describe, expect, it } from 'bun:test'
import { KeybindingsSchema } from '../keybindings/schema.js'
import { generateKeybindingsTemplate } from '../keybindings/template.js'
import { LOOM_GUIDE_AGENT } from '../tools/AgentTool/built-in/claudeCodeGuideAgent.js'
import { getValidationTip } from '../utils/settings/validationTips.js'

describe('product guidance sources', () => {
  it.each([
    {
      path: 'permissions.defaultMode',
      code: 'invalid_value',
      docLink: 'https://loom.aicoda.tech/loom/docs/capabilities/permissions/modes.html',
    },
    {
      path: 'hooks.PreToolUse',
      code: 'invalid_type',
      docLink: 'https://loom.aicoda.tech/loom/docs/capabilities/hooks/',
    },
  ])('uses the published topic for $path validation advice', ({ path, code, docLink }) => {
    const tip = getValidationTip({ path, code })
    expect(tip?.suggestion).toBeTruthy()
    expect(tip?.docLink).toBe(docLink)
    expect(tip?.docLink).not.toMatch(/claude\.com|#working-directories|#permission-modes/)
  })

  it('does not invent documentation for unsupported kernel fields', () => {
    const tip = getValidationTip({ path: 'unknownSetting', code: 'unrecognized_keys' })
    expect(tip?.suggestion).toBeTruthy()
    expect(tip?.docLink).toBeUndefined()
  })

  it('generates valid terminal bindings without advertising unrelated documentation', () => {
    const config = JSON.parse(generateKeybindingsTemplate())
    expect(KeybindingsSchema().safeParse(config).success).toBe(true)
    expect(config.bindings.length).toBeGreaterThan(0)
    expect(config.$schema).toBe('https://www.schemastore.org/claude-code-keybindings.json')
    expect(config.$docs).toBeUndefined()
  })

  it('builds the guide from product sources while preserving actual session capabilities', () => {
    const prompt = LOOM_GUIDE_AGENT.getSystemPrompt({
      toolUseContext: {
        options: {
          commands: [{ type: 'prompt', name: 'project-check', description: 'Check this project' }],
          agentDefinitions: { activeAgents: [] },
          mcpClients: [{ name: 'test-tools' }],
        },
      },
    } as Parameters<typeof LOOM_GUIDE_AGENT.getSystemPrompt>[0])
    expect(prompt).toContain('https://loom.aicoda.tech/loom/docs/')
    expect(prompt).not.toMatch(/code\.claude\.com|platform\.claude\.com/)
    expect(prompt).toContain('project-check')
    expect(prompt).toContain('test-tools')
    expect(prompt).toContain('host')
    expect(prompt).toContain('provider')
    expect(prompt).toContain('explain what is unverified')
    expect(prompt).not.toMatch(/cannot find an answer[^\n]*say it is not available/)
  })
})
