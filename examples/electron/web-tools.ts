import type { WebToolFailure, WebToolsOptions } from '@loom/agent-sdk'

const MAX_RESPONSE_BYTES = 512 * 1024

async function readProviderResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing search provider response')
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) throw new Error('Search provider response is too large')
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function hasResults(value: unknown): value is { results: unknown[] } {
  return !!value && typeof value === 'object' && 'results' in value && Array.isArray(value.results)
}

export function createTavilyWebTools(apiKey: string | undefined, request = fetch): WebToolsOptions | undefined {
  const token = apiKey?.trim()
  if (!token) return undefined

  const call = async (endpoint: 'search' | 'extract', body: object, signal: AbortSignal) => {
    const response = await request(`https://api.tavily.com/${endpoint}`, {
      method: 'POST',
      redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return { failure: { status: response.status === 429 ? 'rate_limited' : 'unavailable' } satisfies WebToolFailure } as const
    }
    return { data: await readProviderResponse(response) } as const
  }

  return {
    async search({ query, limit = 5 }, signal) {
      const response = await call('search', { query, max_results: limit, search_depth: 'basic' }, signal)
      if (response.failure) return response.failure
      if (!hasResults(response.data)) return { status: 'unavailable' }
      return response.data.results.slice(0, limit).flatMap(hit => {
        if (!hit || typeof hit !== 'object') return []
        const { url, title, content } = hit as Record<string, unknown>
        if (typeof url !== 'string' || !url.startsWith('https://') || typeof title !== 'string' || typeof content !== 'string') return []
        return [{ url, title: title.slice(0, 300), snippet: content.slice(0, 1500) }]
      })
    },
    async fetch({ url }, signal) {
      const response = await call('extract', { urls: [url], extract_depth: 'basic' }, signal)
      if (response.failure) return response.failure
      if (!hasResults(response.data)) return { status: 'unavailable' }
      const result = response.data.results[0] as { url?: unknown; raw_content?: unknown } | undefined
      if (!result || typeof result.url !== 'string' || typeof result.raw_content !== 'string' || !result.raw_content.trim()) {
        return { status: 'not_found' }
      }
      return { url: result.url, content: result.raw_content.slice(0, 20_000) }
    },
  }
}
