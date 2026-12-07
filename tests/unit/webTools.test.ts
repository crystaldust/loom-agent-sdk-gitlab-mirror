import { describe, expect, it, vi } from 'vitest'
import { createTavilyWebTools } from '../../examples/electron/web-tools.js'
import { buildIsolatedRuntimeEnv } from '../../src/env.js'
import { getSdkAllowedTools, ThreadStartParamsSchema } from '../../src/protocol/v1.js'
import { configuredWebTools, WebToolRequestSchema, WebToolRun } from '../../src/webTools.js'

const url = 'https://gazebosim.org/docs/harmonic/'
const searchRequest = WebToolRequestSchema.parse({ tool: 'WebSearch', input: { query: 'Gazebo Harmonic', limit: 1 } })
const fetchRequest = WebToolRequestSchema.parse({ tool: 'WebFetch', input: { url } })

function thread() {
  return {
    cwd: '/workspace',
    modelConfig: { protocol: 'anthropic-messages', baseUrl: 'https://api.example.com', model: 'm', apiKey: 'test', maxContextTokens: 1000, maxOutputTokens: 50 },
  }
}

describe('host web tool settings and execution', () => {
  it('keeps the default allowlist and gates optional tool names in the wire contract', () => {
    expect(configuredWebTools(undefined)).toEqual([])
    expect(ThreadStartParamsSchema.parse(thread()).allowedTools).toEqual(getSdkAllowedTools(false))
    expect(ThreadStartParamsSchema.safeParse({ ...thread(), allowedTools: getSdkAllowedTools(false, ['WebSearch']) }).success).toBe(false)
    expect(ThreadStartParamsSchema.parse({ ...thread(), webTools: ['WebSearch'] }).allowedTools).toContain('WebSearch')
    expect(() => configuredWebTools({ fetch: async () => ({ url, content: 'doc' }) })).toThrow('requires webTools.search')
  })

  it.each(['https://127.0.0.1/foo', 'http://gazebosim.org', 'https://user:pw@gazebosim.org', 'https://[::1]', 'https://one.internal', 'file:///etc/passwd'])('rejects URL %s', value => {
    expect(WebToolRequestSchema.safeParse({ tool: 'WebFetch', input: { url: value } }).success).toBe(false)
  })

  it('keeps the Electron search credential out of the local Runtime environment', () => {
    const model = { ...thread().modelConfig, protocol: 'anthropic-messages' as const }
    const env = buildIsolatedRuntimeEnv({ runtimeConfigDir: '/sdk', model, baseEnv: { TAVILY_API_KEY: 'private-test-value', PATH: '/bin' } })
    expect(env.TAVILY_API_KEY).toBeUndefined()
    expect(env.PATH).toBe('/bin')
  })

  it('authorizes only returned results from this run and strips fragments', async () => {
    const fetch = vi.fn(async () => ({ url, content: 'doc' }))
    const search = async () => [
      { url: `${url}#release`, title: 'Gazebo', snippet: 'Harmonic' },
      { url: 'https://docs.ros.org/en/humble/', title: 'ROS', snippet: 'Humble' },
    ]
    const run = new WebToolRun()
    expect(await run.execute(fetchRequest, { search, fetch })).toEqual({ status: 'not_allowed' })
    expect(await run.execute(searchRequest, { search, fetch })).toEqual({ status: 'ok', results: [{ url, title: 'Gazebo', snippet: 'Harmonic' }] })
    expect(await run.execute(fetchRequest, { search, fetch })).toEqual({ status: 'ok', page: { url, content: 'doc' } })
    expect(await new WebToolRun().execute(fetchRequest, { search, fetch })).toEqual({ status: 'not_allowed' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('discards late results and propagates cancellation to the host callback', async () => {
    const run = new WebToolRun()
    let hostSignal: AbortSignal | undefined
    let finish!: () => void
    const task = run.execute(searchRequest, { search: (_request, signal) => {
      hostSignal = signal
      return new Promise(resolve => { finish = () => resolve([{ url, title: 'Gazebo', snippet: 'Harmonic' }]) })
    } })
    run.abort()
    expect(hostSignal?.aborted).toBe(true)
    expect(await task).toEqual({ status: 'cancelled' })
    finish()
  })

  it('returns a structured failure for throws and exhausted quota', async () => {
    const run = new WebToolRun()
    const search = vi.fn(async () => { throw new Error('provider-secret') })
    for (let i = 0; i < 8; i++) expect(await run.execute(searchRequest, { search })).toEqual({ status: 'unavailable' })
    expect(await run.execute(searchRequest, { search })).toEqual({ status: 'quota_exceeded' })
    expect(search).toHaveBeenCalledTimes(8)
  })
})

describe('Electron Tavily adapter', () => {
  it('hits only provider endpoints with the credential and normalizes search and page results', async () => {
    const request = vi.fn<typeof fetch>()
    request.mockResolvedValueOnce(Response.json({ results: [{ title: 'Gazebo', url, content: 'Harmonic' }] }))
    request.mockResolvedValueOnce(Response.json({ results: [{ url, raw_content: 'doc' }] }))
    const tools = createTavilyWebTools('test-token', request)!
    const run = new WebToolRun()
    expect(await run.execute(searchRequest, tools)).toEqual({ status: 'ok', results: [{ url, title: 'Gazebo', snippet: 'Harmonic' }] })
    expect(await run.execute(fetchRequest, tools)).toEqual({ status: 'ok', page: { url, content: 'doc' } })
    expect(request.mock.calls.map(([endpoint]) => endpoint)).toEqual(['https://api.tavily.com/search', 'https://api.tavily.com/extract'])
    expect(request.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer test-token' } })
    expect(createTavilyWebTools(' ', request)).toBeUndefined()
  })

  it('preserves provider rate limits as typed failures', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 429 }))
    const tools = createTavilyWebTools('test-token', request)
    expect(await new WebToolRun().execute(searchRequest, tools)).toEqual({ status: 'rate_limited' })
  })
})
