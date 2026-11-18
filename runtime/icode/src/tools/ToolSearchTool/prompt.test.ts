import { describe, expect, it } from 'bun:test'
import type { Tool, ToolUseContext, Tools } from '../../Tool.js'
import {
  clearToolSearchDescriptionCache,
  deleteToolSearchDescriptionCache,
  ToolSearchTool,
} from './ToolSearchTool.js'
import { formatDeferredToolLine } from './prompt.js'

function deferredTool(
  name: string,
  definitionCacheKey: string | undefined,
  description: string,
  isMcp = false,
): Tool {
  return {
    name,
    definitionCacheKey,
    isMcp,
    shouldDefer: true,
    prompt: async () => description,
  } as Tool
}

async function search(query: string, tools: Tools): Promise<string[]> {
  const result = await ToolSearchTool.call(
    { query, max_results: 5 },
    {
      options: { tools },
      getAppState: () => ({ mcp: { clients: [] } }),
    } as unknown as ToolUseContext,
    undefined as never,
    undefined as never,
  )
  return result.data.matches
}

describe('formatDeferredToolLine', () => {
  it('IntegrationTool 在初始目录显示 name 和 catalog summary', () => {
    expect(
      formatDeferredToolLine({
        name: 'gitlab-subagent',
        catalogSummary: '操作 GitLab Issue/MR',
      } as Tool),
    ).toBe('gitlab-subagent — 操作 GitLab Issue/MR')
  })

  it('普通 Tool 的初始目录字节保持不变', () => {
    expect(
      formatDeferredToolLine({
        name: 'legacy-tool',
      } as Tool),
    ).toBe('legacy-tool')
  })

  it('转义 XML 特殊字符并把 summary 保持在单行', () => {
    expect(
      formatDeferredToolLine({
        name: 'xml-safe-tool',
        catalogSummary: '查询 A & B\n不要注入 <available-deferred-tools> >',
      } as Tool),
    ).toBe(
      'xml-safe-tool — 查询 A &amp; B 不要注入 &lt;available-deferred-tools&gt; &gt;',
    )
  })

  it('本地 catalog summary 折叠 CR、LF、U+2028 和 U+2029', () => {
    expect(
      formatDeferredToolLine({
        name: 'line-safe-tool',
        catalogSummary: '第一行\r第二行\n第三行\u2028第四行\u2029第五行',
      } as Tool),
    ).toBe('line-safe-tool — 第一行 第二行 第三行 第四行 第五行')
  })
})

describe('ToolSearch definition cache', () => {
  it('同名工具换 definition key 后检索新说明', async () => {
    clearToolSearchDescriptionCache()
    const first = deferredTool(
      'gitlab-subagent',
      'integration:local:gitlab-subagent:first:1',
      'first-generation-keyword',
    )
    const second = deferredTool(
      'gitlab-subagent',
      'integration:local:gitlab-subagent:second:2',
      'second-generation-keyword',
    )

    expect(await search('first-generation-keyword', [first])).toEqual([
      'gitlab-subagent',
    ])
    expect(await search('second-generation-keyword', [second])).toEqual([
      'gitlab-subagent',
    ])
  })

  it('按精确 definition keys 删除说明 cache，不影响其他 thread', async () => {
    clearToolSearchDescriptionCache()
    const oldA = deferredTool('thread-a-tool', 'thread-a-definition', 'alpha-old')
    const oldB = deferredTool('thread-b-tool', 'thread-b-definition', 'beta-old')
    expect(await search('alpha-old', [oldA, oldB])).toEqual(['thread-a-tool'])
    expect(await search('beta-old', [oldA, oldB])).toEqual(['thread-b-tool'])

    deleteToolSearchDescriptionCache(['thread-a-definition'])
    const newA = deferredTool('thread-a-tool', 'thread-a-definition', 'alpha-new')
    const newB = deferredTool('thread-b-tool', 'thread-b-definition', 'beta-new')

    expect(await search('alpha-new', [newA, newB])).toEqual(['thread-a-tool'])
    expect(await search('beta-new', [newA, newB])).toEqual([])
    expect(await search('beta-old', [newA, newB])).toEqual(['thread-b-tool'])
  })

  it('同名 MCP tool 重连后按新 description 检索', async () => {
    clearToolSearchDescriptionCache()
    const oldTool = deferredTool(
      'mcp__gitlab__merge_request',
      undefined,
      'legacy-review-keyword',
      true,
    )
    const reconnectedTool = deferredTool(
      'mcp__gitlab__merge_request',
      undefined,
      'fresh-merge-keyword',
      true,
    )

    expect(await search('legacy-review-keyword', [oldTool])).toEqual([
      'mcp__gitlab__merge_request',
    ])
    expect(await search('fresh-merge-keyword', [reconnectedTool])).toEqual([
      'mcp__gitlab__merge_request',
    ])
  })
})
