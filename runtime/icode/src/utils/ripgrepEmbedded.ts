// LOOM PATCH: loom 嵌入 ripgrep 的运行时提取（2026-07-15 P0 修复）。
//
// 背景：我们的 native 产物是 `bun build --compile` 单文件，上游 getRipgrepConfig 三分支
// 全部不可用（无 argv0 dispatch、vendor 目录落在 Bun 虚拟盘，uv_spawn 无法执行虚拟路径），
// Grep/Glob 在所有宿主静默 ENOENT，模型退化 bash grep（慢盘 Windows 上分钟级卡死）。
//
// 方案：编译期把目标平台 rg 以 Bun asset 嵌入（src/generated/ripgrepAsset.gen.ts），
// 运行时首次使用时提取到 <LOOM_CONFIG_DIR>/bin/ripgrep/<内容哈希>/rg[.exe] 再 spawn
// 真实路径。全程 fail-soft：任何失败 logError 后返回 null，由调用方落到下一解析分支。
//
// 设计 spec：docs/specs/2026-07-15-icode-ripgrep-native-fix-design.md

import { spawnSync } from 'child_process'
import { createHash } from 'crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs'
import memoize from 'lodash-es/memoize.js'
import { join, resolve } from 'path'
import { embeddedRgPath } from '../generated/ripgrepAsset.gen.js'
import { getClaudeConfigHomeDir } from './envUtils.js'
import { logError } from './log.js'

const RG_BIN = process.platform === 'win32' ? 'rg.exe' : 'rg'

/**
 * Bun 单文件产物内嵌资产的虚拟路径（unix `/$bunfs/root/...`，Windows `B:\~BUN\root\...`）。
 * 虚拟路径可 readFileSync，但不可作为可执行文件 spawn。
 */
export function isBunVirtualPath(p: string): boolean {
  return p.includes('$bunfs') || p.includes('~BUN')
}

/**
 * 把嵌入资产提取为磁盘上的真实可执行文件，返回可 spawn 的绝对路径。
 *
 * - 目录按内容 sha256 前 16 位版本化：升级 rg 天然换目录，不同版本互不干扰
 * - 原子写：先写 `rg.<pid>.tmp` 再 rename；多进程并发竞争时（Windows rename 目标
 *   已存在会失败）落到"目标完整校验通过则采用"
 * - 缓存复用是执行面，校验必须完整：长度判据可被同长度篡改绕过、symlink 可把
 *   执行导向任意目标——复用与并发采用两条路径统一走「拒 symlink + 全量 sha256」，
 *   不通过则删除重写；删不掉（Windows 占用等）即抛出走 fail-soft 降级，绝不
 *   执行未通过校验的缓存文件（fail-closed）
 * - fail-soft：任何异常 logError 后返回 null，绝不向调用方抛出
 *
 * destRoot 参数仅为单测注入，生产统一走 resolveLoomRipgrep()。
 */
export function extractEmbeddedRg(
  assetPath: string,
  destRoot: string,
): string | null {
  try {
    const data = readFileSync(assetPath)
    const fullHash = createHash('sha256').update(data).digest('hex')
    // destRoot 钉成绝对路径：LOOM_CONFIG_DIR 可能是相对值，而返回值会被
    // resolveLoomRipgrep/getRipgrepConfig 双层 memoize——后续 process.chdir
    //（worktree 进出）会让缓存的相对路径按新 cwd 解析成 ENOENT
    const dir = join(resolve(destRoot), 'bin', 'ripgrep', fullHash.slice(0, 16))
    const dest = join(dir, RG_BIN)
    const destIsIntact = (): boolean => {
      try {
        if (lstatSync(dest).isSymbolicLink()) return false
        const cur = readFileSync(dest)
        return (
          cur.length === data.length &&
          createHash('sha256').update(cur).digest('hex') === fullHash
        )
      } catch {
        return false
      }
    }
    if (existsSync(dest)) {
      if (destIsIntact()) return dest
      // 篡改 / 损坏 / symlink：删除后按原子写路径重建
      rmSync(dest, { force: true })
    }
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `${RG_BIN}.${process.pid}.tmp`)
    writeFileSync(tmp, data, { mode: 0o755 })
    try {
      renameSync(tmp, dest)
    } catch (renameError) {
      rmSync(tmp, { force: true })
      // 并发竞争：另一进程先完成提取 → 完整校验通过才采用；否则是真实失败
      if (!destIsIntact()) {
        throw renameError
      }
    }
    if (process.platform !== 'win32') {
      chmodSync(dest, 0o755)
    }
    return dest
  } catch (error) {
    logError(error)
    return null
  }
}

/**
 * 本产物是否为 loom 嵌入 rg 的构建（gen-ripgrep-asset 接线过的编译）。
 *
 * 供 getRipgrepConfig 区分「loom 产物」与「上游官方 binary」：loom 产物即使提取
 * 失败也不得落入上游 isInBundledMode/argv0 分支——嵌入 asset 让 Bun.embeddedFiles
 * 非空，该分支会把 rg 调用自 spawn 成第二个 CLI 进程。
 */
export function hasLoomEmbeddedRg(): boolean {
  return embeddedRgPath !== null
}

/**
 * 提取/解析出的 rg 真能跑起来吗（一次性探针，随 resolveLoomRipgrep memoize）。
 *
 * 教训（2026-07-15，codex 第 5 轮）：「文件存在」≠「可执行」——ripgrep 14.1.1 官方
 * darwin 产物硬链接 Homebrew pcre2 dylib / minos 14.0，提取成功但 dyld 拒载，每次
 * Grep 报 spawn 错、模型退化 bash grep（P0 症状换个人群复现）。探针失败 fail-soft
 * 返回 null，让解析链落到 builtin / 系统 rg 兜底，坏二进制不再逐次报错。
 */
export function probeRgSpawnable(rgPath: string): boolean {
  try {
    const result = spawnSync(rgPath, ['--version'], {
      timeout: 10_000,
      stdio: 'ignore',
      windowsHide: true,
    })
    return result.status === 0
  } catch (error) {
    logError(error)
    return false
  }
}

/**
 * loom 嵌入 rg 的可 spawn 路径；无嵌入资产（dev / test / 未接 codegen 的构建）返回 null。
 *
 * dev（bun run src + 手动生成过 shim）时 `with { type: 'file' }` 返回源文件真实路径，
 * 直接 spawn 免提取；编译产物内为虚拟路径，走提取。
 */
export const resolveLoomRipgrep = memoize((): string | null => {
  const asset = embeddedRgPath
  if (!asset) return null
  try {
    const resolved =
      !isBunVirtualPath(asset) && existsSync(asset)
        ? asset
        : extractEmbeddedRg(asset, getClaudeConfigHomeDir())
    if (!resolved) return null
    if (!probeRgSpawnable(resolved)) {
      logError(
        new Error(
          `loom embedded rg extracted but not spawnable (dyld/loader rejection?): ${resolved}`,
        ),
      )
      return null
    }
    return resolved
  } catch (error) {
    logError(error)
    return null
  }
})
