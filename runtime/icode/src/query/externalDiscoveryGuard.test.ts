import { describe, expect, it } from 'bun:test'
import type { ToolUseBlock } from '@anthropic-ai/sdk/resources/index.mjs'
import { ExternalDiscoveryGuard } from './externalDiscoveryGuard.js'
import { createUserMessage } from '../utils/messages.js'
import { fakeExternalTool } from '../tools/ExternalCapabilitySearchTool/testHelpers.js'

const call: ToolUseBlock = { type: 'tool_use', id: 'search', name: 'external_capability_search', input: {} }
const empty = JSON.stringify({ matches: [], reason: 'unsupported_write', guidance: 'optional new field' })
function result(content: string, id = 'search', isError = false) {
  return createUserMessage({ content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] })
}

describe('external discovery result boundaries', () => {
  it.each(['description', 'access'])('recognizes same-name MCP %s changes without a definition key', async field => {
    const original = fakeExternalTool({ name: 'mcp__travel__policy', source: 'mcp',
      mcpInfo: { serverName: 'travel', toolName: 'policy' }, description: '旧能力描述' })
    const guard = new ExternalDiscoveryGuard([original])
    for (let i = 0; i < 3; i++) await guard.recordBatch([call], [result(empty)])
    const updated = field === 'description'
      ? { ...original, prompt: async () => '配置差旅制度' }
      : { ...original, isReadOnly: () => false }
    await guard.refreshTools([updated])
    expect(guard.shouldStop).toBe(false)
  })

  it.each([
    [result('{}')], [result('null')], [result('invalid json')],
    [result(JSON.stringify({ matches: [], reason: 'dedicated_match' }))],
    [result(empty, 'another-call')], [result(empty, 'search', true)],
    [result(empty), result(empty)], [],
  ])('does not misclassify an invalid, duplicate, missing or error result as an empty search', async (...messages) => {
    const guard = new ExternalDiscoveryGuard([])
    await guard.recordBatch([call], [result(empty)])
    await guard.recordBatch([call], [result(empty)])
    await guard.recordBatch([call], messages)
    expect(guard.shouldStop).toBe(false)
    await guard.recordBatch([call], [result(empty)])
    expect(guard.shouldStop).toBe(false)
  })

  it('resets on a same-name definition revision, not a different array order', async () => {
    const first = { ...fakeExternalTool({ name: 'first', source: 'integration' }), definitionCacheKey: 'first:v1' }
    const second = fakeExternalTool({ name: 'second', source: 'integration' })
    const guard = new ExternalDiscoveryGuard([first, second])
    await guard.recordBatch([call], [result(empty)])
    await guard.recordBatch([call], [result(empty)])
    await guard.refreshTools([second, first])
    await guard.recordBatch([call], [result(empty)])
    expect(guard.shouldStop).toBe(true)
    await guard.refreshTools([{ ...first, definitionCacheKey: 'first:v2' }, second])
    expect(guard.shouldStop).toBe(false)
  })
})
