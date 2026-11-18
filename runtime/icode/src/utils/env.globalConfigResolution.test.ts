import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { getGlobalClaudeFile } from './env.js'

// 全局配置文件解析顺序（LOOM PATCH，spec 2026-07-30 §5）。
//
// getGlobalClaudeFile 是内核真源：utils/config.ts 与 services/mcp/utils.ts 的 20 处引用
// 全部走它，且 config.ts 里多处 `file === getGlobalClaudeFile()` 相等比较（含
// wouldLoseAuthState 的 auth 保护）依赖它的返回值。顺序任何一级被改动或写反，都会让
// 存量用户读不到自己的配置或掉登录，而这一层此前没有任何单测。
//
// 宿主侧 packages/loom-config globalConfigPath() 必须与本文件断言的顺序逐分支等价 ——
// 两边不一致 = 面板读写的文件与 CLI 实际读的不是同一个（静默故障）。
describe('getGlobalClaudeFile 解析顺序', () => {
  let dir: string
  let prevConfigDir: string | undefined
  let prevCustomOauth: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'icode-cfgpath-'))
    mkdirSync(dir, { recursive: true })
    prevConfigDir = process.env.LOOM_CONFIG_DIR
    prevCustomOauth = process.env.LOOM_CUSTOM_OAUTH_URL
    process.env.LOOM_CONFIG_DIR = dir
    delete process.env.LOOM_CUSTOM_OAUTH_URL
    getGlobalClaudeFile.cache?.clear?.()
  })

  afterEach(() => {
    if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
    else process.env.LOOM_CONFIG_DIR = prevConfigDir
    if (prevCustomOauth === undefined) delete process.env.LOOM_CUSTOM_OAUTH_URL
    else process.env.LOOM_CUSTOM_OAUTH_URL = prevCustomOauth
    getGlobalClaudeFile.cache?.clear?.()
    rmSync(dir, { recursive: true, force: true })
  })

  test('全新安装用新品牌名 .loom.json', () => {
    expect(getGlobalClaudeFile()).toBe(join(dir, '.loom.json'))
  })

  test('只有 legacy .loom.json 时继续用它（既有者优先、不搬家）', () => {
    writeFileSync(join(dir, '.loom.json'), '{}')
    expect(getGlobalClaudeFile()).toBe(join(dir, '.loom.json'))
  })

  test('新旧并存时新名优先', () => {
    writeFileSync(join(dir, '.loom.json'), '{}')
    writeFileSync(join(dir, '.loom.json'), '{}')
    expect(getGlobalClaudeFile()).toBe(join(dir, '.loom.json'))
  })

  test('.config.json 优先级最高（上游更早一次改名的 legacy fallback）', () => {
    writeFileSync(join(dir, '.config.json'), '{}')
    writeFileSync(join(dir, '.loom.json'), '{}')
    writeFileSync(join(dir, '.loom.json'), '{}')
    expect(getGlobalClaudeFile()).toBe(join(dir, '.config.json'))
  })

  test('custom-oauth 后缀独立成对解析，不与 prod 交叉', () => {
    process.env.LOOM_CUSTOM_OAUTH_URL = 'https://oauth.example'
    getGlobalClaudeFile.cache?.clear?.()
    // prod 的文件存在也不该被 custom-oauth 选中
    writeFileSync(join(dir, '.loom.json'), '{}')
    expect(getGlobalClaudeFile()).toBe(join(dir, '.loom-custom-oauth.json'))

    writeFileSync(join(dir, '.claude-custom-oauth.json'), '{}')
    getGlobalClaudeFile.cache?.clear?.()
    expect(getGlobalClaudeFile()).toBe(join(dir, '.claude-custom-oauth.json'))
  })

  test('结果被 memoize：同进程内多次调用稳定（watchFile 绑定依赖这一点）', () => {
    const first = getGlobalClaudeFile()
    // 解析后才出现的 legacy 文件不该让同进程改主意，否则读一个文件写另一个
    writeFileSync(join(dir, '.loom.json'), '{}')
    expect(getGlobalClaudeFile()).toBe(first)
  })
})
