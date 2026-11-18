import { describe, expect, test } from 'bun:test'
import { ensureBootstrapMacro } from '../../../bootstrapMacro.js'
import { getAnthropicClient } from '../../api/client.js'

ensureBootstrapMacro()

describe('llm tunnel wiring', () => {
  test('LOOM_LLM_TUNNEL_ENDPOINT 未设置时，fetchOverride 原样生效（隧道零介入）', async () => {
    delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
    process.env.LOOM_API_API_KEY = 'test-key' // 满足 getAnthropicClient 的 key 解析路径，避免测试环境走 OAuth
    const calls: string[] = []
    const client = await getAnthropicClient({
      maxRetries: 0,
      fetchOverride: async (input: any) => {
        calls.push(String(input instanceof Request ? input.url : input))
        return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    await client.beta.messages.create({ model: 'x', max_tokens: 1, messages: [{ role: 'user', content: 'hi' }] })
    expect(calls.length).toBe(1)
    expect(calls[0]).toContain('/v1/messages')
  })
})
