import { expect, it } from 'vitest'
import { applyDirectProviderThinkingMode } from '../../src/providerRequestPolicy.js'
import {
  buildEmptyResponseRecoveryPrompt,
  combineAppServerAppendSystemPrompt,
  COMPACT_LANGUAGE_PRESERVATION_INSTRUCTION,
  DIRECT_PROVIDER_LANGUAGE_POLICY,
} from '../../runtime/icode/src/services/api/directProviderRequest.js'

const OFFICIAL_ROOT = 'https://api.deepseek.com/anthropic'

it.each(['/v1/messages', '/v1/messages?beta=true'])('disables thinking for official DeepSeek generation requests to %s', path => {
  const body = { model: 'deepseek-flash', stream: true, messages: [] }
  const request = { path, method: 'post', body }

  applyDirectProviderThinkingMode(OFFICIAL_ROOT, request)

  expect(request.body).toEqual({ ...body, thinking: { type: 'disabled' } })
  expect(body).not.toHaveProperty('thinking')
})

it.each([
  ['http://api.deepseek.com/anthropic', 'post', '/v1/messages'],
  ['https://api.deepseek.com:444/anthropic', 'post', '/v1/messages'],
  ['https://api.deepseek.com.evil.example/anthropic', 'post', '/v1/messages'],
  ['https://api.deepseek.com/custom/anthropic', 'post', '/v1/messages'],
  ['http://127.0.0.1:8080/anthropic', 'post', '/v1/messages'],
  [OFFICIAL_ROOT, 'post', '/v1/messages/count_tokens'],
  [OFFICIAL_ROOT, 'get', '/v1/messages'],
])('preserves the request to %s %s %s outside the official generation endpoint', (baseUrl, method, path) => {
  const body = { model: 'deepseek-flash' }
  const request = { path, method, body }

  applyDirectProviderThinkingMode(baseUrl, request)

  expect(request.body).toBe(body)
  expect(request.body).not.toHaveProperty('thinking')
})

it.each([OFFICIAL_ROOT, 'http://127.0.0.1:8080/anthropic'])('enables thinking on an opted-in endpoint at %s', baseUrl => {
  const body = { model: 'deepseek-flash', stream: true, temperature: 1 }
  const request = { path: '/v1/messages', method: 'post', body }
  applyDirectProviderThinkingMode(baseUrl, request, true)
  expect(request.body).toEqual({ model: 'deepseek-flash', stream: true, thinking: { type: 'enabled' } })
})

it('places host instructions after English SDK policies and appends strict language policy in direct-provider mode', () => {
  const combined = combineAppServerAppendSystemPrompt({
    sessionAppendSystemPrompt: '请使用中文回复，称呼用户为研发同事。',
    domainKnowledgeAppendPrompt: '## Local Domain Knowledge Policy\nenglish kb guidance',
    skillsAppendPrompt: '## Local Skills Policy\nenglish skill guidance',
    forkResourcePrompt: 'For inherited conversation resources...',
    directProvider: true,
  })

  expect(combined).toBeDefined()
  const dkIdx = combined!.indexOf('## Local Domain Knowledge Policy')
  const skillIdx = combined!.indexOf('## Local Skills Policy')
  const forkIdx = combined!.indexOf('For inherited conversation resources...')
  const hostIdx = combined!.indexOf('请使用中文回复，称呼用户为研发同事。')
  const langIdx = combined!.indexOf(DIRECT_PROVIDER_LANGUAGE_POLICY)

  expect(dkIdx).toBeGreaterThanOrEqual(0)
  expect(skillIdx).toBeGreaterThan(dkIdx)
  expect(forkIdx).toBeGreaterThan(skillIdx)
  expect(hostIdx).toBeGreaterThan(forkIdx)
  expect(langIdx).toBeGreaterThan(hostIdx)
  expect(combined!.endsWith(DIRECT_PROVIDER_LANGUAGE_POLICY)).toBe(true)

  // Even without host instructions or policies, direct-provider still gets the tail language anchor.
  expect(combineAppServerAppendSystemPrompt({ directProvider: true })).toBe(DIRECT_PROVIDER_LANGUAGE_POLICY)
  // Non-direct-provider does not inject the direct-provider language policy.
  expect(combineAppServerAppendSystemPrompt({ directProvider: false })).toBeUndefined()
})

it('enforces Simplified Chinese in language policy, empty-response recovery, and compaction prompts', () => {
  expect(DIRECT_PROVIDER_LANGUAGE_POLICY).toContain('Always respond exclusively in Simplified Chinese regardless of the language of the user prompt')
  for (const executedTools of [false, true]) {
    const prompt = buildEmptyResponseRecoveryPrompt(executedTools)
    expect(prompt).toContain('reply exclusively in Simplified Chinese')
    expect(prompt).toContain('Do not respond in English')
  }
  expect(COMPACT_LANGUAGE_PRESERVATION_INSTRUCTION).toContain('<summary>')
  expect(COMPACT_LANGUAGE_PRESERVATION_INSTRUCTION).toContain('Write the entire <summary> in Simplified Chinese')
})
