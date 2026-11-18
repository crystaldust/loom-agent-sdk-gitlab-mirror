/**
 * Loom-only: 一次性迁移 ~/.loom → ~/.loom 配置目录的路径漂移
 *
 * 背景：Loom fork 通过环境变量 `LOOM_CONFIG_DIR=~/.loom` 让本 binary 用 .loom
 * 做配置根。如果用户先用过原版 Loom，~/.loom/plugins/ 下会有数据；
 * 切到 Loom 后 ~/.loom/plugins/{known_marketplaces.json,installed_plugins.json}
 * 里 JSON 字段还指向 .claude 绝对路径 —— marketplace 的 corruption guard 会
 * 报 "corrupted installLocation"，且 plugin 本体 cache 依赖 .claude 目录残留。
 *
 * 本模块在 binary 启动首次访问 plugin 系统时一次性跑迁移：
 *   1. 物理 cp 缺失的 ~/.loom/plugins/cache/<X> → ~/.loom/plugins/cache/<X>
 *   2. rewrite known_marketplaces.json 的 installLocation
 *   3. rewrite installed_plugins.json 的 installPath
 *   4. 写标记 ~/.loom/plugins/.migrated-from-claude.json
 *
 * 设计要点：
 * - 同步实现（fs.*Sync）。首次冷启动 +2-3s 的 cp 是一次性事件，标记位幂等。
 *   做异步会让 loadInstalledPluginsV2（sync）无法接入。
 * - 不抛错：任何步骤失败都 log 并继续。binary 启动不能被这个阻塞。
 * - 路径识别用 basename + fs.statSync 验证，不靠 ".loom" 字符串硬比对，
 *   这样 LOOM_CONFIG_DIR 被用户自定义的场景也能容错（gh-30794 兼容）。
 * - 三个产品入口（终端 loom-cli / macOS VSCode 扩展 / Windows VS 插件）都通过
 *   spawn 同一个 icode binary 进入，所以放在 binary 内做就能覆盖全部入口。
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'fs'
import { homedir } from 'os'
import { basename, join, resolve, sep } from 'path'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { logForDebugging } from '../debug.js'
import { errorMessage } from '../errors.js'
import { getClaudeConfigHomeDir } from '../envUtils.js'

const MIGRATION_SCHEMA_VERSION = 1

let migrationRan = false

/**
 * 进程级 once 守卫：保证多次调用只跑一次迁移逻辑。
 *
 * 接入位置：loadKnownMarketplacesConfig 和 loadInstalledPluginsV2 的入口。
 * 两者都有自身的内存缓存，所以本函数实际只在 binary 启动后首次访问 plugin
 * 数据时跑一次。
 */
export function ensureLoomConfigMigrated(): void {
  if (migrationRan) return
  migrationRan = true
  try {
    doMigration()
  } catch (err) {
    // 不 rethrow：迁移失败不应该 break binary 启动。降级到原 corruption guard。
    logForDebugging(
      `${LOOM_PRODUCT_NAME} config migration failed (non-fatal): ${errorMessage(err)}`,
      { level: 'error' },
    )
  }
}

function doMigration(): void {
  const loomDir = getClaudeConfigHomeDir()

  // 仅当 LOOM_CONFIG_DIR 真的指向某个 ".loom" 目录时才迁移：
  // 用户可能用自定义 LOOM_CONFIG_DIR=/path/X，那不属于本套逻辑。
  //
  // 用 basename 而非 endsWith(`${sep}.loom`)：跨平台的 sep 不同（Windows `\` /
  // posix `/`），但用户写 LOOM_CONFIG_DIR 时可能混用（如 Windows 写 `C:/Users/X/.loom`
  // 而非 `C:\Users\X\.loom`）。basename() 内部会 normalize 两种分隔符。
  if (basename(loomDir) !== '.loom') {
    return
  }

  const claudeDir = join(homedir(), '.loom')
  runMigration(loomDir, claudeDir)
}

/**
 * 迁移核心逻辑。无 once-guard、无 endsWith 校验。
 * 生产由 doMigration() 包装调用，测试用 _migrateForTests() 直接注入路径调用。
 */
function runMigration(loomDir: string, claudeDir: string): void {
  if (claudeDir === loomDir) return
  if (!isExistingDir(claudeDir)) return

  const loomPlugins = join(loomDir, 'plugins')
  const marker = join(loomPlugins, '.migrated-from-claude.json')

  if (existsSync(marker)) return

  // .loom/plugins/ 不存在时也走一遍（创建 marker），避免下次启动重复探测
  ensureDir(loomPlugins)

  // cache 和 marketplaces 必须都 cp：rewriteKnownMarketplaces 的 deriveLoomPath
  // 在 candidate 非空时才 rewrite，candidate 是 ~/.loom/plugins/marketplaces/<X>，
  // 如果不先 cp 进来，rewrite 会被 isNonEmptyDir 拦掉，corruption 仍报。
  const physicalCacheCopied = migrateCacheDirs(claudeDir, loomPlugins)
  const physicalMarketplacesCopied = migrateMarketplaceDirs(claudeDir, loomPlugins)
  const km = rewriteKnownMarketplaces(loomPlugins)
  const ip = rewriteInstalledPlugins(loomPlugins)

  // 字段名 physicalCacheCopied / physicalMarketplacesCopied 与应急脚本
  // packages/loom-cli/scripts/fix-loom-plugin-paths.mjs 保持一致，让 --restore 能正确
  // 识别 binary 写的 marker 并按需回滚 cp 出来的目录。
  writeMarker(marker, {
    physicalCacheCopied,
    physicalMarketplacesCopied,
    knownMarketplacesRewrites: km,
    installedPluginsRewrites: ip,
  })

  if (
    physicalCacheCopied.length > 0 ||
    physicalMarketplacesCopied.length > 0 ||
    km > 0 ||
    ip > 0
  ) {
    logForDebugging(
      `${LOOM_PRODUCT_NAME} config migration: cache=${physicalCacheCopied.length}, ` +
        `marketplaces=${physicalMarketplacesCopied.length}, ` +
        `known_marketplaces rewrites=${km}, installed_plugins rewrites=${ip}`,
      { level: 'info' },
    )
  }
}

function migrateCacheDirs(claudeDir: string, loomPlugins: string): string[] {
  return migrateSubdir(claudeDir, loomPlugins, 'cache')
}

function migrateMarketplaceDirs(claudeDir: string, loomPlugins: string): string[] {
  return migrateSubdir(claudeDir, loomPlugins, 'marketplaces')
}

/**
 * 物理 cp ~/.loom/plugins/<subdir>/<X> → ~/.loom/plugins/<subdir>/<X>。
 * 对 cache / marketplaces 共用一份实现，避免拷贝粘贴漂移。
 */
function migrateSubdir(
  claudeDir: string,
  loomPlugins: string,
  subdirName: 'cache' | 'marketplaces',
): string[] {
  const claudeSubdir = join(claudeDir, 'plugins', subdirName)
  if (!isExistingDir(claudeSubdir)) return []

  const loomSubdir = join(loomPlugins, subdirName)
  ensureDir(loomSubdir)

  const copied: string[] = []
  let entries: ReturnType<typeof readdirSync>
  try {
    entries = readdirSync(claudeSubdir, { withFileTypes: true })
  } catch (err) {
    logForDebugging(
      `${LOOM_PRODUCT_NAME} migration: readdir ${claudeSubdir} failed: ${errorMessage(err)}`,
      { level: 'warn' },
    )
    return copied
  }

  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const src = join(claudeSubdir, ent.name)
    const dst = join(loomSubdir, ent.name)

    // 跳过 only when dst 已存在且非空（说明之前 cp 完整过，不再动）。
    // dst 存在但空（部分失败 / 用户手动 mkdir 残留）→ 视为未 cp，删了重 cp。
    // 不这样的话 rewrite 阶段会让 installPath 指向空目录 → plugin loader 找不到。
    if (existsSync(dst)) {
      let dstNonEmpty = true
      try {
        dstNonEmpty = readdirSync(dst).length > 0
      } catch {
        // readdir 失败（dst 不是 dir 或权限问题）→ 当作 non-empty 跳过，安全默认
        continue
      }
      if (dstNonEmpty) continue
      try {
        rmdirSync(dst)
      } catch {
        // 删空目录失败（race 或权限）→ 下面 cpSync 会 EEXIST，被外层 catch 接住
      }
    }

    try {
      cpSync(src, dst, {
        recursive: true,
        force: false,
        preserveTimestamps: true,
      })
      copied.push(ent.name)
    } catch (err) {
      logForDebugging(
        `${LOOM_PRODUCT_NAME} migration: cp ${src} → ${dst} failed: ${errorMessage(err)}`,
        { level: 'warn' },
      )
    }
  }
  return copied
}

function rewriteKnownMarketplaces(loomPlugins: string): number {
  const file = join(loomPlugins, 'known_marketplaces.json')
  if (!existsSync(file)) return 0

  const marketplacesDir = join(loomPlugins, 'marketplaces')
  const config = readJsonOrNull(file)
  if (!config || typeof config !== 'object') return 0

  let dirty = 0
  for (const entry of Object.values(config as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    if (typeof e.installLocation !== 'string') continue
    // 跳过 local source — 那是用户主动指定的本地路径
    const src = e.source as { source?: unknown } | undefined
    if (src && src.source === 'path') continue
    const newLoc = deriveLoomPath(e.installLocation, marketplacesDir, 'marketplaces')
    if (!newLoc) continue
    e.installLocation = newLoc
    dirty++
  }

  if (dirty > 0) writeJsonAtomic(file, config)
  return dirty
}

function rewriteInstalledPlugins(loomPlugins: string): number {
  const file = join(loomPlugins, 'installed_plugins.json')
  if (!existsSync(file)) return 0

  const cacheDir = join(loomPlugins, 'cache')
  const config = readJsonOrNull(file)
  if (!config || typeof config !== 'object') return 0

  const plugins = (config as { plugins?: unknown }).plugins
  if (!plugins || typeof plugins !== 'object') return 0

  let dirty = 0
  for (const installs of Object.values(plugins as Record<string, unknown>)) {
    if (!Array.isArray(installs)) continue
    for (const install of installs) {
      if (!install || typeof install !== 'object') continue
      const e = install as Record<string, unknown>
      if (typeof e.installPath !== 'string') continue
      const newPath = deriveLoomPath(e.installPath, cacheDir, 'cache')
      if (!newPath) continue
      e.installPath = newPath
      dirty++
    }
  }

  if (dirty > 0) writeJsonAtomic(file, config)
  return dirty
}

/**
 * 把 oldAbs 中漂离当前 loomBaseDir 的路径换成 loomBaseDir 下对应子路径。
 * - 已经在 loomBaseDir 下 → null（无需 rewrite）
 * - 路径结构匹配不上 plugins/{marker}/<suffix> → null（不要乱改）
 * - 候选新路径物理目录不存在 → null（避免 dangling reference；让 corruption
 *   guard 报错引导 remove + add 重新装）
 */
function deriveLoomPath(
  oldAbs: string,
  loomBaseDir: string,
  marker: 'marketplaces' | 'cache',
): string | null {
  const oldResolved = resolve(oldAbs)
  const baseResolved = resolve(loomBaseDir)
  if (
    oldResolved === baseResolved ||
    oldResolved.startsWith(baseResolved + sep)
  ) {
    return null
  }

  const needle = `${sep}plugins${sep}${marker}${sep}`
  const idx = oldResolved.indexOf(needle)
  if (idx === -1) return null
  const suffix = oldResolved.slice(idx + needle.length)
  const candidate = join(baseResolved, suffix)

  // 必须是非空目录：空目录可能是 cp 部分失败的残留，rewrite 后 plugin loader
  // 仍然找不到内容 → dangling reference。让 corruption guard 兜底引导用户 remove+add。
  if (!isNonEmptyDir(candidate)) return null
  return candidate
}

function readJsonOrNull(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch (err) {
    logForDebugging(
      `${LOOM_PRODUCT_NAME} migration: reading ${path} failed: ${errorMessage(err)}`,
      { level: 'warn' },
    )
    return null
  }
}

function writeJsonAtomic(path: string, data: unknown): void {
  const tmp = `${path}.tmp-${Date.now()}-${process.pid}`
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, path)
  } catch (err) {
    logForDebugging(
      `${LOOM_PRODUCT_NAME} migration: writing ${path} failed: ${errorMessage(err)}`,
      { level: 'warn' },
    )
  }
}

function writeMarker(
  path: string,
  summary: {
    physicalCacheCopied: string[]
    physicalMarketplacesCopied: string[]
    knownMarketplacesRewrites: number
    installedPluginsRewrites: number
  },
): void {
  const data = {
    schemaVersion: MIGRATION_SCHEMA_VERSION,
    migratedAt: new Date().toISOString(),
    runtime: { node: process.version, platform: process.platform },
    summary,
  }
  writeJsonAtomic(path, data)
}

function isExistingDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function isNonEmptyDir(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false
    return readdirSync(path).length > 0
  } catch {
    return false
  }
}

function ensureDir(path: string): void {
  if (existsSync(path)) return
  try {
    mkdirSync(path, { recursive: true, mode: 0o700 })
  } catch (err) {
    logForDebugging(
      `${LOOM_PRODUCT_NAME} migration: mkdir ${path} failed: ${errorMessage(err)}`,
      { level: 'warn' },
    )
  }
}

/** 测试用：重置 once-guard，让下次调 ensureLoomConfigMigrated 重新跑 */
export function _resetMigrationGuardForTests(): void {
  migrationRan = false
}

/** 测试用：直接注入路径，绕过 homedir() / getClaudeConfigHomeDir() / once-guard */
export function _migrateForTests(loomDir: string, claudeDir: string): void {
  runMigration(loomDir, claudeDir)
}
