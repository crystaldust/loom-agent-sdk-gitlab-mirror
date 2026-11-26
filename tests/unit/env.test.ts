import { describe, expect, it } from 'vitest'
import { buildIsolatedRuntimeEnv, buildMaintenanceRuntimeEnv, normalizeBaseUrl } from '../../src/env.js'
import { ModelConfigSchema } from '../../src/protocol/v1.js'

describe('normalizeBaseUrl', () => {
  it('strips trailing slashes from API root URL', () => {
    expect(normalizeBaseUrl('https://api.deepseek.com/anthropic/')).toBe('https://api.deepseek.com/anthropic')
    expect(normalizeBaseUrl('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080')
  })

  it('rejects URLs containing /v1/messages or invalid protocols', () => {
    expect(() => normalizeBaseUrl('https://api.deepseek.com/anthropic/v1/messages')).toThrow(/\/v1\/messages/)
    expect(() => normalizeBaseUrl('ftp://example.com')).toThrow(/http or https/)
    expect(() => normalizeBaseUrl('not-a-url')).toThrow(/Invalid model.baseUrl/)
  })

  it.each(['?', '#', '?key=value', '#anchor'])('rejects raw query or fragment delimiter %s in both config boundaries', suffix => {
    const baseUrl = `https://example.test/anthropic${suffix}`
    expect(() => normalizeBaseUrl(baseUrl)).toThrow(/query parameters, or a fragment/)
    expect(ModelConfigSchema.safeParse({
      protocol: 'anthropic-messages', baseUrl, model: 'fixture', apiKey: 'fixture-only',
      maxContextTokens: 64000, maxOutputTokens: 8192,
    }).success).toBe(false)
  })

  it('keeps encoded query, fragment, and path separators as path data', () => {
    const encodedPath = 'https://example.test/gateway/a%2Fb%3Fc%23d'
    expect(normalizeBaseUrl(` ${encodedPath}/ `)).toBe(encodedPath)
    expect(ModelConfigSchema.safeParse({
      protocol: 'anthropic-messages', baseUrl: encodedPath, model: 'fixture', apiKey: 'fixture-only',
      maxContextTokens: 64000, maxOutputTokens: 8192,
    }).success).toBe(true)
  })
})

describe('buildIsolatedRuntimeEnv', () => {
  it('removes wrapped short credentials without matching unrelated path substrings', () => {
    const env = buildIsolatedRuntimeEnv({
      runtimeConfigDir: '/tmp/config',
      model: { protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1', model: 'test', apiKey: 'abc', maxContextTokens: 10000, maxOutputTokens: 1000 },
      baseEnv: {
        PATH: '/opt/abc/bin:/usr/bin',
        WIN_PATH: 'C:\\Users\\abc\\bin;D:\\tools',
        USERPROFILE: 'C:\\Users\\abc',
        AUTH_HEADER: 'Bearer abc',
        CONFIG: '{"key":"abc"}',
        ESCAPED_JSON: '{\\"key\\":\\"abc\\"}',
        ESCAPED_HEADER: '-H \\"Authorization: Bearer abc\\"',
        ESCAPED_NEWLINE: 'key: abc\\nnext: 1',
        NON_PATH_BS: 'key=\\abc',
        PADDED: ' abc ',
        DELIMITED: 'abc;other',
      },
    })
    expect(env.PATH).toBe('/opt/abc/bin:/usr/bin')
    expect(env.WIN_PATH).toBe('C:\\Users\\abc\\bin;D:\\tools')
    expect(env.USERPROFILE).toBe('C:\\Users\\abc')
    expect(env.AUTH_HEADER).toBeUndefined()
    expect(env.CONFIG).toBeUndefined()
    expect(env.ESCAPED_JSON).toBeUndefined()
    expect(env.ESCAPED_HEADER).toBeUndefined()
    expect(env.ESCAPED_NEWLINE).toBeUndefined()
    expect(env.NON_PATH_BS).toBeUndefined()
    expect(env.PADDED).toBeUndefined()
    expect(env.DELIMITED).toBeUndefined()
  })
  it('strips host CLAUDE_*/ANTHROPIC_* vars, emits only LOOM_* brand vars, and never puts apiKey in env', () => {
    const env = buildIsolatedRuntimeEnv({
      runtimeConfigDir: '/tmp/sdk-cfg',
      sdkHomeDir: '/tmp/sdk-home',
      ripgrepPath: '/opt/app/rg',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.deepseek.com/anthropic/',
        model: 'deepseek-chat',
        apiKey: 'sk-secret-unit-test-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 45000,
      },
      baseEnv: {
        PATH: '/usr/bin:/bin',
        ANTHROPIC_API_KEY: 'sk-personal-leak',
        ANTHROPIC_AUTH_TOKEN: 'bearer-personal',
        CLAUDECODE: '1',
        LOOM_CONFIG_DIR: '/external/override-should-not-win',
        DEEPSEEK_API_KEY: 'sk-secret-unit-test-key',
        PRODUCT_KEY_ALIAS: 'sk-secret-unit-test-key',
        PRODUCT_AUTH_HEADER: 'Bearer sk-secret-unit-test-key',
        PRODUCT_JSON_CONFIG: '{"key":"sk-secret-unit-test-key"}',
        PRODUCT_PADDED_KEY: ' sk-secret-unit-test-key ',
        CLAUDE_CODE_OAUTH_TOKEN: 'oauth-personal',
        CLAUDE_CONFIG_DIR: '/home/user/.claude',
        LOOM_LLM_TUNNEL_ENDPOINT: 'wss://loom.example/tunnel',
        API_STREAM_TTFB_TIMEOUT_MS: '123',
        BASH_DEFAULT_TIMEOUT_MS: '1',
        BASH_MAX_TIMEOUT_MS: '1',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        MAX_THINKING_TOKENS: '16000',
      },
    })

    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env.LOOM_CONFIG_DIR).toBe('/tmp/sdk-cfg')
    expect(env.LOOM_AGENT_SDK_HOME).toBe('/tmp/sdk-home')
    expect(env.LOOM_RIPGREP_PATH).toBe('/opt/app/rg')
    expect(env.LOOM_APP_SERVER).toBe('1')
    expect(env.LOOM_DIRECT_PROVIDER).toBe('1')
    expect(env.LOOM_LLM_TUNNEL_DISABLE).toBe('1')
    expect(env.LOOM_LLM_TUNNEL_REQUIRED).toBe('')
    expect(env.LOOM_LLM_TUNNEL_ENDPOINT).toBe('')
    expect(env.HTTPS_PROXY).toBeUndefined()
    expect(env.CLAUDECODE).toBeUndefined()
    expect(env.DEEPSEEK_API_KEY).toBeUndefined()
    expect(env.PRODUCT_KEY_ALIAS).toBeUndefined()
    expect(env.PRODUCT_AUTH_HEADER).toBeUndefined()
    expect(env.PRODUCT_JSON_CONFIG).toBeUndefined()
    expect(env.PRODUCT_PADDED_KEY).toBeUndefined()

    // Zero CLAUDE_* or ANTHROPIC_* keys emitted to child env
    const legacyKeys = Object.keys(env).filter(
      (k) => k.startsWith('CLAUDE_') || k.startsWith('ANTHROPIC_'),
    )
    expect(legacyKeys).toEqual([])

    // apiKey must NOT be passed via child env
    const allEnvValues = Object.values(env).join('\n')
    expect(allEnvValues).not.toContain('sk-secret-unit-test-key')
    expect(allEnvValues).not.toContain('sk-personal-leak')

    // All model slots pinned and thinking/background/memory disabled using LOOM_* vars
    expect(env.LOOM_API_BASE_URL).toBe('https://api.deepseek.com/anthropic')
    expect(env.LOOM_API_MODEL).toBe('deepseek-chat')
    expect(env.LOOM_API_SMALL_FAST_MODEL).toBe('deepseek-chat')
    expect(env.LOOM_API_DEFAULT_HAIKU_MODEL).toBe('deepseek-chat')
    expect(env.LOOM_MAX_CONTEXT_TOKENS).toBe('64000')
    expect(env.LOOM_MAX_OUTPUT_TOKENS).toBe('8192')
    expect(env.API_TIMEOUT_MS).toBe('45000')
    expect(env.API_STREAM_TTFB_TIMEOUT_MS).toBeUndefined()
    expect(env.BASH_DEFAULT_TIMEOUT_MS).toBeUndefined()
    expect(env.BASH_MAX_TIMEOUT_MS).toBeUndefined()
    expect(env.LOOM_STREAM_IDLE_TIMEOUT_MS).toBe('45000')
    expect(env.LOOM_DISABLE_THINKING).toBe('1')
    expect(env.DISABLE_INTERLEAVED_THINKING).toBe('1')
    expect(env.MAX_THINKING_TOKENS).toBe('0')
    expect(env.LOOM_DISABLE_BACKGROUND_TASKS).toBe('1')
    expect(env.LOOM_DISABLE_AUTO_MEMORY).toBe('1')
    expect(env.LOOM_DISABLE_CONTEXT_MDS).toBe('1')
  })
})

describe('buildMaintenanceRuntimeEnv', () => {
  it('sets tunnel/thinking/background disables and strips credentials and host brand vars', () => {
    const env = buildMaintenanceRuntimeEnv({
      runtimeConfigDir: '/tmp/sdk-cfg',
      sdkHomeDir: '/tmp/sdk-home',
      baseEnv: {
        PATH: '/usr/bin:/bin',
        ANTHROPIC_API_KEY: 'sk-personal-leak',
        CLAUDE_CONFIG_DIR: '/tmp/claude',
        CLAUDECODE: '1',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        DEEPSEEK_API_KEY: 'sk-deepseek-leak',
      },
    })

    expect(env.PATH).toBe('/usr/bin:/bin')
    expect(env.LOOM_CONFIG_DIR).toBe('/tmp/sdk-cfg')
    expect(env.LOOM_AGENT_SDK_HOME).toBe('/tmp/sdk-home')
    expect(env.LOOM_APP_SERVER).toBe('1')
    expect(env.LOOM_DIRECT_PROVIDER).toBe('1')
    expect(env.LOOM_LLM_TUNNEL_DISABLE).toBe('1')
    expect(env.LOOM_LLM_TUNNEL_REQUIRED).toBe('')
    expect(env.LOOM_LLM_TUNNEL_ENDPOINT).toBe('')
    expect(env.LOOM_DISABLE_THINKING).toBe('1')
    expect(env.DISABLE_INTERLEAVED_THINKING).toBe('1')
    expect(env.MAX_THINKING_TOKENS).toBe('0')
    expect(env.LOOM_DISABLE_BACKGROUND_TASKS).toBe('1')
    expect(env.LOOM_DISABLE_AUTO_MEMORY).toBe('1')
    expect(env.LOOM_DISABLE_CONTEXT_MDS).toBe('1')
    expect(env.HTTPS_PROXY).toBeUndefined()
    expect(env.CLAUDECODE).toBeUndefined()
    expect(env.DEEPSEEK_API_KEY).toBeUndefined()
    expect(Object.keys(env).filter((k) => k.startsWith('CLAUDE_') || k.startsWith('ANTHROPIC_'))).toEqual([])
    expect(env.LOOM_AGENT_SDK_ACCOUNT_KEY).toBeUndefined()
  })

  it('propagates accountKey only when provided and keeps runtime config dir shared', () => {
    const accountKey = 'a'.repeat(64)
    const isolated = buildIsolatedRuntimeEnv({
      runtimeConfigDir: '/tmp/sdk-cfg',
      sdkHomeDir: '/tmp/sdk-home',
      accountKey,
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-chat',
        apiKey: 'sk-user-env-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      baseEnv: { PATH: '/usr/bin:/bin', LOOM_AGENT_SDK_ACCOUNT_KEY: 'b'.repeat(64) },
    })
    expect(isolated.LOOM_CONFIG_DIR).toBe('/tmp/sdk-cfg')
    expect(isolated.LOOM_AGENT_SDK_ACCOUNT_KEY).toBe(accountKey)

    const unscoped = buildIsolatedRuntimeEnv({
      runtimeConfigDir: '/tmp/sdk-cfg',
      sdkHomeDir: '/tmp/sdk-home',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-chat',
        apiKey: 'sk-user-env-key',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      baseEnv: { PATH: '/usr/bin:/bin', LOOM_AGENT_SDK_ACCOUNT_KEY: 'b'.repeat(64) },
    })
    expect(unscoped.LOOM_AGENT_SDK_ACCOUNT_KEY).toBeUndefined()

    const maint = buildMaintenanceRuntimeEnv({
      runtimeConfigDir: '/tmp/sdk-cfg',
      sdkHomeDir: '/tmp/sdk-home',
      accountKey,
      baseEnv: {
        PATH: '/usr/bin:/bin',
        LOOM_AGENT_SDK_ACCOUNT_KEY: 'b'.repeat(64),
        LOOM_LOG_CAPTURE_PAYLOAD: 'debug',
        DEBUG: '1',
        DEBUG_SDK: '1',
      },
    })
    expect(maint.LOOM_CONFIG_DIR).toBe('/tmp/sdk-cfg')
    expect(maint.LOOM_AGENT_SDK_ACCOUNT_KEY).toBe(accountKey)
    expect(maint.LOOM_LOG_CAPTURE_PAYLOAD).toBe('off')
    expect(maint.DEBUG).toBeUndefined()
    expect(maint.DEBUG_SDK).toBeUndefined()
    expect(isolated.LOOM_LOG_CAPTURE_PAYLOAD).toBe('off')
  })
})
