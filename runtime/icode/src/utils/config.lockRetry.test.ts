import { afterAll, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CONFIG_LOCK_RETRY_BUDGET_MS,
  lockConfigSyncWithRetry,
} from './config.js'

/**
 * 守护 LOOM PATCH（spec 2026-07-30 §12）：宿主侧写全局配置时也持 `${配置文件}.lock`，
 * 而 proper-lockfile 的 sync api 强制 retries=0 —— 不自己等的话内核一撞锁就抛 ELOCKED，
 * saveGlobalConfig 随即退到**无锁**写，两个写者各基于旧快照整文件写回、丢对方字段。
 *
 * 所以这里断言的核心是「**等**满预算才放弃」，而不只是「最终抛错」：立刻抛错也能让
 * 「throws」类断言变绿，正是打补丁之前的行为。
 */
const dir = mkdtempSync(join(tmpdir(), 'loom-config-lockretry-'))

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('lockConfigSyncWithRetry', () => {
  // proper-lockfile 默认 realpath:true，会 lstat 目标文件 —— 文件必须已存在才能加锁
  // （全新安装的首次写入因此本来就是无锁的，见 spec §12「仍未闭环」）。
  it('无竞争时立刻拿到锁，release 能正常释放', () => {
    const file = join(dir, 'plain.json')
    const lockPath = `${file}.lock`
    writeFileSync(file, '{}')

    const release = lockConfigSyncWithRetry(file, lockPath, 200)
    release()

    // 释放后能再取一次（锁目录已清）
    lockConfigSyncWithRetry(file, lockPath, 200)()
  })

  it('锁被别人持着时等满预算才抛 ELOCKED（不是立刻放弃）', () => {
    const file = join(dir, 'held.json')
    const lockPath = `${file}.lock`
    writeFileSync(file, '{}')
    mkdirSync(lockPath) // 模拟宿主正持同一把锁

    const budgetMs = 300
    const started = Date.now()
    let code: string | undefined
    try {
      lockConfigSyncWithRetry(file, lockPath, budgetMs)
      throw new Error('应当抛 ELOCKED')
    } catch (e) {
      code = (e as { code?: string }).code
    }
    const elapsed = Date.now() - started

    expect(code).toBe('ELOCKED')
    // 关键断言：真的等过。补丁前是立刻抛（elapsed ≈ 0），并发写因此完全不串行化。
    expect(elapsed).toBeGreaterThanOrEqual(budgetMs - 20)
  })

  it('默认预算 1s，短于宿主侧取锁上界（5s），不会互相等死', () => {
    expect(CONFIG_LOCK_RETRY_BUDGET_MS).toBe(1_000)
  })
})
