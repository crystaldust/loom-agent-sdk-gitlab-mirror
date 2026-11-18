import { describe, expect, it } from 'bun:test'

import { harness as makeHarness, noopRunner, until } from './appServerDaemonTestHarness.js'

/**
 * 守护 2026-07-03 spec（docs/specs/2026-07-03-daemon-init-robustness-design.md）：
 * - A：dispatch handler 抛错只 fail 该请求，daemon 循环继续（不带走共享 daemon 的所有 tab）；
 *      threadStart seeding 抛错须回滚 thread 状态（宿主重试同 threadId 不撞 thread_exists）。
 * - B：thread.start.initialMessages 逐项过协议 SSOT schema，畸形 item fail-closed 拒绝整个请求，
 *      不创建 thread（防 content undefined 的消息首轮延迟爆炸）。
 */

describe('dispatch 请求级隔离（A）', () => {
  it('handler 抛错回 internal_error 且回滚 thread，daemon 继续服务后续请求', async () => {
    let boom = true
    const h = makeHarness(noopRunner, {
      onSeedHistory: () => {
        if (boom) throw new Error('seed boom')
      },
    })
    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: {
        cwd: '/r',
        threadId: 't-1',
        initialMessages: [{ role: 'user', text: 'hi' }],
      },
    })
    await until(() => h.errorFor(1) !== undefined)
    expect(h.errorFor(1)!.error.code).toBe('internal_error')

    // daemon 存活：后续请求正常
    h.ch.push({ id: 2, method: 'thread/list', params: {} })
    await until(() => h.resultFor(2) !== undefined)
    // 半初始化 thread 已回滚，不残留
    expect(h.resultFor(2)!.result.threads).toEqual([])

    // 宿主重试同 threadId 不撞 thread_exists
    boom = false
    h.ch.push({
      id: 3,
      method: 'thread/start',
      params: {
        cwd: '/r',
        threadId: 't-1',
        initialMessages: [{ role: 'user', text: 'hi' }],
      },
    })
    await until(() => h.resultFor(3) !== undefined)
    expect(h.resultFor(3)!.result.threadId).toBe('t-1')

    h.ch.close()
    await h.done
  })

  it('onSetMaxTurns 抛错同样回滚，重试同 threadId 不撞 thread_exists', async () => {
    let boom = true
    const h = makeHarness(noopRunner, {
      onSetMaxTurns: () => {
        if (boom) throw new Error('maxTurns boom')
      },
    })
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r', threadId: 't-mt', maxTurns: 5 } })
    await until(() => h.errorFor(1) !== undefined)
    expect(h.errorFor(1)!.error.code).toBe('internal_error')

    boom = false
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r', threadId: 't-mt', maxTurns: 5 } })
    await until(() => h.resultFor(2) !== undefined)
    expect(h.resultFor(2)!.result.threadId).toBe('t-mt')

    h.ch.close()
    await h.done
  })

  it('初始化失败回滚会通知 onThreadStop 释放 turn-runner 侧 session（防脏 session 复用）', async () => {
    const stopped: string[] = []
    const h = makeHarness(noopRunner, {
      onSeedHistory: () => {
        throw new Error('seed boom')
      },
      onThreadStop: (tid) => stopped.push(tid),
    })
    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: { cwd: '/r', threadId: 't-dirty', initialMessages: [{ role: 'user', text: 'hi' }] },
    })
    await until(() => h.errorFor(1) !== undefined)
    expect(stopped).toEqual(['t-dirty'])

    h.ch.close()
    await h.done
  })
})

describe('thread.start.initialMessages 运行时校验（B）', () => {
  it('畸形 item（缺 text）回 invalid_params，不创建 thread，daemon 存活', async () => {
    const seeded: unknown[] = []
    const h = makeHarness(noopRunner, { onSeedHistory: (_tid, msgs) => seeded.push(...msgs) })
    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: {
        cwd: '/r',
        threadId: 't-bad',
        initialMessages: [{ role: 'user', images: [{ mediaType: 'image/png', data: 'x' }] }],
      },
    })
    await until(() => h.errorFor(1) !== undefined)
    expect(h.errorFor(1)!.error.code).toBe('invalid_params')
    expect(seeded).toEqual([])

    h.ch.push({ id: 2, method: 'thread/list', params: {} })
    await until(() => h.resultFor(2) !== undefined)
    expect(h.resultFor(2)!.result.threads).toEqual([])

    h.ch.close()
    await h.done
  })

  it('合法 initialMessages（含 images）正常灌入', async () => {
    const seeded: { role: string; text: string }[] = []
    const h = makeHarness(noopRunner, {
      onSeedHistory: (_tid, msgs) => {
        for (const m of msgs) seeded.push({ role: m.role, text: m.text })
      },
    })
    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: {
        cwd: '/r',
        initialMessages: [
          { role: 'user', text: 'hi', images: [{ mediaType: 'image/png', data: 'x' }] },
          { role: 'assistant', text: 'hello' },
        ],
      },
    })
    await until(() => h.resultFor(1) !== undefined)
    expect(seeded).toEqual([
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'hello' },
    ])

    h.ch.close()
    await h.done
  })
})
