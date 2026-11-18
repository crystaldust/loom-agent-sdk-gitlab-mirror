import { describe, expect, it } from 'bun:test'
import { buildEffectiveSystemPrompt } from './systemPrompt.js'
import type { ToolUseContext } from '../Tool.js'

const toolUseContext = { options: {} } as Pick<ToolUseContext, 'options'>

describe('buildEffectiveSystemPrompt identity priority', () => {
  it('places identity after the default and caller append prompts', () => {
    const result = buildEffectiveSystemPrompt({
      mainThreadAgentDefinition: undefined,
      toolUseContext,
      customSystemPrompt: undefined,
      defaultSystemPrompt: ['DEFAULT'],
      appendSystemPrompt: 'USER_APPEND',
      identitySystemPrompt: 'LOOM_ID',
    })

    expect(result).toEqual(['DEFAULT', 'USER_APPEND', 'LOOM_ID'])
  })

  it('keeps identity when override replaces the business prompt', () => {
    const result = buildEffectiveSystemPrompt({
      mainThreadAgentDefinition: undefined,
      toolUseContext,
      customSystemPrompt: undefined,
      defaultSystemPrompt: ['DEFAULT'],
      appendSystemPrompt: 'USER_APPEND',
      overrideSystemPrompt: 'OVERRIDE',
      identitySystemPrompt: 'LOOM_ID',
    })

    expect(result).toEqual(['OVERRIDE', 'LOOM_ID'])
  })
})
