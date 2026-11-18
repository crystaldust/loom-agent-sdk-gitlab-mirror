import { describe, it, expect } from 'bun:test'
import { getMcpConfigsByScope, parseMcpConfig } from '../config.js'
import { getGlobalConfig, saveGlobalConfig } from '../../../utils/config.js'

// NODE_ENV=test 下 getGlobalConfig() 读的是模块内的 TEST_GLOBAL_CONFIG_FOR_TESTING（不是磁盘缓存），
// saveGlobalConfig 是它唯一的写入口。
function setUserMcpServers(mcpServers: Record<string, unknown> | undefined): void {
  saveGlobalConfig(current => ({ ...current, mcpServers }) as never)
}

/**
 * bugs#1330：一个非法 entry 不许连坐清空整个 scope。
 *
 * 旧行为：user scope 走 parseMcpConfig 对整份 mcpServers 做一次 safeParse，任一 entry 不合 schema
 * 就 config: null → 该 scope 全部 server 消失；daemon 路径又把 errors 吞掉，用户只看到面板全空。
 */
describe('MCP user scope 逐 entry 校验', () => {
  it('坏 entry 只丢自己，同 scope 其他 server 照常可用（且产一条带 serverName 的 error）', () => {
    setUserMcpServers({
      good: { type: 'stdio', command: 'npx' },
      // command 缺失 → stdio 分支 schema 失败；也不匹配任何其他 union 变体
      broken: { type: 'stdio' },
      alsoGood: { type: 'http', url: 'https://example.test/mcp' },
    })

    const { servers, errors } = getMcpConfigsByScope('user')

    expect(Object.keys(servers).sort()).toEqual(['alsoGood', 'good'])
    expect(servers.good?.scope).toBe('user')
    expect(errors.length).toBeGreaterThan(0)
    expect(errors.some(e => e.mcpErrorMetadata?.serverName === 'broken')).toBe(true)
  })

  it('全是坏 entry 时回空表 + 报错，不静默', () => {
    setUserMcpServers({ broken: { type: 'grpc', url: 'https://example.test' } })

    const { servers, errors } = getMcpConfigsByScope('user')

    expect(servers).toEqual({})
    expect(errors.length).toBeGreaterThan(0)
  })

  it('没有 mcpServers 时回空表且不报错', () => {
    setUserMcpServers(undefined)
    expect(getGlobalConfig().mcpServers).toBeUndefined()
    expect(getMcpConfigsByScope('user')).toEqual({ servers: {}, errors: [] })
  })

  // 整份语义必须保留：doesEnterpriseMcpConfigExist 用 `config !== null` 判企业配置是否存在，
  // 若 parseMcpConfig 也改成逐 entry 容错，"全是坏 entry 的企业文件"会被判成企业模式生效，
  // 从而屏蔽所有 user scope server。
  it('parseMcpConfig 本身仍是整份语义（坏 entry → config: null）', () => {
    const result = parseMcpConfig({
      configObject: { mcpServers: { good: { type: 'stdio', command: 'npx' }, broken: { type: 'stdio' } } },
      expandVars: false,
      scope: 'enterprise',
    })
    expect(result.config).toBeNull()
    expect(result.errors.length).toBeGreaterThan(0)
  })
})
