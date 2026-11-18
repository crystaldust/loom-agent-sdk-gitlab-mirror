import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { execFileNoThrow, execFileNoThrowWithCwd } from '../execFileNoThrow.js'
import { runWithCwdOverride } from '../cwd.js'

// 用 process.execPath（bun / node） + -e 跨平台脚本，避免 pwd / sh / seq 这类 POSIX-only 命令——
// Windows CI 或 Windows 开发者本地 `bun test` 会因 ENOENT 全挂。
const SELF = process.execPath
const PRINT_CWD = ['-e', 'console.log(process.cwd())']
// ~2MB 输出（20000 行 × 100 字节）：> 1MB（旧 inline 默认）但 << 100MB（execa 默认），
// 用来区分「1MB 默认」与「100MB 默认」——1MB 会触发 MaxBufferError 杀进程截断，100MB 不会。
const PRINT_2MB = ['-e', 'const l="x".repeat(99);for(let i=0;i<20000;i++)console.log(l)']

describe('execFileNoThrow useCwd default', () => {
  // afterEach 清掉每个 case mkdtempSync 留下的临时目录，防反复跑 test --watch / CI 累积 /tmp 垃圾。
  const createdDirs: string[] = []
  afterEach(() => {
    while (createdDirs.length > 0) {
      const d = createdDirs.pop()
      if (d) rmSync(d, { recursive: true, force: true })
    }
  })

  const mkTmp = (prefix: string): string => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
    createdDirs.push(d)
    return d
  }

  it('uses getCwd() when no options passed', async () => {
    const dir = mkTmp('exec-cwd-')
    await runWithCwdOverride(dir, async () => {
      const { stdout, code } = await execFileNoThrow(SELF, PRINT_CWD)
      expect(code).toBe(0)
      expect(stdout.trim()).toBe(dir)
    })
  })

  it('uses getCwd() when partial options passed (regression: useCwd default was lost)', async () => {
    // 命门：调用方传 partial options 时旧实现把整个 default options 替换 → useCwd 退化为
    // undefined（falsy）→ cwd 变 undefined。本测试守护「useCwd ?? true」缺省语义。
    const dir = mkTmp('exec-cwd-partial-')
    await runWithCwdOverride(dir, async () => {
      const { stdout, code } = await execFileNoThrow(SELF, PRINT_CWD, {
        preserveOutputOnError: false,
      })
      expect(code).toBe(0)
      expect(stdout.trim()).toBe(dir)
    })
  })

  it('skips cwd when useCwd:false explicitly passed', async () => {
    // 显式 useCwd:false 不传 cwd（initialization 期循环依赖逃生口）：cwd 为 undefined →
    // execa 用进程 cwd。本测试断言至少没拿到 override 的临时目录。
    const dir = mkTmp('exec-cwd-false-')
    await runWithCwdOverride(dir, async () => {
      const { stdout, code } = await execFileNoThrow(SELF, PRINT_CWD, {
        useCwd: false,
      })
      expect(code).toBe(0)
      expect(stdout.trim()).not.toBe(dir)
    })
  })
})

describe('execFileNoThrowWithCwd maxBuffer default', () => {
  const createdDirs: string[] = []
  afterEach(() => {
    while (createdDirs.length > 0) {
      const d = createdDirs.pop()
      if (d) rmSync(d, { recursive: true, force: true })
    }
  })

  it('keeps execa-scale buffer when partial options passed (regression: maxBuffer must not drop to 1MB)', async () => {
    // 命门：partial options（仅传 cwd）时 inline 默认必须落在 execa 同量级（100MB），不能退回 1MB。
    // 旧 inline 默认 1_000_000 会让 >1MB 的大输出（git diff/ls-files/LSP/worktree 在大仓库常见）触发
    // execa MaxBufferError → 杀进程 + 截断（result.code != 0、stdout 被砍到 ~1MB）。本测试用 ~2MB 输出
    // （> 1MB 旧默认、<< 100MB execa 默认）做判别器：1MB 默认必失败截断，100MB 默认完整通过。
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'exec-buf-')))
    createdDirs.push(dir)
    const result = await execFileNoThrowWithCwd(SELF, PRINT_2MB, {
      cwd: dir,
    })
    expect(result.code).toBe(0)
    expect(result.error).toBeUndefined()
    // 2MB 输出完整保留（未被 1MB 上限截断）。
    expect(result.stdout.length).toBeGreaterThan(1_500_000)
  })
})
