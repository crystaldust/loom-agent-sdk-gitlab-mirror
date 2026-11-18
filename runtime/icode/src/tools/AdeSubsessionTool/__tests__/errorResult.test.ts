import { describe, expect, it } from 'bun:test'
import { AdeSubsessionTool } from '../AdeSubsessionTool.js'
import { AskKnowledgeBaseTool } from '../../AskKnowledgeBaseTool/AskKnowledgeBaseTool.js'

describe('remote tool result error semantics', () => {
  it('marks cancelled subsessions as failed without losing partial content', () => {
    const output = { content: 'partial result', truncated: false, error: { code: 'cancelled' as const, message: 'cancelled', retryable: false } }
    const result = AdeSubsessionTool.mapToolResultToToolResultBlockParam(output, 'T')
    expect(result.is_error).toBe(true)
    expect(JSON.parse(String(result.content)).content).toBe('partial result')
  })

  it('marks cancelled knowledge retrieval as failed', () => {
    const result = AskKnowledgeBaseTool.mapToolResultToToolResultBlockParam({
      query: 'Q', content: '', truncated: false,
      error: { code: 'cancelled', message: 'cancelled', retryable: false },
    }, 'T')
    expect(result.is_error).toBe(true)
  })

  it('keeps normal subsession and knowledge results successful', () => {
    expect(AdeSubsessionTool.mapToolResultToToolResultBlockParam({ content: 'ok', truncated: false }, 'T').is_error).not.toBe(true)
    expect(AskKnowledgeBaseTool.mapToolResultToToolResultBlockParam({ query: 'Q', content: 'ok', truncated: false }, 'T').is_error).not.toBe(true)
  })
})
