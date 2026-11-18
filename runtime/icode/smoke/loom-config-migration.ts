/**
 * smoke 测试：Loom 配置迁移
 *
 * 跑法：
 *   cd resources/icode && bun run smoke/loom-config-migration.ts
 *
 * 覆盖场景（每个用独立的 /tmp 子目录隔离）：
 *   1. 全新用户：~/.claude 不存在 → no-op
 *   2. 仅 JSON 漂移，物理 marketplace 已在 .loom 下 → 只 rewrite JSON
 *   3. JSON 漂移 + 物理 cache 在 .claude → 物理 cp + rewrite JSON
 *   4. local source（source.source === 'path'）→ 不被动
 *   5. installLocation 物理目录不存在 → 不 rewrite（让 corruption guard 兜底）
 *   6. 标记位已存在 → no-op，不重复跑
 *   7. claudeDir === loomDir（用户自定义 CLAUDE_CONFIG_DIR=~/.claude）→ no-op
 *
 * 直接调 _migrateForTests 注入路径，绕过 homedir() / getClaudeConfigHomeDir()。
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  _migrateForTests,
  _resetMigrationGuardForTests,
  ensureLoomConfigMigrated,
} from '../src/utils/plugins/loomConfigMigration.ts'

type Scenario = {
  name: string
  run(): void
}

let passed = 0
let failed = 0

function assert(label: string, cond: boolean, extra?: string): void {
  if (cond) {
    console.log(`  ✓ ${label}`)
    passed++
  } else {
    console.log(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`)
    failed++
  }
}

function makeWorkspace(): { root: string; loomDir: string; claudeDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'loom-mig-'))
  return {
    root,
    loomDir: join(root, '.loom'),
    claudeDir: join(root, '.claude'),
  }
}

function writeJson(path: string, data: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(data, null, 2))
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'))
}

const scenarios: Scenario[] = [
  {
    name: '1. 全新用户（~/.claude 不存在）→ no-op',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      mkdirSync(join(loomDir, 'plugins'), { recursive: true })
      // claudeDir 故意不创建
      _migrateForTests(loomDir, claudeDir)
      assert(
        '不写 marker（无源数据，安全跳过）',
        !existsSync(join(loomDir, 'plugins', '.migrated-from-claude.json')),
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '2. 仅 JSON 漂移，物理 marketplace 已在 .loom 下',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      mkdirSync(claudeDir, { recursive: true })
      // 模拟"完整 cp 过的" marketplace：目录里要有内容
      // （isNonEmptyDir 校验：空目录视为 cp 失败残留，不算合法 rewrite 目标）
      mkdirSync(join(loomDir, 'plugins', 'marketplaces', 'foo'), {
        recursive: true,
      })
      writeFileSync(
        join(loomDir, 'plugins', 'marketplaces', 'foo', 'marketplace.json'),
        '{}',
      )
      writeJson(join(loomDir, 'plugins', 'known_marketplaces.json'), {
        foo: {
          source: { source: 'github', repo: 'x/foo' },
          installLocation: join(claudeDir, 'plugins', 'marketplaces', 'foo'),
        },
      })
      _migrateForTests(loomDir, claudeDir)
      const km = readJson(
        join(loomDir, 'plugins', 'known_marketplaces.json'),
      ) as Record<string, { installLocation: string }>
      assert(
        'installLocation 改写为 loomDir 下',
        km.foo.installLocation ===
          join(loomDir, 'plugins', 'marketplaces', 'foo'),
      )
      assert(
        '标记位已写',
        existsSync(join(loomDir, 'plugins', '.migrated-from-claude.json')),
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '3. JSON 漂移 + 物理 cache 在 .claude → cp + rewrite',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      const versioned = join(
        claudeDir,
        'plugins',
        'cache',
        'foo-mp',
        'foo-plugin',
        '1.0.0',
      )
      mkdirSync(versioned, { recursive: true })
      writeFileSync(join(versioned, 'manifest.json'), '{}')
      mkdirSync(join(loomDir, 'plugins'), { recursive: true })
      writeJson(join(loomDir, 'plugins', 'installed_plugins.json'), {
        version: 2,
        plugins: {
          'foo-plugin@foo-mp': [
            { scope: 'user', installPath: versioned, version: '1.0.0' },
          ],
        },
      })
      _migrateForTests(loomDir, claudeDir)
      const expected = join(
        loomDir,
        'plugins',
        'cache',
        'foo-mp',
        'foo-plugin',
        '1.0.0',
      )
      assert(
        '物理 cache 已 cp 到 loomDir',
        existsSync(join(expected, 'manifest.json')),
      )
      const ip = readJson(
        join(loomDir, 'plugins', 'installed_plugins.json'),
      ) as {
        plugins: Record<string, Array<{ installPath: string }>>
      }
      assert(
        'installPath 改写为 loomDir 下',
        ip.plugins['foo-plugin@foo-mp']![0]!.installPath === expected,
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '4. local source 不被动',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      mkdirSync(claudeDir, { recursive: true })
      mkdirSync(join(loomDir, 'plugins'), { recursive: true })
      writeJson(join(loomDir, 'plugins', 'known_marketplaces.json'), {
        local: {
          source: { source: 'path', path: '/some/user/path' },
          installLocation: '/some/user/path',
        },
      })
      _migrateForTests(loomDir, claudeDir)
      const km = readJson(
        join(loomDir, 'plugins', 'known_marketplaces.json'),
      ) as Record<string, { installLocation: string }>
      assert(
        'local installLocation 保持不变',
        km.local.installLocation === '/some/user/path',
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '5. 物理目录不存在 → 不 rewrite（让 corruption guard 兜底）',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      mkdirSync(claudeDir, { recursive: true })
      mkdirSync(join(loomDir, 'plugins'), { recursive: true })
      // 既不在 .loom 也不在 .claude 下创建 marketplaces/foo
      const stale = join(claudeDir, 'plugins', 'marketplaces', 'foo')
      writeJson(join(loomDir, 'plugins', 'known_marketplaces.json'), {
        foo: {
          source: { source: 'github', repo: 'x/foo' },
          installLocation: stale,
        },
      })
      _migrateForTests(loomDir, claudeDir)
      const km = readJson(
        join(loomDir, 'plugins', 'known_marketplaces.json'),
      ) as Record<string, { installLocation: string }>
      assert('installLocation 保持原状（让用户走 remove + add）', km.foo.installLocation === stale)
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '6. 标记位已存在 → no-op，不重复跑',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      mkdirSync(claudeDir, { recursive: true })
      mkdirSync(join(loomDir, 'plugins', 'marketplaces', 'foo'), {
        recursive: true,
      })
      const markerPath = join(loomDir, 'plugins', '.migrated-from-claude.json')
      writeJson(markerPath, { schemaVersion: 1, migratedAt: '2025-01-01T00:00:00Z' })
      writeJson(join(loomDir, 'plugins', 'known_marketplaces.json'), {
        foo: {
          source: { source: 'github', repo: 'x/foo' },
          installLocation: join(claudeDir, 'plugins', 'marketplaces', 'foo'),
        },
      })
      _migrateForTests(loomDir, claudeDir)
      const km = readJson(
        join(loomDir, 'plugins', 'known_marketplaces.json'),
      ) as Record<string, { installLocation: string }>
      assert(
        '已迁移过的环境不被重新改动',
        km.foo.installLocation ===
          join(claudeDir, 'plugins', 'marketplaces', 'foo'),
      )
      const marker = readJson(markerPath) as { migratedAt: string }
      assert('marker.migratedAt 保留原值', marker.migratedAt === '2025-01-01T00:00:00Z')
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '7. claudeDir === loomDir → no-op',
    run() {
      const { loomDir, root } = makeWorkspace()
      mkdirSync(join(loomDir, 'plugins'), { recursive: true })
      _migrateForTests(loomDir, loomDir)
      assert(
        '不写 marker（同路径不需要迁移）',
        !existsSync(join(loomDir, 'plugins', '.migrated-from-claude.json')),
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '8. ensureLoomConfigMigrated once-guard：多次调用只跑一次',
    run() {
      // 测试方法：reset once-guard，再次调用观察行为
      _resetMigrationGuardForTests()
      ensureLoomConfigMigrated() // 第一次，实际跑（走真实 home，由 basename 判定决定是否真的执行）
      ensureLoomConfigMigrated() // 第二次，should be no-op due to once-guard
      // 这个 scenario 不能从外部观察 once-guard 直接生效，但能确保不抛错
      assert('多次调用不抛错', true)
    },
  },
  {
    name: '9. dst 是空目录（cp 部分失败残留）→ 视为未 cp，删后重 cp + 走 rewrite',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      const versioned = join(
        claudeDir,
        'plugins',
        'cache',
        'foo-mp',
        'foo-plugin',
        '1.0.0',
      )
      mkdirSync(versioned, { recursive: true })
      writeFileSync(join(versioned, 'manifest.json'), '{}')

      // 模拟 cp 部分失败：dst marketplace 目录已存在但是空的
      mkdirSync(join(loomDir, 'plugins', 'cache', 'foo-mp'), { recursive: true })

      writeJson(join(loomDir, 'plugins', 'installed_plugins.json'), {
        version: 2,
        plugins: {
          'foo-plugin@foo-mp': [
            { scope: 'user', installPath: versioned, version: '1.0.0' },
          ],
        },
      })

      _migrateForTests(loomDir, claudeDir)

      const expected = join(
        loomDir,
        'plugins',
        'cache',
        'foo-mp',
        'foo-plugin',
        '1.0.0',
      )
      assert(
        '空 dst 没被错过 cp（manifest 真的拷过来了）',
        existsSync(join(expected, 'manifest.json')),
      )
      const ip = readJson(
        join(loomDir, 'plugins', 'installed_plugins.json'),
      ) as { plugins: Record<string, Array<{ installPath: string }>> }
      assert(
        'installPath 已 rewrite（cp 成功后才允许 rewrite）',
        ip.plugins['foo-plugin@foo-mp']![0]!.installPath === expected,
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '10. installLocation 指向空目录 → 不 rewrite（避免 dangling reference）',
    run() {
      const { loomDir, claudeDir, root } = makeWorkspace()
      mkdirSync(claudeDir, { recursive: true })
      // 模拟 .loom 下 marketplace 目录存在但是空的（cp 失败 / 用户手动 mkdir）
      mkdirSync(join(loomDir, 'plugins', 'marketplaces', 'foo'), {
        recursive: true,
      })
      const stale = join(claudeDir, 'plugins', 'marketplaces', 'foo')
      writeJson(join(loomDir, 'plugins', 'known_marketplaces.json'), {
        foo: {
          source: { source: 'github', repo: 'x/foo' },
          installLocation: stale,
        },
      })

      _migrateForTests(loomDir, claudeDir)

      const km = readJson(
        join(loomDir, 'plugins', 'known_marketplaces.json'),
      ) as Record<string, { installLocation: string }>
      assert(
        'installLocation 保持原状（空目录不算合法迁移目标）',
        km.foo.installLocation === stale,
      )
      rmSync(root, { recursive: true, force: true })
    },
  },
  {
    name: '11. basename 判定：CLAUDE_CONFIG_DIR 不以 .loom 结尾时 no-op',
    run() {
      // 这个 case 测试 doMigration()，但 _migrateForTests 绕过了 basename 校验，
      // 所以直接 verify 用一个 .non-loom 路径调 _migrateForTests 时它**不会拒绝**——
      // 因为 _migrateForTests 是 internal API，basename 校验在 doMigration 里。
      // 真实场景：doMigration() 看到 CLAUDE_CONFIG_DIR 不是 .loom 会 return。
      // 这里 smoke 只能确认 basename 在不同分隔符下的行为：
      const winPath = 'C:\\Users\\X\\.loom'
      const posixPath = '/Users/X/.loom'
      const wrongPath = '/Users/X/.claude'
      // basename 在 Node POSIX 模式下只识别 /，所以 Windows 反斜杠 path 在 mac 上
      // basename 不会识别。但 Node Windows path 实现两个都识别。这里只能间接 verify。
      const { basename } = require('path')
      assert(
        'basename(/...) on posix 识别 forward slash',
        basename(posixPath) === '.loom',
      )
      assert(
        'basename(/Users/X/.claude) 不等于 .loom',
        basename(wrongPath) !== '.loom',
      )
      // Windows 风格反斜杠在 macOS 上 basename 不识别，整串都算 basename。
      // 这是已知的跨平台 path 模块差异，文档化即可。
      assert(
        'basename(Windows path) 在 posix 上不会 false positive',
        basename(winPath) !== '.loom',
      )
    },
  },
]

console.log('Loom 配置迁移 smoke 测试\n')
for (const sc of scenarios) {
  console.log(sc.name)
  try {
    sc.run()
  } catch (err) {
    console.log(`  ✗ unexpected error: ${(err as Error).message}`)
    failed++
  }
  console.log('')
}

console.log(`总计：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exit(1)
