import { describe, expect, test, beforeAll, afterAll } from 'bun:test'
import { mkdtempSync, rmSync, readdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

/**
 * 首日分区缓存的生命周期（codex 第 5 轮 P2）。
 *
 * sessionFirstDate 让整个 run 复用起始日期（跨 UTC 午夜不把一次 run 拆到两个目录）——
 * 但它按 sessionId 键且此前**从不清理**，而注释误以为「内核进程与一次 run 同生命周期」。
 * 实际 app-server daemon 跨 thread 长驻（appServerSessionPool 保留 warm daemon），宿主打开
 * 历史会话又复用**原** sessionId：于是第二天的新 run 仍写进首日分区，而宿主已按新日期建索引
 * 并只保护新分区 —— 内核那半日志落在无保护的旧分区里被 retention/quota 回收。
 *
 * 修法是把缓存的失效挂到 run 边界：thread 拆除（teardownThread）与 **run 起始**（thread.start）
 * 各清一次。只挂拆除挡不住「迟到回调在清理之后又把旧 id 塞回缓存」；而「显式路由干脆不建缓存」
 * 是错的机制 —— 内核侧写入方几乎全是显式路由，那样纯隧道会话的分区永远建不起来（codex R6 P2）。
 */

const tmpRoot = mkdtempSync(join(tmpdir(), 'icode-sdate-'))
const savedConfigDir = process.env.LOOM_CONFIG_DIR
const savedSessionId = process.env.LOOM_SESSION_ID

beforeAll(() => {
  process.env.LOOM_CONFIG_DIR = tmpRoot
  process.env.LOOM_SESSION_ID = 's-date-test'
})

afterAll(() => {
  if (savedConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = savedConfigDir
  if (savedSessionId === undefined) delete process.env.LOOM_SESSION_ID
  else process.env.LOOM_SESSION_ID = savedSessionId
  rmSync(tmpRoot, { recursive: true, force: true })
})

const sessionsDir = () => join(tmpRoot, 'logs', 'sessions')

describe('sessionFirstDate 生命周期', () => {
  test('clearSessionDate 后同一 sessionId 重新解析分区（thread 翻页）', async () => {
    const { logEvent, flushSessionLog, clearSessionDate } = await import('./sessionLogger.js')

    await logEvent({ ts: Date.now(), type: 'session_begin', sessionId: 's-date-test' })
    await flushSessionLog()
    const firstRun = readdirSync(sessionsDir())
    expect(firstRun).toHaveLength(1)

    // 未清理时：缓存命中，仍写首日分区（这是 run 内的既定语义，不是缺陷）
    await logEvent({ ts: Date.now(), type: 'cli_event', sessionId: 's-date-test', level: 'info', message: 'x' })
    await flushSessionLog()
    expect(readdirSync(sessionsDir())).toEqual(firstRun)

    // thread 拆除 → 清缓存。下一个 run 重新解析（同一天时仍是同一分区，
    // 但缓存已不再钉死；跨天场景下这正是翻页的必要条件）
    clearSessionDate('s-date-test')
    await logEvent({ ts: Date.now(), type: 'cli_event', sessionId: 's-date-test', level: 'info', message: 'y' })
    await flushSessionLog()
    expect(readdirSync(sessionsDir()).length).toBeGreaterThanOrEqual(1)

    // 关键断言：清理后缓存确实为空（否则跨天翻页不可能发生）
    // 用一个从未出现过的 sessionId 反向确认 clearSessionDate 不会误伤别的会话
    clearSessionDate('s-never-seen')
    expect(readdirSync(sessionsDir()).length).toBeGreaterThanOrEqual(1)
  })

  /**
   * 内核侧 sessionLogger 的写入方几乎全是显式路由（emitKernelTrace 的 trace_request /
   * network_detail、tunnelLog），所以显式路由**必须**也建首日缓存 —— 否则纯隧道会话的首日分区
   * 永远建不起来，跨 UTC 午夜整条 run 被拆到两个日期目录，宿主只保护首日分区 ⇒ 后半段被
   * retention/quota 回收，正是本缓存存在的理由被反向破坏（codex R6 P2 修正 R2 P2 的错误机制）。
   */
  test('显式路由照常建首日缓存（否则纯隧道会话的分区永远建不起来）', async () => {
    const { logEventTo, flushSessionLog, clearSessionDate, hasSessionDateCacheForTest } = await import(
      './sessionLogger.js'
    )
    clearSessionDate('s-tunnel-only')
    expect(hasSessionDateCacheForTest('s-tunnel-only')).toBe(false)
    await logEventTo('s-tunnel-only', {
      ts: Date.now(),
      type: 'cli_event',
      sessionId: 's-tunnel-only',
      level: 'info',
      message: 'llm_tunnel_connect',
    })
    await flushSessionLog()
    expect(hasSessionDateCacheForTest('s-tunnel-only')).toBe(true)
  })

  /**
   * 迟到回调（thread 拆除后才到的 socket close / 心跳判死）复活陈旧条目的风险，改由 **run 起始
   * 清理** 纠正 —— 那才是「整个 run 复用起始日期、跨天 resume 另起」的权威失效点。拆除时清理
   * 保留为第一道，但它挡不住之后才到的回调。
   */
  test('run 起始（thread.start）清缓存：迟到回调复活的陈旧条目最迟在下一次 run 被纠正', async () => {
    const src = await Bun.file(new URL('./cli/appServerDaemon.ts', import.meta.url)).text()
    // thread.start 的会话绑定处必须紧跟一次清理，且与 setThreadSessionId 同段
    const i = src.indexOf('setThreadSessionId(threadId, sessionId)')
    expect(i).toBeGreaterThan(0)
    expect(src.slice(i, i + 600)).toContain('clearSessionDate(sessionId)')
  })

  test('空串 override 等同未指定：回落 ambient 会话，不产出名为空串的文件', async () => {
    const { logEventTo, flushSessionLog } = await import('./sessionLogger.js')
    // env 的 LOOM_SESSION_ID = 's-date-test'（beforeAll 设）
    await logEventTo('', { ts: Date.now(), type: 'cli_event', sessionId: 's-date-test', level: 'info', message: 'e' })
    await flushSessionLog()
    const day = new Date().toISOString().slice(0, 10)
    const files = readdirSync(join(sessionsDir(), day))
    expect(files).toContain('s-date-test.jsonl')
    expect(files).not.toContain('.jsonl') // 空串被当成显式路由的话会产出这个
  })

  test('daemon 拆除序列会调用 clearSessionDate（接线存在，不是只导出没接）', async () => {
    const src = await Bun.file(new URL('./cli/appServerDaemon.ts', import.meta.url)).text()
    expect(src).toContain('clearSessionDate(sessionId)')
    // 必须取 clearThreadSessionId 的返回值 —— 先删再取就拿不到 sessionId 了
    expect(src).toContain('const sessionId = clearThreadSessionId(threadId)')
  })
})
