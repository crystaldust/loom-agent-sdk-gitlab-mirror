import { describe, expect, test, beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

/**
 * 内核写队列（2026-06-10 规划 1.2）：宿主与内核双进程写同一 jsonl，内核此前
 * 并发 appendFile 自身可能交错（大行报文 preview 撕裂被读取侧静默丢弃）。
 * 断言：并发 logEvent N 条 → 文件行数 = N 且每行可 parse（进程内严格串行）。
 */

const tmpRoot = mkdtempSync(join(tmpdir(), 'icode-slog-'))
// beforeAll 改写的 env 必须在 afterAll 还原：bun 单进程跑全量，泄漏的 LOOM_CONFIG_DIR
// 指向已 rmSync 的目录 + 残留 LOOM_SESSION_ID 会让后续文件的真实 logEvent 写错地方/错会话
const savedConfigDir = process.env.LOOM_CONFIG_DIR
const savedSessionId = process.env.LOOM_SESSION_ID

beforeAll(() => {
  process.env.LOOM_CONFIG_DIR = tmpRoot
  process.env.LOOM_SESSION_ID = 's-queue-test'
})

afterAll(() => {
  if (savedConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = savedConfigDir
  if (savedSessionId === undefined) delete process.env.LOOM_SESSION_ID
  else process.env.LOOM_SESSION_ID = savedSessionId
  rmSync(tmpRoot, { recursive: true, force: true })
})

describe('kernel sessionLogger write queue', () => {
  test('并发 logEvent 严格串行：行数齐全且每行可 parse', async () => {
    // 覆盖并发队列；路径按 logEvent 调用时的 LOOM_CONFIG_DIR 捕获。
    const { logEvent } = await import('./sessionLogger')
    const N = 200
    const big = 'x'.repeat(4096) // 模拟大行（报文 preview 量级）
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        logEvent({ ts: 1000 + i, type: 'cli_event', sessionId: 's-queue-test', level: 'info', message: `m-${i}-${big}` }),
      ),
    )
    const dateDir = readdirSync(join(tmpRoot, 'logs', 'sessions'))[0]
    const file = join(tmpRoot, 'logs', 'sessions', dateDir, 's-queue-test.jsonl')
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    expect(lines.length).toBe(N)
    for (const ln of lines) {
      const parsed = JSON.parse(ln) as { message: string }
      expect(parsed.message.length).toBeGreaterThan(4096)
    }
  })

  test('logEvent 按调用时 LOOM_CONFIG_DIR 写入，不被首次 import 的路径缓存绑死', async () => {
    const logger = await import('./sessionLogger')
    const nextRoot = mkdtempSync(join(tmpdir(), 'icode-slog-next-'))
    process.env.LOOM_CONFIG_DIR = nextRoot
    process.env.LOOM_SESSION_ID = 's-queue-test-next'
    try {
      await logger.logEvent({ ts: 2000, type: 'cli_event', sessionId: 's-queue-test-next', level: 'info', message: 'next-root' })
      const dateDir = readdirSync(join(nextRoot, 'logs', 'sessions'))[0]
      const file = join(nextRoot, 'logs', 'sessions', dateDir, 's-queue-test-next.jsonl')
      const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0]!) as { message: string }).toMatchObject({ message: 'next-root' })
    } finally {
      process.env.LOOM_CONFIG_DIR = tmpRoot
      process.env.LOOM_SESSION_ID = 's-queue-test'
      rmSync(nextRoot, { recursive: true, force: true })
    }
  })

  test('flushSessionLog 等待在途 fire-and-forget 写入落盘（shutdown 前 best-effort flush 用）', async () => {
    const logger = await import('./sessionLogger')
    // 不 await logEvent，模拟 fire-and-forget 调用方（logInfo/logError/emitKernelTrace）
    void logger.logEvent({ ts: 3000, type: 'cli_event', sessionId: 's-queue-test', level: 'info', message: 'flush-target' })
    await logger.flushSessionLog()
    const dateDir = readdirSync(join(tmpRoot, 'logs', 'sessions'))[0]
    const file = join(tmpRoot, 'logs', 'sessions', dateDir, 's-queue-test.jsonl')
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
    expect(lines.some((l) => (JSON.parse(l) as { message?: string }).message === 'flush-target')).toBe(true)
  })
})
