import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { LlmTunnelUnavailable, type LlmTunnelProvider } from '../tunnelClient.js'
import { wrapFetchWithLlmTunnel } from '../tunnelFetch.js'
import { resetSharedLlmTunnelPoolForTest } from '../tunnelPool.js'

const envKeys = [
  'LOOM_LLM_TUNNEL_REQUIRED', 'LOOM_LLM_TUNNEL_FALLBACK',
  'LOOM_LLM_TUNNEL_ENDPOINT', 'LOOM_LLM_TUNNEL_DISABLE',
  'LOOM_REQUIRE_AUTO_MODEL_ROUTING', 'LOOM_API_CUSTOM_HEADERS', 'LOOM_WORKSPACE_ID',
]
const saved = new Map(envKeys.map(key => [key, process.env[key]]))
let httpCalls = 0
const httpFetch = async () => {
  httpCalls++
  return new Response('legacy SSE')
}
const url = 'https://loom.example/loom/ade/9/worker/api/cline/openai_compatible/v1/messages?beta=true'
const request = (stream = false) => ({
  method: 'POST',
  body: JSON.stringify({ model: 'ade-model', max_tokens: 16, stream, messages: [{ role: 'user', content: 'hi' }] }),
})
function provider(overrides: Partial<LlmTunnelProvider> = {}): LlmTunnelProvider {
  return {
    available: async () => true,
    cacheControlSupported: () => false,
    multimodalSupported: () => 'unknown',
    complete: async (_body, opts) => {
      opts.onChunk?.({ id: 'c1', model: 'ade-model', choices: [{ index: 0, delta: { role: 'assistant', content: 'ACP OK' }, finish_reason: null }] })
      opts.onChunk?.({ id: 'c1', model: 'ade-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 2 } })
      return { stopReason: 'end_turn' }
    },
    ...overrides,
  }
}

beforeEach(() => {
  httpCalls = 0
  process.env.LOOM_LLM_TUNNEL_REQUIRED = '1'
  // 旧开关不能恢复 HTTP，即使显式打开 fallback。
  process.env.LOOM_LLM_TUNNEL_FALLBACK = '1'
  delete process.env.LOOM_LLM_TUNNEL_DISABLE
  delete process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING
  process.env.LOOM_LLM_TUNNEL_ENDPOINT = 'wss://loom.example/acp'
  process.env.LOOM_API_CUSTOM_HEADERS = 'Authorization: Bearer test-token'
  process.env.LOOM_WORKSPACE_ID = 'workspace-1'
  resetSharedLlmTunnelPoolForTest()
})
afterEach(() => {
  resetSharedLlmTunnelPoolForTest()
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

async function expectBlocked(response: Response): Promise<void> {
  expect(response.status).toBe(400)
  expect(response.headers.get('x-should-retry')).toBe('false')
  expect(await response.json()).toMatchObject({ error: { code: 'llm_tunnel_unavailable' } })
  expect(httpCalls).toBe(0)
}

describe('Loom 宿主要求 ACP，保留但不启用 SSE', () => {
  test.each([false, true])('成功请求 stream=%s 只使用隧道', async stream => {
    let completions = 0
    const client = provider()
    const complete = client.complete
    client.complete = async (body, opts) => {
      completions++
      return complete(body, opts)
    }
    const response = await wrapFetchWithLlmTunnel(httpFetch, () => client)(url, request(stream))
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('ACP OK')
    expect(completions).toBe(1)
    expect(httpCalls).toBe(0)
  })

  test.each(['endpoint', 'disabled', 'auth', 'workspace'])('配置不完整 %s 不回落 HTTP', async missing => {
    if (missing === 'endpoint') delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
    if (missing === 'disabled') process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
    if (missing === 'auth') delete process.env.LOOM_API_CUSTOM_HEADERS
    if (missing === 'workspace') delete process.env.LOOM_WORKSPACE_ID
    await expectBlocked(await wrapFetchWithLlmTunnel(httpFetch)(url, request()))
  })

  test.each([false, true])('能力不可用 stream=%s 不回落 HTTP', async stream => {
    await expectBlocked(await wrapFetchWithLlmTunnel(httpFetch, () => provider({ available: async () => false }))(url, request(stream)))
  })

  test('连接探测抛错不回落 HTTP', async () => {
    await expectBlocked(await wrapFetchWithLlmTunnel(httpFetch, () => provider({ available: async () => { throw new Error('connect failed') } }))(url, request()))
  })

  test.each([false, true])('调用期间隧道不可用 stream=%s 不回落 HTTP', async stream => {
    await expectBlocked(await wrapFetchWithLlmTunnel(httpFetch, () => provider({ complete: async () => { throw new LlmTunnelUnavailable('server lacks LLM method') } }))(url, request(stream)))
  })

  test('无法转换的非 JSON Messages 请求不透传 HTTP', async () => {
    await expectBlocked(await wrapFetchWithLlmTunnel(httpFetch, () => provider())(url, { method: 'POST', body: 'invalid JSON' }))
  })

  test('Auto 路由保留原来的专属错误，仍不回落 HTTP', async () => {
    process.env.LOOM_REQUIRE_AUTO_MODEL_ROUTING = '1'
    process.env.LOOM_LLM_TUNNEL_FALLBACK = '0'
    delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
    const response = await wrapFetchWithLlmTunnel(httpFetch)(url, request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { type: 'model_routing_guard_unavailable' } })
    expect(httpCalls).toBe(0)
  })

  test('未要求 ACP 的独立内核继续保留 SSE 路径', async () => {
    delete process.env.LOOM_LLM_TUNNEL_REQUIRED
    delete process.env.LOOM_LLM_TUNNEL_ENDPOINT
    const response = await wrapFetchWithLlmTunnel(httpFetch)(url, request())
    expect(await response.text()).toBe('legacy SSE')
    expect(httpCalls).toBe(1)
  })

  test('非 Messages HTTP 不受推理策略影响', async () => {
    await wrapFetchWithLlmTunnel(httpFetch)('https://loom.example/v1/models', { method: 'GET' })
    expect(httpCalls).toBe(1)
  })
})
