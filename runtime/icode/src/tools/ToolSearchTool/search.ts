import memoize from 'lodash-es/memoize.js'
import type { Tool, Tools } from '../../Tool.js'
import { escapeRegExp } from '../../utils/stringUtils.js'
import { canCacheToolDefinition } from '../../utils/toolDefinitionCacheLease.js'

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu
const URL_TOKEN = /https?:\/\/[^\s]+/giu
// The lowest direct field weight is description's 4, so a CJK bigram fallback
// must stay below it even when fragments occur across every search field.
const MAX_CJK_BIGRAM_SCORE = 3

export type ToolKeywordMatch = {
  tool: Tool
  score: number
}

export function normalizeToolSearchText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function sanitizeToolSearchQuery(value: string): string {
  return value.replace(URL_TOKEN, raw => {
    try {
      const parsed = new URL(raw)
      const firstPath = parsed.pathname.split('/').filter(Boolean)[0]
      return [parsed.hostname, firstPath].filter(Boolean).join(' ')
    } catch {
      return raw.split(/[?#]/u, 1)[0] ?? ''
    }
  })
}

function normalizeToolName(name: string): string {
  return normalizeToolSearchText(name.replace(/([a-z])([A-Z])/g, '$1 $2'))
}

function termMatches(term: string, field: string): boolean {
  if (CJK.test(term)) return field.includes(term)
  return new RegExp(`\\b${escapeRegExp(term)}\\b`, 'u').test(field)
}

function structuralTermMatch(term: string, field: string): 'exact' | 'partial' | null {
  if (CJK.test(term)) return field.includes(term) ? 'exact' : null
  const parts = field.split(' ').filter(Boolean)
  if (parts.includes(term)) return 'exact'
  return parts.some(part => part.includes(term)) ? 'partial' : null
}

function cjkBigrams(value: string): string[] {
  return Array.from(value.matchAll(CJK_RUN)).flatMap(match => {
    const chars = Array.from(match[0])
    return chars.slice(0, -1).map((char, index) => char + chars[index + 1])
  })
}

async function renderToolDescription(tool: Tool, tools: Tools): Promise<string> {
  return tool.prompt({
    getToolPermissionContext: async () => ({
      mode: 'default' as const,
      additionalWorkingDirectories: new Map(),
      alwaysAllowRules: {},
      alwaysDenyRules: {},
      alwaysAskRules: {},
      isBypassPermissionsModeAvailable: false,
    }),
    tools,
    agents: [],
  })
}

const getToolDescriptionMemoized = memoize(
  renderToolDescription,
  (tool: Tool) => tool.definitionCacheKey ?? tool.name,
)

export async function getToolDescription(tool: Tool, tools: Tools): Promise<string> {
  // MCP 重连后可返回同名但不同 definition 的工具；没有稳定 key 时不能复用旧说明。
  if (tool.isMcp && tool.definitionCacheKey === undefined) {
    return await renderToolDescription(tool, tools)
  }
  return canCacheToolDefinition(tool)
    ? await getToolDescriptionMemoized(tool, tools)
    : await renderToolDescription(tool, tools)
}

export function clearToolSearchDescriptionCache(): void {
  getToolDescriptionMemoized.cache.clear?.()
}

export function deleteToolSearchDescriptionCache(
  definitionKeys: readonly string[],
): void {
  for (const key of definitionKeys) {
    getToolDescriptionMemoized.cache.delete?.(key)
  }
}

type SearchFields = {
  name: string
  provider: string
  toolName: string
  catalogSummary: string
  searchHint: string
  description: string
}

async function getSearchFields(tool: Tool, allTools: Tools): Promise<SearchFields> {
  return {
    name: normalizeToolName(tool.name),
    provider: normalizeToolSearchText(tool.mcpInfo?.serverName ?? ''),
    toolName: normalizeToolName(tool.mcpInfo?.toolName ?? ''),
    catalogSummary: normalizeToolSearchText(tool.catalogSummary ?? ''),
    searchHint: normalizeToolSearchText(tool.searchHint ?? ''),
    description: normalizeToolSearchText(await getToolDescription(tool, allTools)),
  }
}

function matchesRequiredTerms(terms: readonly string[], fields: SearchFields): boolean {
  const structuralFields = [fields.name, fields.provider, fields.toolName]
  const descriptiveFields = [fields.catalogSummary, fields.searchHint, fields.description]
  return terms.every(
    term =>
      structuralFields.some(field => structuralTermMatch(term, field) !== null) ||
      descriptiveFields.some(field => termMatches(term, field)),
  )
}

function matchesTerms(terms: readonly string[], fields: SearchFields): boolean {
  return matchesRequiredTerms(terms, fields)
}

function scoreTerm(term: string, fields: SearchFields): number {
  const structuralWeights: Array<[string, number, number]> = [
    [fields.name, 12, 5],
    [fields.provider, 12, 5],
    [fields.toolName, 12, 5],
  ]
  const descriptiveWeights: Array<[string, number]> = [
    [fields.catalogSummary, 8],
    [fields.searchHint, 6],
    [fields.description, 4],
  ]
  const structuralMatches = structuralWeights.map(weights => ({
    weights,
    match: structuralTermMatch(term, weights[0]),
  }))
  const exactStructuralScore = structuralMatches.reduce(
    (score, { weights: [, exactWeight], match }) =>
      score + (match === 'exact' ? exactWeight : 0),
    0,
  )
  const partialStructuralScore =
    exactStructuralScore > 0
      ? 0
      : Math.max(
          0,
          ...structuralMatches.map(({ weights: [, , partialWeight], match }) =>
            match === 'partial' ? partialWeight : 0,
          ),
        )
  const descriptiveScore = descriptiveWeights.reduce(
    (score, [field, weight]) => score + (termMatches(term, field) ? weight : 0),
    0,
  )
  const directScore = exactStructuralScore + partialStructuralScore + descriptiveScore
  if (directScore > 0 || !CJK.test(term)) return directScore

  const bigrams = cjkBigrams(term)
  const allFields = [
    ...structuralWeights.map(([field]) => field),
    ...descriptiveWeights.map(([field]) => field),
  ]
  const bigramScore = bigrams.reduce(
    (score, bigram) =>
      score + allFields.filter(field => field.includes(bigram)).length,
    0,
  )
  return Math.min(bigramScore, MAX_CJK_BIGRAM_SCORE)
}

function isExactToolNameMatch(tool: Tool, normalizedQuery: string): boolean {
  return normalizeToolSearchIdentifier(tool.name) === normalizedQuery
}

function isExactProviderOrRawToolNameMatch(
  fields: SearchFields,
  normalizedQuery: string,
): boolean {
  return fields.provider === normalizedQuery || fields.toolName === normalizedQuery
}

export function normalizeToolSearchIdentifier(value: string): string {
  return value.normalize('NFKC').toLowerCase().trim()
}

export async function searchToolsWithKeywords(options: {
  query: string
  candidateTools: Tools
  allTools: Tools
  maxResults: number
}): Promise<ToolKeywordMatch[]> {
  const sanitizedQuery = sanitizeToolSearchQuery(options.query)
  const normalizedQuery = normalizeToolSearchText(sanitizedQuery)
  if (!normalizedQuery || options.maxResults <= 0) return []

  const identifierQuery = normalizeToolSearchIdentifier(sanitizedQuery)
  const exactMatch = options.candidateTools.find(tool =>
    isExactToolNameMatch(tool, identifierQuery),
  )
  if (exactMatch) return [{ tool: exactMatch, score: Number.MAX_SAFE_INTEGER }]

  if (identifierQuery.startsWith('mcp__') && identifierQuery.length > 5) {
    const prefixMatches = options.candidateTools
      .filter(tool => normalizeToolSearchIdentifier(tool.name).startsWith(identifierQuery))
      .slice(0, options.maxResults)
    if (prefixMatches.length > 0) {
      return prefixMatches.map(tool => ({
        tool,
        score: Number.MAX_SAFE_INTEGER,
      }))
    }
  }

  const requiredTerms: string[] = []
  const optionalTerms: string[] = []
  const punctuatedOptionalGroups: string[][] = []
  for (const rawTerm of sanitizedQuery.split(/\s+/)) {
    const normalizedTerm = normalizeToolSearchText(rawTerm)
    if (!normalizedTerm) continue
    const isRequired = normalizedTerm.startsWith('+') && normalizedTerm.length > 1
    const terms = (isRequired ? normalizedTerm.slice(1) : normalizedTerm)
      .split(' ')
      .filter(Boolean)
    if (isRequired) {
      requiredTerms.push(...terms)
    } else {
      optionalTerms.push(...terms)
      if (terms.length > 1) punctuatedOptionalGroups.push(terms)
    }
  }
  const scoringTerms =
    requiredTerms.length > 0
      ? [...requiredTerms, ...optionalTerms]
      : optionalTerms
  if (scoringTerms.length === 0) return []

  const scored = await Promise.all(
    options.candidateTools.map(async (tool, index) => {
      const fields = await getSearchFields(tool, options.allTools)
      if (!matchesRequiredTerms(requiredTerms, fields)) return null
      // A delimiter-bearing token (for example `alpha-old`) is normalized for
      // matching but stays one user intent. Requiring its components together
      // preserves the old exact-token behavior and avoids an unrelated `old`.
      if (
        !punctuatedOptionalGroups.every(group => matchesTerms(group, fields))
      ) {
        return null
      }
      return {
        index,
        tool,
        score: isExactProviderOrRawToolNameMatch(fields, normalizedQuery)
          ? Number.MAX_SAFE_INTEGER
          : scoringTerms.reduce(
              (score, term) => score + scoreTerm(term, fields),
              0,
            ),
      }
    }),
  )

  return scored
    .filter((match): match is NonNullable<typeof match> => match !== null)
    .filter(match => match.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, options.maxResults)
    .map(({ tool, score }) => ({ tool, score }))
}
