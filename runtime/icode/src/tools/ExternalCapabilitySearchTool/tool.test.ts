import { describe, expect, it } from 'bun:test'
import { ExternalCapabilitySearchTool } from './ExternalCapabilitySearchTool.js'
import { contextWithTools, fakeExternalTool } from './testHelpers.js'

describe('ExternalCapabilitySearchTool', () => {
  it('是常驻、并发安全、只读且不生成 tool_reference', async () => {
    expect(ExternalCapabilitySearchTool.alwaysLoad).toBe(true)
    expect(ExternalCapabilitySearchTool.isConcurrencySafe({} as never)).toBe(
      true,
    )
    expect(ExternalCapabilitySearchTool.isReadOnly({} as never)).toBe(true)

    const result = await ExternalCapabilitySearchTool.call(
      { provider: 'Jira', capability: 'issue read', access: 'read', authorization: 'required' },
      contextWithTools([
        fakeExternalTool({
          name: 'jira-work-items',
          summary: 'Jira issue query',
          source: 'integration',
        }),
      ]),
      undefined as never,
      undefined as never,
    )
    const block = ExternalCapabilitySearchTool.mapToolResultToToolResultBlockParam(
      result.data,
      'tool-use-1',
    )
    expect(typeof block.content).toBe('string')
    expect(JSON.stringify(block)).not.toContain('tool_reference')
  })

  it.each([
    [{ provider: 'x', access: 'read', authorization: 'required' }],
    [{ provider: '', capability: 'read', access: 'read', authorization: 'required' }],
    [{ provider: 'x', capability: 'read', access: 'execute', authorization: 'required' }],
    [{ provider: 'x', capability: 'read', access: 'read', authorization: 'sometimes' }],
    [
      {
        provider: 'x',
        capability: 'read',
        access: 'read',
        authorization: 'required',
        extra: true,
      },
    ],
  ])('输入 schema 拒绝无效输入 %#', input => {
    expect(ExternalCapabilitySearchTool.inputSchema.safeParse(input).success).toBe(
      false,
    )
  })

  it('输入 schema 限制 provider 最长 200 字符', () => {
    expect(
      ExternalCapabilitySearchTool.inputSchema.safeParse({
        provider: 'x'.repeat(201),
        capability: 'read',
        access: 'read',
        authorization: 'required',
      }).success,
    ).toBe(false)
  })

  it('说明限定外部授权系统并给出 ToolSearch 执行约定', async () => {
    const description = await ExternalCapabilitySearchTool.description(
      {} as never,
      {} as never,
    )

    expect(description).toContain('登录')
    expect(description).toContain('组织授权')
    expect(description).toContain('企业内网')
    expect(description).toContain('公开网页')
    expect(description).toContain('本地代码')
    expect(description).toContain('文件')
    expect(description).toContain('Git')
    expect(description).toContain('Shell')
    expect(description).toContain('provider')
    expect(description).toContain('capability')
    expect(description).toContain('access')
    expect(description).toContain('不是权限边界')
    expect(description).toContain('ToolSearch')
    expect(description).toContain('select')
  })
})
