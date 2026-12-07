import { isIP } from 'node:net'
import { z } from 'zod'
import { AgentSdkError } from './errors.js'

export const WEB_TOOL_TIMEOUT_MS = 12_000
export const WEB_SEARCH_MAX_QUERY = 400
export const WEB_SEARCH_MAX_RESULTS = 8
export const WEB_FETCH_MAX_CHARS = 20_000
export const WEB_TOOL_NAMES = ['WebSearch', 'WebFetch'] as const
export const WebToolNameSchema = z.enum(WEB_TOOL_NAMES)
export type WebToolName = z.infer<typeof WebToolNameSchema>
export const WebToolNamesSchema = z.array(WebToolNameSchema).min(1).max(WEB_TOOL_NAMES.length)

const PublicUrlSchema = z.string().max(2048).transform((value, ctx) => {
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/\.$/, '')
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        host.includes('.') && !isIP(host) && !/\.(localhost|local|internal|test|invalid|example|onion)$/.test(host)) {
      url.hash = ''
      return url.href
    }
  } catch {
    // Invalid URL syntax uses the same tool error as unsupported URLs.
  }
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Expected a public HTTPS URL' })
  return z.NEVER
})

export const WebSearchInputSchema = z.object({
  query: z.string().trim().min(1).max(WEB_SEARCH_MAX_QUERY),
  limit: z.number().int().min(1).max(WEB_SEARCH_MAX_RESULTS).optional(),
}).strict()
export const WebFetchInputSchema = z.object({ url: PublicUrlSchema }).strict()
export const WebToolRequestSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('WebSearch'), input: WebSearchInputSchema }).strict(),
  z.object({ tool: z.literal('WebFetch'), input: WebFetchInputSchema }).strict(),
])

const SearchHitSchema = z.object({
  title: z.string().max(300), url: PublicUrlSchema, snippet: z.string().max(1500),
}).strict()
const FetchPageSchema = z.object({
  url: PublicUrlSchema, content: z.string().min(1).max(WEB_FETCH_MAX_CHARS),
}).strict()
const SearchHitsSchema = z.array(SearchHitSchema).max(WEB_SEARCH_MAX_RESULTS)
const WEB_TOOL_FAILURE_STATUSES = ['unavailable', 'timeout', 'cancelled', 'not_allowed', 'quota_exceeded', 'rate_limited', 'not_found'] as const
const WebToolFailureSchema = z.object({ status: z.enum(WEB_TOOL_FAILURE_STATUSES) }).strict()
export const WebToolReplySchema = z.union([
  z.object({ status: z.literal('ok'), results: SearchHitsSchema }).strict(),
  z.object({ status: z.literal('ok'), page: FetchPageSchema }).strict(),
  WebToolFailureSchema,
])
export interface WebToolFailure {
  status: (typeof WEB_TOOL_FAILURE_STATUSES)[number]
}
export type WebToolRequest = z.infer<typeof WebToolRequestSchema>
export type WebToolReply = z.infer<typeof WebToolReplySchema>
export interface WebSearchInput {
  query: string
  limit?: number
}

export interface WebSearchHit {
  title: string
  url: string
  snippet: string
}

export interface WebFetchInput {
  url: string
}

export interface WebFetchPage {
  url: string
  content: string
}

export interface WebToolsOptions {
  search?: (input: WebSearchInput, signal: AbortSignal) =>
    WebSearchHit[] | WebToolFailure | Promise<WebSearchHit[] | WebToolFailure>
  fetch?: (input: WebFetchInput, signal: AbortSignal) =>
    WebFetchPage | WebToolFailure | Promise<WebFetchPage | WebToolFailure>
}

export function configuredWebTools(options: WebToolsOptions | undefined): WebToolName[] {
  if (options === undefined) return []
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      (options.search !== undefined && typeof options.search !== 'function') ||
      (options.fetch !== undefined && typeof options.fetch !== 'function')) {
    throw new AgentSdkError('invalid_config', 'webTools.search and webTools.fetch must be functions when provided')
  }
  if (options.fetch && !options.search) {
    throw new AgentSdkError('invalid_config', 'webTools.fetch requires webTools.search for same-run source validation')
  }
  return WEB_TOOL_NAMES.filter(name => name === 'WebSearch' ? options.search : options.fetch)
}

/** Authority and request budget are scoped to one run. */
export class WebToolRun {
  private readonly controller = new AbortController()
  private readonly sources = new Set<string>()
  private remaining = 8

  abort(): void {
    this.controller.abort()
  }

  async execute(request: WebToolRequest, options: WebToolsOptions | undefined): Promise<WebToolReply> {
    if (this.controller.signal.aborted) return { status: 'cancelled' }
    if (!options || (request.tool === 'WebSearch' ? !options.search : !options.fetch)) return { status: 'not_allowed' }
    if (request.tool === 'WebFetch' && !this.sources.has(request.input.url)) return { status: 'not_allowed' }
    if (this.remaining === 0) return { status: 'quota_exceeded' }
    this.remaining -= 1

    const deadline = AbortSignal.timeout(WEB_TOOL_TIMEOUT_MS)
    const signal = AbortSignal.any([this.controller.signal, deadline])
    let onAbort: (() => void) | undefined
    try {
      const expired = new Promise<WebToolFailure>(resolve => {
        onAbort = () => resolve({ status: deadline.aborted ? 'timeout' : 'cancelled' })
        signal.addEventListener('abort', onAbort, { once: true })
      })
      if (request.tool === 'WebSearch') {
        const answer = await Promise.race([options.search!(request.input, signal), expired])
        if (signal.aborted) return { status: deadline.aborted ? 'timeout' : 'cancelled' }
        const failure = WebToolFailureSchema.safeParse(answer)
        if (failure.success) return failure.data
        const results = SearchHitsSchema.parse(answer).slice(0, request.input.limit ?? 5)
        for (const result of results) this.sources.add(result.url)
        return { status: 'ok', results }
      }
      const answer = await Promise.race([options.fetch!(request.input, signal), expired])
      if (signal.aborted) return { status: deadline.aborted ? 'timeout' : 'cancelled' }
      const failure = WebToolFailureSchema.safeParse(answer)
      if (failure.success) return failure.data
      return { status: 'ok', page: FetchPageSchema.parse(answer) }
    } catch {
      // Host exceptions can carry provider credentials or private request details.
      return { status: signal.aborted ? (deadline.aborted ? 'timeout' : 'cancelled') : 'unavailable' }
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }
}
