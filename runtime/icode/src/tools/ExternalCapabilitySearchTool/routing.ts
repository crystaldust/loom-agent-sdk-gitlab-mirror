import { findToolByName, type Tool, type Tools } from '../../Tool.js'
import { ADE_SUBSESSION_TOOL_NAME } from '../AdeSubsessionTool/constants.js'
import { searchToolsWithKeywords } from '../ToolSearchTool/search.js'

export type ExternalAccess = 'read' | 'write' | 'unknown'
export type AuthorizationRequirement = 'required' | 'not_required' | 'unknown'

export type ExternalCapabilitySearchInput = {
  /** Provider/product identity only. The requested operation belongs in access. */
  provider: string
  /** Concise object/action keywords used only to rank tools within the provider. */
  capability: string
  access: ExternalAccess
  authorization: AuthorizationRequirement
}

export type ExternalCapabilitySearchOutput = {
  matches: Array<{
    toolName: string
    source: 'integration' | 'mcp' | 'generic'
    summary: string
  }>
  reason: 'dedicated_match' | 'generic_read_fallback' | 'unsupported_write' | 'no_available_capability'
  toolSearchQuery?: string
  guidance?: string
}

const MAX_MATCHES = 3
const MAX_SUMMARY_CODE_POINTS = 120
const URL_TOKEN = /https?:\/\/[^\s]+/giu
const SCHEMELESS_HOST = /^(?=.{1,253}(?::\d{1,5})?$)(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?(?::\d{1,5})?$/u
const ENVIRONMENT_LABEL_PARTS = new Set(['dev', 'development', 'test', 'testing', 'qa', 'stage', 'staging', 'uat', 'sit', 'preprod', 'prod', 'production'])

function sourceForDedicated(tool: Tool): 'integration' | 'mcp' {
  return tool.isSessionDynamic === true ? 'integration' : 'mcp'
}

function compactSummary(tool: Tool): string {
  const summary = tool.catalogSummary ?? tool.searchHint ?? tool.name
  const singleLine = summary
    .replace(/[\r\n\u2028\u2029]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  return [...singleLine].slice(0, MAX_SUMMARY_CODE_POINTS).join('')
}

function uniqueTerms(terms: readonly string[]): string[] {
  return [...new Set(terms.filter(Boolean))]
}

function normalizeTerms(value: string): string[] {
  return uniqueTerms(
    value
      .normalize('NFKC')
      .toLowerCase()
      .split(/[^\p{L}\p{N}_.-]+/u)
      .filter(Boolean),
  )
}

function expandProviderLabel(label: string): string[] {
  const normalized = label.normalize('NFKC').toLowerCase()
  const parts = normalized.split('-').filter(Boolean)
  const providerParts = parts.filter(part => !ENVIRONMENT_LABEL_PARTS.has(part))
  return providerParts.length > 0 && providerParts.length < parts.length ? [providerParts.join('-')] : [normalized]
}

type UrlProviderTermGroup = {
  hostTerms: string[]
  pathTerms: string[]
}

function urlProviderTerms(rawUrl: string): UrlProviderTermGroup {
  try {
    const parsed = new URL(rawUrl)
    const labels = parsed.hostname.normalize('NFKC').toLowerCase().split('.').filter(Boolean)
    const withoutTld = labels.length > 1 ? labels.slice(0, -1) : labels
    const firstPath = parsed.pathname.split('/').filter(Boolean)[0]?.normalize('NFKC').toLowerCase()
    return {
      hostTerms: uniqueTerms(withoutTld.flatMap(expandProviderLabel)),
      pathTerms: firstPath ? expandProviderLabel(firstPath) : [],
    }
  } catch {
    return {
      hostTerms: normalizeTerms(rawUrl.split(/[?#]/u, 1)[0] ?? ''),
      pathTerms: [],
    }
  }
}

function splitProviderInput(provider: string): {
  textTerms: string[]
  urlTermGroups: UrlProviderTermGroup[]
  rankingTerms: string[]
} {
  const trimmedProvider = provider.trim()
  const urls = Array.from(provider.matchAll(URL_TOKEN), match => match[0])
  if (urls.length === 0 && SCHEMELESS_HOST.test(trimmedProvider)) {
    const group = urlProviderTerms(`https://${trimmedProvider}`)
    return {
      textTerms: [],
      urlTermGroups: [group],
      rankingTerms: uniqueTerms([...group.hostTerms, ...group.pathTerms]),
    }
  }
  const urlTermGroups = urls.map(urlProviderTerms).filter(group => group.hostTerms.length > 0 || group.pathTerms.length > 0)
  const textTerms = normalizeTerms(provider.replace(URL_TOKEN, ' '))
  return {
    textTerms,
    urlTermGroups,
    rankingTerms: uniqueTerms([...textTerms, ...urlTermGroups.flatMap(group => [...group.hostTerms, ...group.pathTerms])]),
  }
}

async function matchAllTerms(options: { terms: readonly string[]; candidates: Tools; allTools: Tools }): Promise<Tools> {
  if (options.terms.length === 0) return options.candidates
  const matches = await searchToolsWithKeywords({
    query: options.terms.map(term => `+${term}`).join(' '),
    candidateTools: options.candidates,
    allTools: options.allTools,
    maxResults: options.candidates.length,
  })
  return matches.map(match => match.tool)
}

function hasStructuralUrlIdentity(tool: Tool, term: string): boolean {
  const providerParts = providerIdentityParts(tool)
  const termParts = term.split(/[_.-]+/u).filter(Boolean)
  return termParts.length > 0 && termParts.every(part => providerParts.has(part))
}

function matchEveryUrlGroup(options: { groups: readonly UrlProviderTermGroup[]; candidates: Tools }): Tools {
  let remaining = options.candidates
  for (const group of options.groups) {
    const matched = new Set(remaining.filter(tool => group.hostTerms.some(term => hasStructuralUrlIdentity(tool, term))))
    for (const tool of remaining) {
      if (group.pathTerms.some(term => hasStructuralUrlIdentity(tool, term))) {
        matched.add(tool)
      }
    }
    remaining = remaining.filter(tool => matched.has(tool))
    if (remaining.length === 0) break
  }
  return remaining
}

function normalizedStructuralParts(values: readonly (string | undefined)[]): Set<string> {
  return new Set(normalizeTerms(values.filter((value): value is string => value !== undefined).join(' ')).flatMap(term => term.split(/[_.-]+/u).filter(Boolean)))
}

function providerIdentityParts(tool: Tool): Set<string> {
  return normalizedStructuralParts(tool.isMcp === true ? [tool.mcpInfo?.serverName] : [tool.name])
}

function structuralProviderParts(tool: Tool): Set<string> {
  return normalizedStructuralParts([tool.name, tool.mcpInfo?.serverName, tool.mcpInfo?.toolName])
}

function hasStructuralProviderIdentity(tool: Tool, textTerms: readonly string[]): boolean {
  const providerParts = structuralProviderParts(tool)
  return textTerms.some(term =>
    term
      .split(/[_.-]+/u)
      .filter(Boolean)
      .some(part => providerParts.has(part)),
  )
}

async function constrainByProvider(options: { textTerms: string[]; urlTermGroups: UrlProviderTermGroup[]; candidates: Tools; allTools: Tools }): Promise<Tools> {
  if (options.textTerms.length === 0 && options.urlTermGroups.length === 0) {
    return []
  }

  const textCandidates = await matchAllTerms({
    terms: options.textTerms,
    candidates: options.candidates,
    allTools: options.allTools,
  })
  if (options.urlTermGroups.length === 0) return textCandidates

  const urlCandidates = matchEveryUrlGroup({
    groups: options.urlTermGroups,
    candidates: options.candidates,
  })
  if (options.textTerms.length === 0) return urlCandidates

  const urlSet = new Set(urlCandidates)
  const intersection = textCandidates.filter(tool => urlSet.has(tool))
  if (intersection.length > 0) return intersection
  if (urlCandidates.length > 0) return urlCandidates

  // A vanity host can omit the product name. Permit explicit provider text to
  // override it only when that text identifies the tool structurally, or when
  // one single non-structural label uniquely names one catalog entry. This
  // prevents generic object words next to an unknown URL from selecting Jira or
  // GitLab merely because both descriptions mention "issue".
  const structurallyNamed = textCandidates.filter(tool => hasStructuralProviderIdentity(tool, options.textTerms))
  if (structurallyNamed.length > 0) return structurallyNamed
  return options.textTerms.length === 1 && textCandidates.length === 1 ? textCandidates : []
}

function mcpSupportsAccess(tool: Tool, access: ExternalAccess): boolean {
  if (access === 'unknown') return false
  try {
    const readOnly = tool.isReadOnly({} as never) === true
    return access === 'read' ? readOnly : !readOnly
  } catch {
    return false
  }
}

async function constrainGranularMcp(options: { candidates: Tools; capabilityTerms: readonly string[]; access: ExternalAccess; allTools: Tools }): Promise<Tools> {
  if (options.capabilityTerms.length === 0) return []
  const accessCandidates = options.candidates.filter(tool => mcpSupportsAccess(tool, options.access))
  const matches = await searchToolsWithKeywords({
    query: options.capabilityTerms.join(' '),
    candidateTools: accessCandidates,
    allTools: options.allTools,
    maxResults: accessCandidates.length,
  })
  return matches.map(match => match.tool)
}

function outputWithMatches(matches: ExternalCapabilitySearchOutput['matches'], reason: 'dedicated_match' | 'generic_read_fallback'): ExternalCapabilitySearchOutput {
  return {
    matches,
    reason,
    toolSearchQuery: `select:${matches.map(match => match.toolName).join(',')}`,
  }
}

function emptyOutput(reason: 'unsupported_write' | 'no_available_capability', guidance: string): ExternalCapabilitySearchOutput {
  return {
    matches: [],
    reason,
    guidance: `${guidance} 仅可在一次有依据的修正后重查，不得堆叠后缀或换词穷举；仍无匹配时停止搜索，说明该步骤未完成及所需条件。空结果不代表用户的权限状态。`,
  }
}

export async function discoverExternalCapabilities(options: { input: ExternalCapabilitySearchInput; tools: Tools; maxResults?: number }): Promise<ExternalCapabilitySearchOutput> {
  const { input, tools } = options
  const maxResults = Math.min(MAX_MATCHES, Math.max(0, Math.floor(options.maxResults ?? MAX_MATCHES)))
  if (maxResults === 0) return emptyOutput('no_available_capability', '本次检索结果预算为 0，未进行能力匹配；需要非零结果预算才能检索。')

  const dedicatedCandidates = tools.filter(tool => tool.isSessionDynamic === true || tool.isMcp === true)
  const { textTerms, urlTermGroups, rankingTerms: providerRankingTerms } = splitProviderInput(input.provider)
  const capabilityTerms = normalizeTerms(input.capability)
  const rankingTerms = uniqueTerms([...providerRankingTerms, ...capabilityTerms])
  const providerCandidates = await constrainByProvider({
    textTerms,
    urlTermGroups,
    candidates: dedicatedCandidates,
    allTools: tools,
  })
  const integrationCandidates = providerCandidates.filter(tool => tool.isSessionDynamic === true)
  const mcpCandidates = await constrainGranularMcp({
    candidates: providerCandidates.filter(tool => tool.isMcp === true),
    capabilityTerms,
    access: input.access,
    allTools: tools,
  })
  const allowed = new Set([...integrationCandidates, ...mcpCandidates])
  const dedicatedCandidatesByCapability = providerCandidates.filter(tool => allowed.has(tool))
  const dedicated = await searchToolsWithKeywords({
    query: rankingTerms.join(' '),
    candidateTools: dedicatedCandidatesByCapability,
    allTools: tools,
    maxResults: dedicatedCandidatesByCapability.length,
  })
  const rankedDedicated = dedicated
    .map((match, index) => ({ ...match, index }))
    .sort((left, right) => {
      const scoreDifference = right.score - left.score
      if (scoreDifference !== 0) return scoreDifference
      const sourceDifference = (sourceForDedicated(left.tool) === 'integration' ? 0 : 1) - (sourceForDedicated(right.tool) === 'integration' ? 0 : 1)
      return sourceDifference !== 0 ? sourceDifference : left.index - right.index
    })
    .slice(0, maxResults)

  if (rankedDedicated.length > 0) {
    return outputWithMatches(
      rankedDedicated.map(({ tool }) => ({
        toolName: tool.name,
        source: sourceForDedicated(tool),
        summary: compactSummary(tool),
      })),
      'dedicated_match',
    )
  }

  if (input.access === 'unknown') {
    return emptyOutput('unsupported_write', '未找到匹配能力，access 仍为 unknown。请依据用户请求明确 read 或 write；配置、创建、更新等操作属于 write，不要为获得候选而改成 read。')
  }
  if (input.access !== 'read') {
    return emptyOutput('unsupported_write', '当前工具目录未找到支持该写操作的专用能力。需要接入匹配的 Integration/MCP 写能力；通用只读查询不能完成写入。')
  }
  if (input.authorization === 'unknown') {
    return emptyOutput('no_available_capability', '当前工具目录未找到专用能力，authorization 仍为 unknown。请确认目标是否需要登录、组织授权或企业内网访问；仅在事实支持 required 时才可重查。')
  }
  if (input.authorization !== 'required') {
    return emptyOutput('no_available_capability', '当前工具目录未找到专用能力。公开网页应使用当前可用的公开检索或网页工具，不应为触发通用路由改成 required。')
  }

  const generic = findToolByName(tools, ADE_SUBSESSION_TOOL_NAME)
  if (!generic) return emptyOutput('no_available_capability', '当前工具目录未找到匹配的专用或通用只读能力。需要接入匹配的外部能力，或由用户提供完成该步骤所需的材料。')

  return outputWithMatches(
    [
      {
        toolName: generic.name,
        source: 'generic',
        summary: compactSummary(generic),
      },
    ],
    'generic_read_fallback',
  )
}
