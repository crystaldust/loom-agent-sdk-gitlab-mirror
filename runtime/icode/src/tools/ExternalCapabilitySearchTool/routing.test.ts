import { describe, expect, it } from 'bun:test'
import { AdeSubsessionTool } from '../AdeSubsessionTool/AdeSubsessionTool.js'
import { ADE_SUBSESSION_TOOL_NAME } from '../AdeSubsessionTool/constants.js'
import { BashTool } from '../BashTool/BashTool.js'
import { FileReadTool } from '../FileReadTool/FileReadTool.js'
import { WebFetchTool } from '../WebFetchTool/WebFetchTool.js'
import { createIntegrationTool } from '../IntegrationTool/IntegrationTool.js'
import { ExternalCapabilitySearchTool } from './ExternalCapabilitySearchTool.js'
import { discoverExternalCapabilities as discoverExternalCapabilitiesRaw, type ExternalCapabilitySearchInput } from './routing.js'
import { fakeExternalTool } from './testHelpers.js'

type DiscoveryOptions = Omit<Parameters<typeof discoverExternalCapabilitiesRaw>[0], 'input'> & {
  input: Omit<ExternalCapabilitySearchInput, 'capability'> & {
    capability?: string
  }
}

function discoverExternalCapabilities(options: DiscoveryOptions) {
  return discoverExternalCapabilitiesRaw({
    ...options,
    input: { capability: 'lookup', ...options.input },
  })
}

function productionShapeIntegrationTool() {
  return createIntegrationTool({
    source: 'local',
    registration: {
      name: 'gitlab-subagent',
      summary: '操作 GitLab Issue/MR/标签/Tags',
      description: '用于操作 GitLab，包括获取 Issue/MR 列表、创建、更新、评论、合并与标签管理。',
      async invoke() {
        return { content: 'ok', truncated: false }
      },
    },
    generation: 1,
  })
}

const dedicatedTools = [
  fakeExternalTool({
    name: 'gitlab-subagent',
    summary: '操作 GitLab Issue/MR',
    source: 'integration',
  }),
  fakeExternalTool({
    name: 'zentao-subagent',
    summary: '操作禅道项目、需求和缺陷',
    source: 'integration',
  }),
  fakeExternalTool({
    name: 'jira-subagent',
    summary: '操作 Jira 项目/Issue/工作流',
    source: 'integration',
  }),
  fakeExternalTool({
    name: 'mcp__atlassian__get_page',
    summary: '读取 Confluence 页面',
    source: 'mcp',
    mcpInfo: { serverName: 'atlassian', toolName: 'get_page' },
  }),
  fakeExternalTool({
    name: 'jenkins-subagent',
    summary: '操作 Jenkins 作业/构建/队列',
    source: 'integration',
  }),
  fakeExternalTool({
    name: 'mcp__lark__get_doc',
    summary: '读取飞书/Lark 文档',
    source: 'mcp',
    mcpInfo: { serverName: 'lark', toolName: 'get_doc' },
  }),
  fakeExternalTool({
    name: 'wecom-subagent',
    summary: '操作企业微信/企微文档和消息',
    source: 'integration',
  }),
]

describe('external capability provider routing', () => {
  it.each([
    ['GitLab', 'issue', 'gitlab-subagent'],
    ['禅道', '缺陷', 'zentao-subagent'],
    ['Jira', 'issue', 'jira-subagent'],
    ['Confluence', 'page', 'mcp__atlassian__get_page'],
    ['Jenkins', 'build', 'jenkins-subagent'],
    ['飞书', 'doc', 'mcp__lark__get_doc'],
    ['企微', '文档', 'wecom-subagent'],
  ])('从当前工具池发现 %s provider', async (provider, capability, expected) => {
    const output = await discoverExternalCapabilities({
      input: {
        provider,
        capability,
        access: 'read',
        authorization: 'required',
      },
      tools: dedicatedTools,
    })

    expect(output.reason).toBe('dedicated_match')
    expect(output.matches[0]?.toolName).toBe(expected)
    expect(output.toolSearchQuery).toBe(`select:${expected}`)
    expect(output).not.toHaveProperty('guidance')
  })

  it.each(['read', 'write', 'unknown'] as const)('provider 级 IntegrationTool 不按目录文案猜测 %s 支持范围', async access => {
    const output = await discoverExternalCapabilities({
      input: { provider: 'GitLab', access, authorization: 'required' },
      tools: [productionShapeIntegrationTool()],
    })

    expect(output).toMatchObject({
      reason: 'dedicated_match',
      matches: [{ toolName: 'gitlab-subagent', source: 'integration' }],
    })
  })

  it('provider 名称中的 run 不会被当成写动作', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitHub workflow run',
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: 'github-workflow-run-subagent',
          summary: 'GitHub workflow run 状态与日志',
          source: 'integration',
        }),
      ],
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['github-workflow-run-subagent'])
  })

  it('多个 provider 词必须由同一候选满足', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'Jira Server',
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: 'jira-subagent',
          summary: 'Jira Cloud issues',
          source: 'integration',
        }),
        fakeExternalTool({
          name: 'internal-server-reader',
          summary: 'Internal Server records',
          source: 'integration',
        }),
        AdeSubsessionTool,
      ],
    })

    expect(output).toMatchObject({
      reason: 'generic_read_fallback',
      matches: [{ toolName: ADE_SUBSESSION_TOOL_NAME, source: 'generic' }],
    })
  })

  it('同分时 IntegrationTool 优先于 MCP', async () => {
    const integration = fakeExternalTool({
      name: 'records-subagent',
      summary: 'Acme records',
      source: 'integration',
    })
    const mcp = fakeExternalTool({
      name: 'mcp__records__lookup',
      summary: 'Acme records',
      source: 'mcp',
      mcpInfo: { serverName: 'records', toolName: 'lookup' },
    })
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'Acme',
        capability: 'Acme',
        access: 'read',
        authorization: 'required',
      },
      tools: [mcp, integration],
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['records-subagent', 'mcp__records__lookup'])
  })

  it('capability 只参与专用工具排序，不参与 provider 或 access 判定', async () => {
    const deleteIssue = fakeExternalTool({
      name: 'mcp__gitlab__delete_issue',
      summary: 'GitLab delete issue',
      source: 'mcp',
      mcpInfo: { serverName: 'gitlab', toolName: 'delete_issue' },
    })
    const readIssue = fakeExternalTool({
      name: 'mcp__gitlab__get_issue',
      summary: 'GitLab read issue details',
      source: 'mcp',
      mcpInfo: { serverName: 'gitlab', toolName: 'get_issue' },
    })
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitLab',
        capability: 'read issue details',
        access: 'read',
        authorization: 'required',
      },
      tools: [deleteIssue, readIssue],
      maxResults: 1,
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['mcp__gitlab__get_issue'])
  })
})

describe('external capability URL provider routing', () => {
  it.each(['gitlab.aicoda.tech', 'gitlab-prod.company.com'])('无 scheme 的低敏 hostname 也按 provider 解析：%s', async provider => {
    const output = await discoverExternalCapabilities({
      input: { provider, access: 'read', authorization: 'required' },
      tools: [productionShapeIntegrationTool(), AdeSubsessionTool],
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['gitlab-subagent'])
  })

  it.each(['https://confluence.company.com/wiki/page', 'confluence.company.com'])('URL host 不用 MCP summary 猜 provider 别名：%s', async provider => {
    const output = await discoverExternalCapabilities({
      input: {
        provider,
        capability: 'page',
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: 'mcp__atlassian__get_page',
          summary: '读取 Confluence 页面',
          source: 'mcp',
          mcpInfo: { serverName: 'atlassian', toolName: 'get_page' },
        }),
        AdeSubsessionTool,
      ],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it.each(['https://gitlab.aicoda.tech/loom/issues/1569', 'https://gitlab-prod.company.com/issues/1', 'https://prod-gitlab.company.com/issues/1', 'https://company.com/gitlab-prod/issues/1'])(
    '从低敏 URL provider 信息发现 GitLab：%s',
    async provider => {
      const output = await discoverExternalCapabilities({
        input: { provider, access: 'read', authorization: 'required' },
        tools: [productionShapeIntegrationTool(), AdeSubsessionTool],
      })

      expect(output.matches.map(match => match.toolName)).toEqual(['gitlab-subagent'])
    },
  )

  it('否定式 hostname 片段不能部分命中 provider', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'https://not-gitlab.example.com/private',
        access: 'read',
        authorization: 'required',
      },
      tools: [productionShapeIntegrationTool(), AdeSubsessionTool],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it('未知 URL 旁的业务对象词不会猜成 GitLab 或 Jira', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'issue read https://unknown.company.com/private',
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: 'gitlab-subagent',
          summary: 'GitLab issue read',
          source: 'integration',
        }),
        fakeExternalTool({
          name: 'jira-subagent',
          summary: 'Jira issue read',
          source: 'integration',
        }),
        AdeSubsessionTool,
      ],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it('未知 URL 的首路径业务对象也不能冒充 provider', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'https://unknown.company.com/issues/1',
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: 'gitlab-subagent',
          summary: 'GitLab issues',
          source: 'integration',
        }),
        fakeExternalTool({
          name: 'jira-subagent',
          summary: 'Jira issues',
          source: 'integration',
        }),
        AdeSubsessionTool,
      ],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it.each(['https://issues.unknown.com/private', 'https://unknown.company.com/issues/1'])('未知 URL 的 host/path 业务词不能命中 granular MCP：%s', async provider => {
    const output = await discoverExternalCapabilities({
      input: { provider, access: 'read', authorization: 'required' },
      tools: [
        fakeExternalTool({
          name: 'mcp__gitlab__list_issues',
          summary: 'GitLab issues',
          source: 'mcp',
          mcpInfo: { serverName: 'gitlab', toolName: 'list_issues' },
        }),
        fakeExternalTool({
          name: 'mcp__jira__list_issues',
          summary: 'Jira issues',
          source: 'mcp',
          mcpInfo: { serverName: 'jira', toolName: 'list_issues' },
        }),
        AdeSubsessionTool,
      ],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it.each([
    {
      provider: 'https://issues.unknown.com/private',
      serverName: 'gitlab',
      toolName: 'get_issue',
      summary: 'GitLab issues',
      capability: 'issues',
    },
    {
      provider: 'https://issue.unknown.com/private',
      serverName: 'gitlab',
      toolName: 'list_issues',
      summary: 'GitLab issue list',
      capability: 'issue',
    },
    {
      provider: 'https://tickets.unknown.com/private',
      serverName: 'jira',
      toolName: 'get_issue',
      summary: 'Jira tickets',
      capability: 'tickets',
    },
  ])('URL host 的词形或同义业务词不能冒充 provider：$provider', async ({ provider, serverName, toolName, summary, capability }) => {
    const output = await discoverExternalCapabilities({
      input: {
        provider,
        capability,
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: `mcp__${serverName}__${toolName}`,
          summary,
          source: 'mcp',
          mcpInfo: { serverName, toolName },
        }),
        AdeSubsessionTool,
      ],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it('显式 provider 可覆盖不含产品名的 vanity host', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitLab https://code.company.example/projects/1',
        access: 'read',
        authorization: 'required',
      },
      tools: [productionShapeIntegrationTool(), AdeSubsessionTool],
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['gitlab-subagent'])
  })

  it('URL userinfo、query 和 fragment 不进入输出', async () => {
    const tool = fakeExternalTool({
      name: 'external-private-reader',
      summary: `private records ${'🙂'.repeat(130)}`,
      description: 'full private description must not be returned',
      source: 'mcp',
      mcpInfo: { serverName: 'example.test', toolName: 'private_read' },
    })
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'https://user:pass@example.test/private?token=secret#fragment',
        capability: 'private read',
        access: 'read',
        authorization: 'required',
      },
      tools: [tool],
    })
    const serialized = JSON.stringify(output)

    expect(output.matches.map(match => match.toolName)).toEqual(['external-private-reader'])
    expect(serialized).not.toContain('user')
    expect(serialized).not.toContain('pass')
    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('fragment')
    expect(serialized).not.toContain('full private description')
    expect([...(output.matches[0]?.summary ?? '')]).toHaveLength(120)
  })
})

describe('external capability generic policy', () => {
  it('未知 provider 的授权只读请求返回 generic', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'private-records-system',
        access: 'read',
        authorization: 'required',
      },
      tools: [AdeSubsessionTool],
    })

    expect(output).toMatchObject({
      reason: 'generic_read_fallback',
      matches: [{ toolName: ADE_SUBSESSION_TOOL_NAME, source: 'generic' }],
      toolSearchQuery: `select:${ADE_SUBSESSION_TOOL_NAME}`,
    })
    expect(output).not.toHaveProperty('guidance')
  })

  it.each([
    [
      {
        provider: 'public-docs',
        access: 'read',
        authorization: 'not_required',
      },
      'no_available_capability',
    ],
    [
      {
        provider: 'internal-system',
        access: 'read',
        authorization: 'unknown',
      },
      'no_available_capability',
    ],
    [
      {
        provider: 'internal-system',
        access: 'write',
        authorization: 'required',
      },
      'unsupported_write',
    ],
    [
      {
        provider: 'internal-system',
        access: 'unknown',
        authorization: 'required',
      },
      'unsupported_write',
    ],
  ] as const)('没有专用能力时按结构化 access/authorization 收敛 generic', async (input, reason) => {
    const output = await discoverExternalCapabilities({
      input: input as ExternalCapabilitySearchInput,
      tools: [AdeSubsessionTool],
    })

    expect(output).toEqual({ matches: [], reason, guidance: expect.any(String) })
  })

  it('generic 不存在时返回 no_available_capability', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'unknown-system',
        access: 'read',
        authorization: 'required',
      },
      tools: [],
    })

    expect(output).toEqual({
      matches: [],
      reason: 'no_available_capability',
      guidance: expect.any(String),
    })
  })

  it('maxResults=0 不越过预算回退 generic', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitLab',
        access: 'read',
        authorization: 'required',
      },
      tools: [productionShapeIntegrationTool(), AdeSubsessionTool],
      maxResults: 0,
    })

    expect(output).toEqual({
      matches: [],
      reason: 'no_available_capability',
      guidance: expect.stringContaining('结果预算为 0'),
    })
  })
})

describe('external capability empty-result guidance', () => {
  it('输出 schema 继续兼容没有 guidance 的旧空结果', () => {
    expect(ExternalCapabilitySearchTool.outputSchema?.safeParse({
      matches: [],
      reason: 'unsupported_write',
    }).success).toBe(true)
  })

  it.each([
    ['unknown', 'required', ['access', 'read 或 write', '不要', 'read']],
    ['write', 'required', ['写操作', '专用能力', '接入']],
    ['read', 'unknown', ['authorization', '是否需要', '登录']],
    ['read', 'not_required', ['公开网页', '公开检索']],
    ['read', 'required', ['只读能力', '接入']],
  ] as const)('空结果按 %s / %s 说明缺失条件，不推断用户权限', async (access, authorization, expectedTerms) => {
    const output = await discoverExternalCapabilities({
      input: { provider: 'missing-provider', access, authorization },
      tools: [],
    })

    expect(output.matches).toEqual([])
    expect(output.toolSearchQuery).toBeUndefined()
    for (const term of expectedTerms) expect(output.guidance).toContain(term)
    expect(output.guidance).toContain('一次有依据的修正')
    expect(output.guidance).toContain('不得堆叠后缀或换词穷举')
    expect(output.guidance).toContain('未完成')
    expect(output.guidance).not.toMatch(/用户无权限|没有权限|授权失败|登录失败/u)
    expect(ExternalCapabilitySearchTool.outputSchema?.safeParse(output).success).toBe(true)
    const block = ExternalCapabilitySearchTool.mapToolResultToToolResultBlockParam(output, 'guidance-result')
    expect(JSON.parse(block.content as string).guidance).toBe(output.guidance)
  })

  it('unknown access 的明确只读修正可以发现既有通用能力', async () => {
    const input = {
      provider: 'missing-provider',
      access: 'unknown' as const,
      authorization: 'required' as const,
    }
    const first = await discoverExternalCapabilities({ input, tools: [AdeSubsessionTool] })
    const corrected = await discoverExternalCapabilities({
      input: { ...input, access: 'read' },
      tools: [AdeSubsessionTool],
    })

    expect(first).toMatchObject({
      matches: [],
      reason: 'unsupported_write',
      guidance: expect.stringContaining('read 或 write'),
    })
    expect(corrected).toMatchObject({
      reason: 'generic_read_fallback',
      matches: [{ toolName: ADE_SUBSESSION_TOOL_NAME }],
    })
    expect(corrected).not.toHaveProperty('guidance')
  })
})

describe('external capability granular MCP gate', () => {
  it('capability 零命中时不因 provider 分数返回无关 MCP', async () => {
    const tools = [
      ['delete_issue', 'GitLab delete issue'],
      ['create_issue', 'GitLab create issue'],
      ['list_pipelines', 'GitLab list pipelines'],
    ].map(([toolName, summary]) => ({
      ...fakeExternalTool({
        name: `mcp__gitlab__${toolName}`,
        summary,
        source: 'mcp' as const,
        mcpInfo: { serverName: 'gitlab', toolName },
      }),
      isReadOnly: () => false,
    }))
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitLab',
        capability: 'wiki page read',
        access: 'read',
        authorization: 'required',
      },
      tools: [...tools, AdeSubsessionTool],
    })

    expect(output.matches.map(match => match.toolName)).toEqual([ADE_SUBSESSION_TOOL_NAME])
  })

  it('read 请求只在 capability 命中且 MCP 声明只读时纳入候选', async () => {
    const writeIssue = {
      ...fakeExternalTool({
        name: 'mcp__gitlab__delete_issue',
        summary: 'GitLab issue delete',
        source: 'mcp' as const,
        mcpInfo: { serverName: 'gitlab', toolName: 'delete_issue' },
      }),
      isReadOnly: () => false,
    }
    const readIssue = fakeExternalTool({
      name: 'mcp__gitlab__get_issue',
      summary: 'GitLab issue details',
      source: 'mcp',
      mcpInfo: { serverName: 'gitlab', toolName: 'get_issue' },
    })
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitLab',
        capability: 'issue details',
        access: 'read',
        authorization: 'required',
      },
      tools: [writeIssue, readIssue],
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['mcp__gitlab__get_issue'])
  })
})

describe('external capability result boundaries', () => {
  it('最多返回 3 项并从真实工具名生成 select', async () => {
    const tools = ['one', 'two', 'three', 'four'].map(name =>
      fakeExternalTool({
        name,
        summary: 'Acme provider',
        source: 'integration',
      }),
    )
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'Acme',
        access: 'read',
        authorization: 'required',
      },
      tools,
      maxResults: 99,
    })

    expect(output.matches.map(match => match.toolName)).toEqual(['one', 'two', 'three'])
    expect(output.toolSearchQuery).toBe('select:one,two,three')
  })

  it('不返回工具池之外的名称', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'GitLab',
        access: 'read',
        authorization: 'required',
      },
      tools: [
        fakeExternalTool({
          name: 'jira-subagent',
          summary: 'Jira issues',
          source: 'integration',
        }),
      ],
    })

    expect(output).toEqual({
      matches: [],
      reason: 'no_available_capability',
      guidance: expect.any(String),
    })
  })

  it('本地 Read、Bash 和 WebFetch 不成为候选', async () => {
    const output = await discoverExternalCapabilities({
      input: {
        provider: 'local',
        access: 'read',
        authorization: 'required',
      },
      tools: [FileReadTool, BashTool, WebFetchTool],
    })

    expect(output).toEqual({
      matches: [],
      reason: 'no_available_capability',
      guidance: expect.any(String),
    })
  })
})
