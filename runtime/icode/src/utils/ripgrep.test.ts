import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { ripgrepCommand } from './ripgrep.js'

// LOOM PATCH 守护（2026-07-15 P0）：修复前 fork 无 vendor/ripgrep，getRipgrepConfig
// 的 builtin 分支返回不存在的路径，Grep 全平台静默 ENOENT。以下测试钉死：
// 1. dev/test 环境解析出的 rg 必须真实存在且可运行
// 2. 解析链顺序：loom 嵌入资产分支必须在上游 isInBundledMode 分支之前
//    （嵌入 rg 会让 Bun.embeddedFiles 非空，顺序颠倒会把 rg 调用跑成第二个 CLI）

describe('ripgrepCommand（dev/test 环境）', () => {
  test('解析出的 rg 路径真实存在（修复前：vendor 缺失 → ENOENT）', () => {
    const { rgPath } = ripgrepCommand()
    // 'rg' = 系统兜底（命令名交 OS 解析）；绝对路径则必须存在
    if (rgPath !== 'rg') {
      expect(existsSync(rgPath)).toBe(true)
    }
  })

  test('解析出的 rg 可真实执行 --version', () => {
    const { rgPath, rgArgs, argv0 } = ripgrepCommand()
    const proc = Bun.spawnSync([rgPath, ...rgArgs, '--version'], {
      ...(argv0 ? { argv0 } : {}),
    })
    expect(proc.exitCode).toBe(0)
    expect(proc.stdout.toString()).toStartWith('ripgrep ')
  })
})

describe('getRipgrepConfig 解析链顺序（源码级 drift gate）', () => {
  test('loom 嵌入资产分支在上游 embedded 分支之前', () => {
    const source = readFileSync(join(import.meta.dir, 'ripgrep.ts'), 'utf8')
    const loomBranch = source.indexOf('const loomRg = resolveLoomRipgrep()')
    const upstreamBranch = source.indexOf(
      'if (isInBundledMode() && !hasLoomEmbeddedRg())',
    )
    expect(loomBranch).toBeGreaterThan(-1)
    expect(upstreamBranch).toBeGreaterThan(-1)
    expect(loomBranch).toBeLessThan(upstreamBranch)
  })

  test('上游 embedded 分支必须带 hasLoomEmbeddedRg 门（防提取失败降级误入 argv0 自 spawn）', () => {
    // loom 产物嵌入 asset 后 Bun.embeddedFiles 非空；若上游分支不带门，
    // 提取失败（只读 home / 磁盘满）会自 spawn argv0='rg' 跑成第二个 CLI 进程
    const source = readFileSync(join(import.meta.dir, 'ripgrep.ts'), 'utf8')
    expect(source).toContain('if (isInBundledMode() && !hasLoomEmbeddedRg())')
  })
})
