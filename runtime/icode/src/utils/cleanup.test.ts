import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  utimes,
  writeFile,
} from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import * as sessionStorageModule from './sessionStorage.js'
import * as stateModule from '../bootstrap/state.js'
import { cleanupOldSessionFiles } from './cleanup.js'
import { TOOL_RESULTS_SUBDIR } from './toolResultStorage.js'
import { USER_INPUTS_SUBDIR } from './userInputStorage.js'

// spyOn + afterAll mockRestore, not mock.module: mock.module patches the
// module at process scope and never reverts, which would leak into other
// test files that import sessionStorage.js for real. spyOn only intercepts
// this one named export via its ESM live binding — same pattern as
// userInputStorage.test.ts's spy on toolResultStorage's getSessionDir.
let projectsDir: string

const projectsDirSpy = spyOn(
  sessionStorageModule,
  'getProjectsDir',
).mockImplementation((() => projectsDir) as never)

// 当前会话 id 替身：cleanupOldSessionFiles 会跳过它，用例要能同时造「活跃」与
// 「非活跃」两个 session 目录做对照。
let currentSessionId = '__none__'
const sessionIdSpy = spyOn(stateModule, 'getSessionId').mockImplementation(
  (() => currentSessionId) as never,
)

afterAll(() => {
  projectsDirSpy.mockRestore()
  sessionIdSpy.mockRestore()
})

// Use real fs + a real tmp dir (like userInputStorage.test.ts) rather than
// an injected fsImpl double — cleanupOldSessionFiles pulls its own
// getFsImplementation() internally, so a real filesystem is the cleanest way
// to exercise it end to end.

// Ages picked to be unambiguous regardless of the actual cleanupPeriodDays
// setting in effect for this test run (default 30 days): 400 days is older
// than any sane retention window, and "now" is never before any cutoff.
const OLD_DAYS_AGO = 400
const NOW = new Date()

async function writeFileWithAge(
  filePath: string,
  daysAgo: number,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, 'content')
  const mtime =
    daysAgo === 0
      ? NOW
      : new Date(NOW.getTime() - daysAgo * 24 * 60 * 60 * 1000)
  await utimes(filePath, mtime, mtime)
}

describe('cleanupOldSessionFiles', () => {
  let projectDir: string

  beforeEach(async () => {
    projectsDir = await mkdtemp(join(tmpdir(), 'cleanup-sessions-'))
    projectDir = join(projectsDir, 'proj1')
    await mkdir(projectDir, { recursive: true })
    currentSessionId = '__none__'
  })

  it('cleans up a session that has only tool-results (no user-inputs) — existing behavior must not regress', async () => {
    const sessionDir = join(projectDir, 'sessionA')
    const oldToolResult = join(sessionDir, TOOL_RESULTS_SUBDIR, 'old.txt')
    await writeFileWithAge(oldToolResult, OLD_DAYS_AGO)

    const result = await cleanupOldSessionFiles()

    expect(result).toEqual({ messages: 1, errors: 0 })
    expect(await pathExists(sessionDir)).toBe(false)
  })

  it('cleans up a session that has only user-inputs (no tool-results) — the missing-tool-results continue must not skip it', async () => {
    const sessionDir = join(projectDir, 'sessionB')
    const oldUserInput = join(sessionDir, USER_INPUTS_SUBDIR, 'uuid-1.txt')
    await writeFileWithAge(oldUserInput, OLD_DAYS_AGO)

    const result = await cleanupOldSessionFiles()

    // Under the old control flow, readdir(tool-results) throws ENOENT and
    // the loop `continue`s past this session entirely — user-inputs/uuid-1.txt
    // would never be visited (messages stays 0) and sessionDir would survive
    // (tryRmdir fails because user-inputs/ is still non-empty).
    expect(result).toEqual({ messages: 1, errors: 0 })
    expect(await pathExists(sessionDir)).toBe(false)
  })

  it('cleans up both subdirs independently when a session has both, preserving fresh files in each', async () => {
    const sessionDir = join(projectDir, 'sessionC')
    const oldToolResult = join(sessionDir, TOOL_RESULTS_SUBDIR, 'old-tool.txt')
    const newToolResult = join(sessionDir, TOOL_RESULTS_SUBDIR, 'new-tool.txt')
    const oldUserInput = join(sessionDir, USER_INPUTS_SUBDIR, 'old-input.txt')
    const newUserInput = join(sessionDir, USER_INPUTS_SUBDIR, 'new-input.txt')
    await writeFileWithAge(oldToolResult, OLD_DAYS_AGO)
    await writeFileWithAge(newToolResult, 0)
    await writeFileWithAge(oldUserInput, OLD_DAYS_AGO)
    await writeFileWithAge(newUserInput, 0)

    const result = await cleanupOldSessionFiles()

    expect(result).toEqual({ messages: 2, errors: 0 })
    expect(await pathExists(oldToolResult)).toBe(false)
    expect(await pathExists(oldUserInput)).toBe(false)
    expect(await pathExists(newToolResult)).toBe(true)
    expect(await pathExists(newUserInput)).toBe(true)
    // Non-empty subdirs and the session dir itself must survive
    expect(await pathExists(sessionDir)).toBe(true)
  })

  it('is a no-op for a session with neither subdir populated', async () => {
    const sessionDir = join(projectDir, 'sessionD')
    await mkdir(sessionDir, { recursive: true })

    const result = await cleanupOldSessionFiles()

    expect(result).toEqual({ messages: 0, errors: 0 })
    // Empty session dir (no subdirs at all) should still be removed
    expect(await pathExists(sessionDir)).toBe(false)
  })

  // Nested tool-results/<toolName>/ subdirectory branch (toolEntry.isDirectory()
  // in cleanupOldSessionFiles). This branch was re-indented into `if (toolDirs)`
  // and had tryRmdir(toolResultsDir)'s position change in the same refactor that
  // added user-inputs/ — zero test coverage before, so a regression here would
  // have gone unnoticed.
  it('cleans up an old file inside a nested tool-results/<toolName>/ subdirectory and removes the now-empty subdirectory', async () => {
    const sessionDir = join(projectDir, 'sessionE')
    const toolDir = join(sessionDir, TOOL_RESULTS_SUBDIR, 'toolNameA')
    const oldNestedFile = join(toolDir, 'old.txt')
    await writeFileWithAge(oldNestedFile, OLD_DAYS_AGO)

    const result = await cleanupOldSessionFiles()

    expect(result).toEqual({ messages: 1, errors: 0 })
    expect(await pathExists(oldNestedFile)).toBe(false)
    expect(await pathExists(toolDir)).toBe(false)
    // Nothing else left in the session — the whole tree is removed
    expect(await pathExists(sessionDir)).toBe(false)
  })

  it('preserves a nested tool-results/<toolName>/ subdirectory that still has a fresh file', async () => {
    const sessionDir = join(projectDir, 'sessionF')
    const toolDir = join(sessionDir, TOOL_RESULTS_SUBDIR, 'toolNameB')
    const oldNestedFile = join(toolDir, 'old.txt')
    const freshNestedFile = join(toolDir, 'new.txt')
    await writeFileWithAge(oldNestedFile, OLD_DAYS_AGO)
    await writeFileWithAge(freshNestedFile, 0)

    const result = await cleanupOldSessionFiles()

    expect(result).toEqual({ messages: 1, errors: 0 })
    expect(await pathExists(oldNestedFile)).toBe(false)
    expect(await pathExists(freshNestedFile)).toBe(true)
    expect(await pathExists(toolDir)).toBe(true)
    expect(await pathExists(sessionDir)).toBe(true)
  })

  // 一个不可读的 user-inputs/ 目录（共享 home 上的 umask 误设、EMFILE 突发）会让
  // 它底下的文件永远逃出保留窗口。把 readdir 的错一律当成「目录不存在」吞掉，
  // 返回值与正常情况完全一样（messages:0, errors:0），运维侧无从区分。
  // 同文件的 cleanupOldFilesInDirectory 是区分 ENOENT 的，这里对位。
  it('counts an unreadable user-inputs dir as an error instead of silently skipping it', async () => {
    const sessionDir = join(projectDir, 'sessionG')
    const userInputsDir = join(sessionDir, USER_INPUTS_SUBDIR)
    await writeFileWithAge(join(userInputsDir, 'old.txt'), OLD_DAYS_AGO)
    await chmod(userInputsDir, 0o000)

    try {
      // 前提自证：这个 chmod 真的让 readdir 抛错（root 下 0o000 依然可读，
      // 那种环境里这条用例测不到东西，应当显式跳过而不是假绿）
      let readdirThrows = false
      try {
        await readdir(userInputsDir)
      } catch {
        readdirThrows = true
      }
      if (!readdirThrows) return

      const result = await cleanupOldSessionFiles()
      expect(result.errors).toBe(1)
    } finally {
      await chmod(userInputsDir, 0o700)
    }
  })
  // 保留判据是 mtime，而落盘文件写一次后 mtime 就冻住：一个连续开着超过保留窗口的
  // 会话，它 transcript 里仍在引用的 user-inputs / tool-results 文件会被判成「旧」
  // 而删掉，模型随后被指令去读一个已不存在的路径。writeFileExclusive 幂等命中时刷
  // mtime 只覆盖「同内容被再次落盘」，覆盖不到「只被 Read / 只在历史里引用」。
  it('永不回收当前正在跑的那个会话的文件', async () => {
    const liveDir = join(projectDir, 'sessionLive')
    const deadDir = join(projectDir, 'sessionDead')
    const liveInput = join(liveDir, USER_INPUTS_SUBDIR, 'live.txt')
    const liveToolResult = join(liveDir, TOOL_RESULTS_SUBDIR, 'live-tool.txt')
    const deadInput = join(deadDir, USER_INPUTS_SUBDIR, 'dead.txt')
    // 三个文件都「旧」，唯一差别是所属会话是不是当前会话
    await writeFileWithAge(liveInput, OLD_DAYS_AGO)
    await writeFileWithAge(liveToolResult, OLD_DAYS_AGO)
    await writeFileWithAge(deadInput, OLD_DAYS_AGO)

    currentSessionId = 'sessionLive'
    const result = await cleanupOldSessionFiles()

    // 活跃会话整个跳过（user-inputs 与 tool-results 都不动）
    expect(await pathExists(liveInput)).toBe(true)
    expect(await pathExists(liveToolResult)).toBe(true)
    // 非活跃会话照常回收——没有这条，「一律不删」也能让上面三行绿
    expect(await pathExists(deadInput)).toBe(false)
    expect(result.messages).toBe(1)
  })

  it('保护被活跃分叉子会话 .fork.json 链式引用的祖先 jsonl 与受管资源目录', async () => {
    const ancestorId = '11111111-1111-4111-8111-111111111111'
    const childId = '22222222-2222-4222-8222-222222222222'
    const unrelatedOldId = '33333333-3333-4333-8333-333333333333'

    const ancestorJsonl = join(projectDir, `${ancestorId}.jsonl`)
    const ancestorTool = join(projectDir, ancestorId, TOOL_RESULTS_SUBDIR, 'anc.txt')
    await writeFileWithAge(ancestorJsonl, OLD_DAYS_AGO)
    await writeFileWithAge(ancestorTool, OLD_DAYS_AGO)

    // 子会话本身是新鲜活跃的，其 .fork.json 指向 ancestorId
    const childJsonl = join(projectDir, `${childId}.jsonl`)
    const childReceipt = join(projectDir, `${childId}.fork.json`)
    await writeFileWithAge(childJsonl, 0)
    await writeFile(
      childReceipt,
      JSON.stringify({
        sourceEngineSessionId: ancestorId,
        checkpoint: { engineSessionId: childId },
      }),
    )

    // 对照组：无活跃子分叉引用的过期会话仍应被正常清理
    const unrelatedJsonl = join(projectDir, `${unrelatedOldId}.jsonl`)
    await writeFileWithAge(unrelatedJsonl, OLD_DAYS_AGO)

    await cleanupOldSessionFiles()

    expect(await pathExists(ancestorJsonl)).toBe(true)
    expect(await pathExists(ancestorTool)).toBe(true)
    expect(await pathExists(unrelatedJsonl)).toBe(false)
  })

})

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
