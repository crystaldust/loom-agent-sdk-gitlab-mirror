import { describe, expect, it } from 'bun:test'
import { z } from 'zod/v4'
import { buildTool, type Tool, type Tools } from '../../Tool.js'
import {
  normalizeToolSearchText,
  sanitizeToolSearchQuery,
  searchToolsWithKeywords,
} from './search.js'

function fakeTool(options: {
  name: string
  catalogSummary?: string
  searchHint?: string
  description?: string
  promptError?: string
  isMcp?: boolean
  mcpInfo?: { serverName: string; toolName: string }
}): Tool {
  const description = options.description ?? options.catalogSummary ?? options.name
  return buildTool({
    name: options.name,
    ...(options.catalogSummary !== undefined
      ? { catalogSummary: options.catalogSummary }
      : {}),
    ...(options.searchHint !== undefined ? { searchHint: options.searchHint } : {}),
    ...(options.isMcp !== undefined ? { isMcp: options.isMcp } : {}),
    ...(options.mcpInfo !== undefined ? { mcpInfo: options.mcpInfo } : {}),
    maxResultSizeChars: 1_000,
    async description() {
      return description
    },
    async prompt() {
      if (options.promptError !== undefined) {
        throw new Error(options.promptError)
      }
      return description
    },
    get inputSchema() {
      return z.object({})
    },
    get outputSchema() {
      return z.object({})
    },
    async call() {
      return { data: {} }
    },
    renderToolUseMessage() {
      return null
    },
    mapToolResultToToolResultBlockParam(_output, toolUseID) {
      return { type: 'tool_result', tool_use_id: toolUseID, content: '{}' }
    },
  })
}

async function search(query: string, candidateTools: Tools, maxResults = 5) {
  return await searchToolsWithKeywords({
    query,
    candidateTools,
    allTools: candidateTools,
    maxResults,
  })
}

describe('ToolSearch keyword matching', () => {
  it('NFKC 后可用中文连续子串发现专用能力', async () => {
    const zentao = fakeTool({
      name: 'zentao-subagent',
      catalogSummary: '查询禅道缺陷和任务',
      searchHint: 'project issue query',
    })

    const matches = await search('查询禅道缺陷', [zentao], 3)

    expect(matches.map(match => match.tool.name)).toEqual(['zentao-subagent'])
  })

  it('catalogSummary 参与评分且高于 description', async () => {
    const summaryHit = fakeTool({
      name: 'work-items',
      catalogSummary: '查询 Jira 工作项',
      description: 'external tool',
    })
    const descriptionOnly = fakeTool({
      name: 'generic-reader',
      description: '读取 Jira 工作项',
    })

    const matches = await search('jira', [descriptionOnly, summaryHit], 2)

    expect(matches[0]?.tool.name).toBe('work-items')
  })

  it('无前缀 MCP 仍使用原始 server/tool 名搜索', async () => {
    const jira = fakeTool({
      name: 'get_issue',
      isMcp: true,
      mcpInfo: { serverName: 'atlassian-jira', toolName: 'get_issue' },
    })

    const matches = await search('jira issue', [jira], 3)

    expect(matches.map(match => match.tool.name)).toEqual(['get_issue'])
  })

  it('将英文大小写、连字符、下划线、点和全角字符归一化', () => {
    expect(normalizeToolSearchText('ＧitLab.API_read-tool')).toBe(
      'gitlab api read tool',
    )
  })

  it('CJK 连续子串高于仅命中 CJK 二元片段', async () => {
    const bigramOnly = fakeTool({
      name: 'zentao-overview',
      catalogSummary: '禅道任务概览',
    })
    const continuous = fakeTool({
      name: 'zentao-defects',
      catalogSummary: '查询禅道缺陷',
    })

    const matches = await search('查询禅道缺陷', [bigramOnly, continuous], 2)

    expect(matches.map(match => match.tool.name)).toEqual([
      'zentao-defects',
      'zentao-overview',
    ])
  })

  it('CJK 二元片段跨全部搜索面累加仍低于 catalogSummary 连续命中', async () => {
    const fragmentedText = '查询询禅禅道道缺缺陷'
    const fragmented = fakeTool({
      name: fragmentedText,
      isMcp: true,
      mcpInfo: { serverName: fragmentedText, toolName: fragmentedText },
      catalogSummary: fragmentedText,
      searchHint: fragmentedText,
      description: fragmentedText,
    })
    const continuous = fakeTool({
      name: 'zentao-defects',
      catalogSummary: '查询禅道缺陷',
      description: 'unrelated description',
    })

    const matches = await search('查询禅道缺陷', [fragmented, continuous], 2)

    expect(matches.map(match => match.tool.name)).toEqual([
      'zentao-defects',
      fragmentedText,
    ])
    expect(matches[1]!.score).toBeLessThan(matches[0]!.score)
  })

  it('candidateTools 中的 exact name 高于其他字段命中', async () => {
    const keywordHit = fakeTool({
      name: 'reader',
      catalogSummary: 'gitlab issues',
    })
    const exact = fakeTool({ name: 'gitlab' })

    const matches = await search('gitlab', [keywordHit, exact], 2)

    expect(matches.map(match => match.tool.name)).toEqual(['gitlab'])
  })

  it('+required 要求每个带前缀词都在搜索面中匹配', async () => {
    const jiraOnly = fakeTool({
      name: 'jira-search',
      catalogSummary: '查询工作项',
    })
    const jiraIssues = fakeTool({
      name: 'issue-search',
      catalogSummary: '查询 Jira issue',
    })

    const matches = await search('+jira +issue', [jiraOnly, jiraIssues], 2)

    expect(matches.map(match => match.tool.name)).toEqual(['issue-search'])
  })

  it('排除 0 分候选并遵守 maxResults', async () => {
    const matching = fakeTool({ name: 'gitlab-issues' })
    const unrelated = fakeTool({ name: 'slack-messages' })
    const secondMatching = fakeTool({ name: 'gitlab-merge-requests' })

    const matches = await search(
      'gitlab',
      [matching, unrelated, secondMatching],
      1,
    )

    expect(matches.map(match => match.tool.name)).toEqual(['gitlab-issues'])
  })

  it('相同分数按 candidateTools 原始顺序稳定返回', async () => {
    const first = fakeTool({ name: 'first', catalogSummary: 'issue tracker' })
    const second = fakeTool({ name: 'second', catalogSummary: 'issue tracker' })

    const matches = await search('issue', [first, second], 2)

    expect(matches.map(match => match.tool.name)).toEqual(['first', 'second'])
  })

  it('兼容结构化名称多结果、片段匹配和 MCP prefix 快路径', async () => {
    const providerTools = [
      fakeTool({
        name: 'github-list-issues',
        isMcp: true,
        mcpInfo: { serverName: 'GitHub', toolName: 'list_issues' },
      }),
      fakeTool({
        name: 'github-list-pulls',
        isMcp: true,
        mcpInfo: { serverName: 'github', toolName: 'list_pulls' },
      }),
      fakeTool({
        name: 'github-create-issue',
        isMcp: true,
        mcpInfo: { serverName: 'github', toolName: 'create_issue' },
      }),
    ]
    const rawNameTools = [
      fakeTool({
        name: 'github-get-issue',
        isMcp: true,
        mcpInfo: { serverName: 'github', toolName: 'get_issue' },
      }),
      fakeTool({
        name: 'gitlab-get-issue',
        isMcp: true,
        mcpInfo: { serverName: 'gitlab', toolName: 'get_issue' },
      }),
    ]
    const exactTool = fakeTool({ name: 'github' })
    const partialTools = [
      fakeTool({ name: 'gitlab-issues' }),
      fakeTool({
        name: 'provider-reader',
        isMcp: true,
        mcpInfo: { serverName: 'atlassian-jira', toolName: 'read_issue' },
      }),
      fakeTool({
        name: 'raw-reader',
        isMcp: true,
        mcpInfo: { serverName: 'other', toolName: 'fetch_issue' },
      }),
    ]
    const metadataOnly = fakeTool({
      name: 'generic-reader',
      catalogSummary: 'alphabet catalog',
      searchHint: 'alphabet hint',
      description: 'alphabet description',
    })
    const prefixTools = [
      fakeTool({ name: 'unrelated', promptError: 'must not render' }),
      fakeTool({ name: 'mcp__GitHub__list_issues' }),
      fakeTool({ name: 'mcp__github__list_pulls' }),
      fakeTool({ name: 'mcp__github__create_issue' }),
    ]
    const observe = async (
      query: string,
      tools: Tools,
      maxResults: number,
    ): Promise<string[] | string> => {
      try {
        return (await search(query, tools, maxResults)).map(match => match.tool.name)
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }

    expect({
      exactProvider: await observe('github', providerTools, 2),
      exactRawName: await observe('get_issue', rawNameTools, 2),
      exactToolName: await observe(
        'github',
        [providerTools[0]!, exactTool, providerTools[1]!],
        3,
      ),
      partialName: await observe('git', [partialTools[0]!], 3),
      partialProvider: await observe('atlas', [partialTools[1]!], 3),
      partialRawName: await observe('fet', [partialTools[2]!], 3),
      strictMetadata: await observe('alpha', [metadataOnly], 3),
      punctuatedDescription: await observe(
        'alpha-old',
        [
          fakeTool({ name: 'thread-a-tool', description: 'alpha-old' }),
          fakeTool({ name: 'thread-b-tool', description: 'beta-old' }),
        ],
        3,
      ),
      mcpPrefix: await observe('MCP__GitHub', prefixTools, 2),
      zeroMax: await observe('mcp__github', prefixTools, 0),
    }).toEqual({
      exactProvider: ['github-list-issues', 'github-list-pulls'],
      exactRawName: ['github-get-issue', 'gitlab-get-issue'],
      exactToolName: ['github'],
      partialName: ['gitlab-issues'],
      partialProvider: ['provider-reader'],
      partialRawName: ['raw-reader'],
      strictMetadata: [],
      punctuatedDescription: ['thread-a-tool'],
      mcpPrefix: ['mcp__GitHub__list_issues', 'mcp__github__list_pulls'],
      zeroMax: [],
    })
  })
})

describe('sanitizeToolSearchQuery', () => {
  it('URL 只保留 hostname 和首个路径段', () => {
    const normalized = sanitizeToolSearchQuery(
      'read https://user:pass@gitlab.aicoda.tech/loom/issues/1569?token=secret#x',
    )

    expect(normalized).toContain('gitlab.aicoda.tech loom')
    expect(normalized).not.toContain('user')
    expect(normalized).not.toContain('pass')
    expect(normalized).not.toContain('1569')
    expect(normalized).not.toContain('secret')
  })
})
