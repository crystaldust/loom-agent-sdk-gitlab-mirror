import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { fileURLToPath } from 'url'

// LOOM PATCH 守护（codex 第 1 轮 P2）：RipgrepMode 联合的 SSOT 在 utils/ripgrep.ts，
// 但 icode 无 typecheck gate（root tsconfig 不含 resources/icode，tsc 的 TS2322 淹没在
// 数千行既有噪声里）——消费方漂移只能靠源码守护钉住：
// 1. doctorDiagnostic 必须引用 RipgrepMode 类型，不许手抄字面量联合（原始缺陷形态：
//    新增 'loom-extracted' 后 DiagnosticInfo 仍是旧三值联合）
// 2. Doctor.tsx 对每个非 system mode 必须有显式显示分支——否则新 mode 落进末支
//    `systemPath || "system"` 被错误归因成 system，误导 ripgrep 类问题的支持排障
//    （native 产物主形态 loom-extracted 曾全部错报）

const srcRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const read = (rel: string) => readFileSync(join(srcRoot, rel), 'utf8')

function ripgrepModeMembers(): string[] {
  const m = read('utils/ripgrep.ts').match(/export type RipgrepMode =([^\n]*)/)
  expect(m).not.toBeNull()
  const members = [...m![1].matchAll(/'([^']+)'/g)].map(x => x[1])
  expect(members).toContain('loom-extracted')
  return members
}

describe('RipgrepMode 消费方同步守护', () => {
  test('doctorDiagnostic 引用 RipgrepMode SSOT 而非手抄字面量联合', () => {
    const src = read('utils/doctorDiagnostic.ts')
    expect(src).toContain('RipgrepMode')
    // 手抄联合的回归形态：mode: 'system' | ...
    expect(src).not.toMatch(/mode:\s*'system'\s*\|/)
  })

  test('Doctor.tsx 对每个非 system mode 有显式显示分支', () => {
    const src = read('screens/Doctor.tsx')
    for (const mode of ripgrepModeMembers()) {
      if (mode === 'system') continue // 末支 systemPath || "system" 是 system 模式的合法兜底
      expect(src).toContain(`"${mode}"`)
    }
  })

  test('loom-extracted 分支与上游 embedded 同带 --no-config（codex 第 4 轮 P1）', () => {
    // loom-extracted 是官方 binary embedded 路径的替代，必须同样隔离用户
    // RIPGREP_CONFIG_PATH 配置——否则 --glob/--ignore/--pre 渗入内部 Grep/Glob 语义
    const src = read('utils/ripgrep.ts')
    expect(src).toMatch(/mode: 'loom-extracted',[^}]*args: \['--no-config'\]/)
  })

  test('codesign 重签路径不纳入 loom-extracted（有意排除，勿加回）', () => {
    // 提取产物按字节保留官方签名、无 quarantine，无需重签；且就地重签改变文件尺寸，
    // 会破坏 extractEmbeddedRg「尺寸一致即复用」的幂等判据（每次启动重提取+重签），
    // 多进程并发重签同一 <hash>/rg 还有写竞争。理由详见 ripgrep.ts codesign 处注释。
    const src = read('utils/ripgrep.ts')
    const codesignSection = src.slice(src.indexOf('async function codesignRipgrepIfNecessary'))
    expect(codesignSection.length).toBeGreaterThan(0)
    expect(codesignSection).not.toContain("'loom-extracted'")
  })
})
