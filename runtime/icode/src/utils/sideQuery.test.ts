import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import {
  _resetForTesting as resetAnalyticsForTesting,
  attachAnalyticsSink,
} from '../services/analytics/index.js'
import { sideQuery } from './sideQuery.js'

ensureBootstrapMacro()

const ENV_KEYS = [
  'LOOM_API_API_KEY',
  'LOOM_API_BASE_URL',
  'LOOM_OAUTH_TOKEN',
  'LOOM_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'LOOM_USE_BEDROCK',
  'LOOM_USE_VERTEX',
  'LOOM_USE_FOUNDRY',
  'USER_TYPE',
  'USE_STAGING_OAUTH',
] as const
const originalEnv = Object.fromEntries(
  ENV_KEYS.map(k => [k, process.env[k]]),
) as Record<(typeof ENV_KEYS)[number], string | undefined>

const logEvents: Array<{ name: string; payload: Record<string, unknown> }> = []
let server: ReturnType<typeof Bun.serve> | undefined

function restoreEnv(): void {
  for (const k of ENV_KEYS) {
    const original = originalEnv[k]
    if (original === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = original
    }
  }
}

describe('sideQuery usage normalization', () => {
  beforeEach(() => {
    restoreEnv()
    logEvents.length = 0
    resetAnalyticsForTesting()
    attachAnalyticsSink({
      logEvent: (name, payload) => {
        logEvents.push({ name, payload })
      },
      logEventAsync: async (name, payload) => {
        logEvents.push({ name, payload })
      },
    })

    server = Bun.serve({
      port: 0,
      fetch: async () =>
        Response.json({
          id: 'msg_without_usage',
          type: 'message',
          role: 'assistant',
          model: 'test-model',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
        }),
    })

    process.env.LOOM_API_API_KEY = 'test-api-key'
    process.env.LOOM_API_BASE_URL = server.url.origin
    delete process.env.LOOM_OAUTH_TOKEN
    delete process.env.LOOM_OAUTH_TOKEN_FILE_DESCRIPTOR
    delete process.env.LOOM_USE_BEDROCK
    delete process.env.LOOM_USE_VERTEX
    delete process.env.LOOM_USE_FOUNDRY
    delete process.env.USER_TYPE
    delete process.env.USE_STAGING_OAUTH
  })

  afterEach(() => {
    server?.stop(true)
    server = undefined
    resetAnalyticsForTesting()
    restoreEnv()
  })

  test('returns zero usage when API response omits usage', async () => {
    const response = await sideQuery({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hello' }],
      querySource: 'auto_mode',
    })

    expect(response.usage).toMatchObject({
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    })
    expect(logEvents).toContainEqual(
      expect.objectContaining({
        name: 'tengu_api_success',
        payload: expect.objectContaining({
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          uncachedInputTokens: 0,
        }),
      }),
    )
  })
})
