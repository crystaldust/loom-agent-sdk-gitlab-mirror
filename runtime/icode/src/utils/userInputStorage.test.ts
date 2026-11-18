import { describe, expect, it, spyOn, beforeEach, afterAll } from 'bun:test'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import * as toolResultStorageModule from './toolResultStorage.js'
import * as stateModule from '../bootstrap/state.js'
import {
  getUserInputPath,
  getUserInputsDir,
  isPersistedUserInputPath,
  persistUserInput,
  userInputContentKey,
} from './userInputStorage.js'

// spyOn + afterAll mockRestore，不用 mock.module：mock.module 是进程级生效且永不还原，
// toolResultStorage.js 在别的测试文件里也可能被真实导入，会污染同进程后续测试文件。spyOn 走
// ESM live binding 只拦截 getSessionDir 这一个具名导出（persistUserInput 实际只用到这一个，
// generatePreview / PREVIEW_SIZE_BYTES 未被调用，不需要 mock），mockRestore 干净还原——
// 先例见 appServerNormalizer.subactivity-failclosed.test.ts。
let sessionDir: string

const sessionDirSpy = spyOn(toolResultStorageModule, 'getSessionDir').mockImplementation(
  (() => sessionDir) as never,
)

// sessionId 替身：白名单按 session 归属，用例要能模拟「另一个 thread」。
let currentSessionId = 'session-A'
const sessionIdSpy = spyOn(stateModule, 'getSessionId').mockImplementation(
  (() => currentSessionId) as never,
)

afterAll(() => {
  sessionDirSpy.mockRestore()
  sessionIdSpy.mockRestore()
})

describe('persistUserInput', () => {
  beforeEach(async () => {
    sessionDir = await mkdtemp(join(tmpdir(), 'uis-'))
    currentSessionId = 'session-A'
  })

  it('writes content and returns the filepath', async () => {
    const result = await persistUserInput('hello world', 'uuid-1')
    const expected = getUserInputPath(userInputContentKey('hello world'))
    expect(result).toEqual({ filepath: expected })
    expect(await readFile(expected, 'utf-8')).toBe('hello world')
  })

  it('treats EEXIST as success and does not overwrite', async () => {
    await persistUserInput('first', 'uuid-2')
    const result = await persistUserInput('first', 'uuid-2')
    const expected = getUserInputPath(userInputContentKey('first'))
    expect(result).toEqual({ filepath: expected })
    expect(await readFile(expected, 'utf-8')).toBe('first')
  })

  // 上一轮写到一半失败（ENOSPC / 进程被 kill / 上层 5s 超时后放弃等待在途写）会在
  // 路径上留下残缺文件。此时若把 EEXIST 直接当成功，buildOffloadedUserInputContent
  // 会对模型断言「完整内容已保存在此，你必须读完再答」——模型读到截断内容并声称读了
  // 全文。必须重写成完整内容。
  it('rewrites a truncated leftover instead of reporting it as persisted', async () => {
    const full = 'y'.repeat(120_000)
    const expected = getUserInputPath(userInputContentKey(full))
    await mkdir(getUserInputsDir(), { recursive: true })
    await writeFile(expected, full.slice(0, 512), 'utf-8')

    const result = await persistUserInput(full, 'uuid-partial')
    expect(result).toEqual({ filepath: expected })
    expect(await readFile(expected, 'utf-8')).toBe(full)
  })

  // 文件名取自内容哈希而非 messageUuid：daemon 路径每轮退回 randomUUID()，
  // 按 uuid 命名时同一条消息重试 N 次会落下 N 份同内容文件。
  it('writes one file for the same content even when the uuid differs each time', async () => {
    await persistUserInput('retried content', 'uuid-a')
    await persistUserInput('retried content', 'uuid-b')
    await persistUserInput('retried content', 'uuid-c')
    const entries = await readdir(getUserInputsDir())
    expect(entries).toHaveLength(1)
  })

  it('writes separate files for different content', async () => {
    await persistUserInput('content one', 'uuid-x')
    await persistUserInput('content two', 'uuid-x')
    const entries = await readdir(getUserInputsDir())
    expect(entries).toHaveLength(2)
  })

  // 权限白名单原本按 getOriginalCwd() 现算 user-inputs 目录，而 EnterWorktree 会在
  // 会话中途改掉它：模型先拿到引用块、再切进 worktree，随后 Read 那个路径时算出来的
  // 免审目录已是另一个 sanitize 名 → 落回 ask。非交互下等于拿不到用户原话，而正文
  // 还在强制要求它读完再答。记录「本进程实际写过的目录」是精确解。
  describe('isPersistedUserInputPath', () => {
    it('落盘前不认任何路径', () => {
      expect(isPersistedUserInputPath('/tmp/whatever/user-inputs/x.txt')).toBe(false)
    })

    it('落盘后认那个路径，且在 session 目录被改掉之后依然认', async () => {
      const result = await persistUserInput('worktree content', 'uuid-wt')
      const filepath = (result as { filepath: string }).filepath
      expect(isPersistedUserInputPath(filepath)).toBe(true)

      // 模拟 EnterWorktree：getSessionDir 换成另一个目录后，现算的白名单目录已失配
      const before = sessionDir
      sessionDir = await mkdtemp(join(tmpdir(), 'uis-worktree-'))
      expect(filepath.startsWith(getUserInputsDir())).toBe(false)
      // 但记录下来的那份仍然认
      expect(isPersistedUserInputPath(filepath)).toBe(true)
      sessionDir = before
    })

    // daemon 一个进程跑多个 thread，session 状态经 ALS 隔离。进程级 Set 会让 thread A
    // 写过的目录被 thread B 放行——那是跨会话的 Read 越权。
    it('不跨 session 放行：另一个 thread 拿不到 A 写过的路径', async () => {
      const result = await persistUserInput('cross-thread content', 'uuid-x1')
      const filepath = (result as { filepath: string }).filepath
      expect(isPersistedUserInputPath(filepath)).toBe(true)

      currentSessionId = 'session-B'
      expect(isPersistedUserInputPath(filepath)).toBe(false)

      currentSessionId = 'session-A'
      expect(isPersistedUserInputPath(filepath)).toBe(true)
    })

    // mkdir 成功不代表文件落下去了；提前登记等于给一个可能是空的目录发免审通行证
    it('落盘失败时不登记该目录', async () => {
      // 让写入失败：把 session 目录指到一个「父级是文件」的路径 → ENOTDIR
      const blocker = join(sessionDir, 'blocker')
      await writeFile(blocker, 'x', 'utf-8')
      const before = sessionDir
      sessionDir = join(blocker, 'nested')

      const result = await persistUserInput('will fail', 'uuid-fail')
      expect('error' in result).toBe(true)
      expect(isPersistedUserInputPath(getUserInputPath(userInputContentKey('will fail')))).toBe(
        false,
      )
      sessionDir = before
    })

    it('不认同前缀的兄弟目录', async () => {
      await persistUserInput('sibling guard', 'uuid-sib')
      expect(isPersistedUserInputPath(getUserInputsDir() + '-evil/x.txt')).toBe(false)
    })
  })
})
