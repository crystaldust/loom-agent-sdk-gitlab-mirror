import { describe, it, expect, spyOn } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import {
  runAppServerDispatch,
  runAppServerDaemon,
  type DaemonIO,
  type DaemonRequest,
  type DaemonOutbound,
  type TurnRunner,
} from './appServerDaemon.js'
import { harness, makeChannel, noopRunner, until } from './appServerDaemonTestHarness.js'
import { enqueueSdkEvent } from '../utils/sdkEventQueue.js'
import { logError } from '../utils/log.js'
import { ABORT_REASON_STOP, isCleanUserAbort } from '../utils/abortReason.js'
import { IdentitySystemPromptFileError } from '../utils/identitySystemPrompt.js'

/**
 * Phase 2c 守护：app-server daemon 控制面（分派 / thread 生命周期 / turn 事件标 threadId / interrupt 路由 / 错误）。
 * 用注入的 DaemonIO（内存 channel）+ 假 TurnRunner，独立单测控制面逻辑（真实 ask() 装配是后续集成）。
 */


describe('appServerDaemon 控制面 (Phase 2c)', () => {
  it('initialize 返回 v1 协议 + serverInfo + 能力', async () => {
    const h = harness(noopRunner, { serverName: 'loom-test', serverVersion: '9.9.9' })
    h.ch.push({ id: 1, method: 'initialize', params: {} })
    await until(() => !!h.resultFor(1))
    h.ch.close()
    await h.done
    const r = h.resultFor(1)!.result
    expect(r.protocolVersion).toBe('v1')
    expect(r.serverInfo).toEqual({ name: 'loom-test', version: '9.9.9' })
    expect(r.capabilities).toContain('thread-api')
  })

  it('thread/start 返回 threadId，thread/list 列出它', async () => {
    const h = harness(noopRunner)
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/repo/x' } })
    await until(() => !!h.resultFor(1))
    const tid = h.resultFor(1)!.result.threadId as string
    expect(typeof tid).toBe('string')
    h.ch.push({ id: 2, method: 'thread/list', params: {} })
    await until(() => !!h.resultFor(2))
    h.ch.close()
    await h.done
    const threads = h.resultFor(2)!.result.threads
    expect(threads).toEqual([{ threadId: tid, cwd: '/repo/x', busy: false }])
  })

  it('thread/start 携带 threadId 时 daemon 使用宿主预生成 id（便于超时后回收）', async () => {
    const h = harness(noopRunner)
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/repo/x', threadId: 'host-thread-1' } })
    await until(() => !!h.resultFor(1))
    expect(h.resultFor(1)!.result.threadId).toBe('host-thread-1')
    h.ch.push({ id: 2, method: 'thread/list', params: {} })
    await until(() => !!h.resultFor(2))
    h.ch.close()
    await h.done
    expect(h.resultFor(2)!.result.threads).toEqual([{ threadId: 'host-thread-1', cwd: '/repo/x', busy: false }])
  })

  it('thread/stop：关闭 thread → ok + 从 list 消失 + 通知 onThreadStop', async () => {
    const stopped: string[] = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const errorFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'error' in w) as { id: number; error: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, { onThreadStop: (tid) => stopped.push(tid) })

    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string

    ch.push({ id: 2, method: 'thread/stop', params: { threadId: tid } })
    await until(() => !!resultFor(2))
    expect(resultFor(2)!.result).toEqual({ ok: true })
    expect(stopped).toEqual([tid])

    ch.push({ id: 3, method: 'thread/list', params: {} })
    await until(() => !!resultFor(3))
    expect(resultFor(3)!.result.threads).toEqual([]) // 已移除

    ch.push({ id: 4, method: 'thread/stop', params: { threadId: 'nope' } })
    await until(() => !!errorFor(4))
    expect(errorFor(4)!.error.code).toBe('unknown_thread')
    ch.close()
    await done
  })

  it('thread/stop：在飞 turn 时先 abort + 等其收尾才释放 State / 回调（#threadstop-disposes-state-before-inflight）', async () => {
    // 模拟内核 turn 在 abort 后还需一拍异步收尾（finally 写 state）。修复前 thread/stop 不 await 在飞 turn，
    // 会在收尾前 disposeThreadState → 收尾写入回落 GLOBAL_STATE 污染全局。修复后 thread/stop 必须等 turn 收尾。
    const order: string[] = []
    let turnUnwound = false
    const runner: TurnRunner = async function* ({ abortController }) {
      // E1：daemon 恒归一化，fake 须 yield raw 帧（normalizer 产 typed 事件），sentinel {type:'tick'} 会被丢。
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'tick' }] } }
      await new Promise<void>((resolve) => {
        if (abortController.signal.aborted) return resolve()
        abortController.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      await new Promise<void>((r) => setTimeout(r, 10)) // 收尾期异步工作
      turnUnwound = true
      order.push('turn-unwound')
    }
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, runner, { onThreadStop: () => order.push('onThreadStop') })

    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string

    ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'go' } })
    await until(() => writes.some((w) => 'method' in w)) // turn 已开跑（'tick' 事件流出）并 park 等 abort

    ch.push({ id: 3, method: 'thread/stop', params: { threadId: tid } })
    await until(() => !!resultFor(3))

    // thread/stop ok 出现时，在飞 turn 必已收尾（修复前此处 turnUnwound=false / onThreadStop 抢在 turn 收尾前）。
    expect(turnUnwound).toBe(true)
    expect(order).toEqual(['turn-unwound', 'onThreadStop'])
    expect(resultFor(3)!.result).toEqual({ ok: true })

    ch.close()
    await done
  })

  it('stdin EOF：先 abort 所有在途 daemon turn，再等待收尾后 teardown', async () => {
    let seenAbortReason: unknown
    let resolveTurn: (() => void) | undefined
    const stopped: string[] = []
    const runner: TurnRunner = async function* ({ abortController }) {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'started' }] } }
      await new Promise<void>((resolve) => {
        resolveTurn = resolve
        if (abortController.signal.aborted) {
          seenAbortReason = abortController.signal.reason
          resolve()
          return
        }
        abortController.signal.addEventListener('abort', () => {
          seenAbortReason = abortController.signal.reason
          resolve()
        }, { once: true })
      })
    }
    const h = harness(runner, { onThreadStop: (threadId) => stopped.push(threadId) })
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!h.resultFor(1))
    const tid = h.resultFor(1)!.result.threadId as string
    h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'go' } })
    await until(() => h.events().length > 0)

    h.ch.close()
    const completedBeforeFallback = await Promise.race([
      h.done.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
    ])
    if (!completedBeforeFallback) {
      // 让修复前的 dispatch 也能收尾，避免失败测试把共享 thread state 留给后续用例。
      resolveTurn?.()
    }
    await h.done

    expect(completedBeforeFallback).toBe(true)
    expect(seenAbortReason).toBe(ABORT_REASON_STOP)
    expect(stopped).toEqual([tid])
  })

  it('stdin EOF：并行等待所有 async cleanup，单个 rejection 不阻断其余 thread', async () => {
    const started: string[] = []
    const cleanups = new Map<string, { resolve: () => void; reject: () => void }>()
    const h = harness(noopRunner, {
      onThreadStop(threadId) {
        started.push(threadId)
        return new Promise<void>((resolve, reject) => {
          cleanups.set(threadId, {
            resolve,
            reject: () => reject(new Error(`cleanup failed: ${threadId}`)),
          })
        })
      },
    })
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r', threadId: 'eof-a' } })
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r', threadId: 'eof-b' } })
    await until(() => !!h.resultFor(1) && !!h.resultFor(2))
    h.ch.close()

    const startedConcurrently = await Promise.race([
      until(() => started.length === 2).then(() => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 30)),
    ])
    if (!startedConcurrently) {
      for (const cleanup of cleanups.values()) cleanup.resolve()
      await until(() => started.length === 2)
      for (const cleanup of cleanups.values()) cleanup.resolve()
      await h.done.catch(() => {})
      expect(startedConcurrently).toBe(true)
      return
    }

    cleanups.get('eof-a')!.resolve()
    cleanups.get('eof-b')!.reject()
    await expect(h.done).resolves.toBeUndefined()
    expect(started).toEqual(['eof-a', 'eof-b'])
  })

  it('thread/setPermissionMode：路由 onSetPermissionMode(threadId,mode) + ok；未知 thread → error', async () => {
    const calls: Array<{ threadId: string; mode: string }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const errorFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'error' in w) as { id: number; error: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onSetPermissionMode: (threadId, mode) => calls.push({ threadId, mode }),
    })

    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string

    ch.push({ id: 2, method: 'thread/setPermissionMode', params: { threadId: tid, mode: 'bypassPermissions' } })
    await until(() => !!resultFor(2))
    expect(resultFor(2)!.result).toEqual({ ok: true })
    expect(calls).toEqual([{ threadId: tid, mode: 'bypassPermissions' }])

    ch.push({ id: 3, method: 'thread/setPermissionMode', params: { threadId: 'nope', mode: 'plan' } })
    await until(() => !!errorFor(3))
    expect(errorFor(3)!.error.code).toBe('unknown_thread')
    ch.close()
    await done
  })

  it('thread/start 携带 permissionMode → 起 thread 时即路由 onSetPermissionMode', async () => {
    const calls: Array<{ threadId: string; mode: string }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onSetPermissionMode: (threadId, mode) => calls.push({ threadId, mode }),
    })
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r', permissionMode: 'acceptEdits' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string
    expect(calls).toContainEqual({ threadId: tid, mode: 'acceptEdits' })
    ch.close()
    await done
  })

  it('thread/start 携带 initialMessages → 起 thread 时即路由 onSeedHistory（D3-A）', async () => {
    const seeded: Array<{ threadId: string; messages: unknown[] }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onSeedHistory: (threadId, messages) => seeded.push({ threadId, messages }),
    })
    const history = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'yo' }]
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r', initialMessages: history } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string
    expect(seeded).toContainEqual({ threadId: tid, messages: history })
    ch.close()
    await done
  })

  it.each([
    ['省略 initialMessages', undefined],
    ['显式空 initialMessages', []],
  ])('thread/start %s 仍路由空 onSeedHistory 以启动 per-thread integration', async (_name, initialMessages) => {
    const seeded: Array<{ threadId: string; messages: unknown[] }> = []
    const h = harness(noopRunner, {
      onSeedHistory: (threadId, messages) => seeded.push({ threadId, messages }),
    })
    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: {
        cwd: '/r',
        ...(initialMessages !== undefined ? { initialMessages } : {}),
      },
    })
    await until(() => h.resultFor(1) !== undefined)
    const threadId = h.resultFor(1)!.result.threadId as string
    expect(seeded).toEqual([{ threadId, messages: [] }])

    h.ch.close()
    await h.done
  })

  it('thread/start 携带 appendSystemPromptFile → 起 thread 时即路由普通附加 prompt', async () => {
    const calls: Array<{ threadId: string; file: string }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onSetAppendSystemPrompt: (threadId, file) => calls.push({ threadId, file }),
    })
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r', appendSystemPromptFile: '/home/u/custom-system-prompt.md' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string
    expect(calls).toContainEqual({ threadId: tid, file: '/home/u/custom-system-prompt.md' })
    ch.close()
    await done
  })

  it('thread/start 身份文件初始化失败 → 专用错误 + 回滚 thread', async () => {
    const stopped: string[] = []
    const h = harness(noopRunner, {
      onSetIdentitySystemPrompt: (_threadId, file) => {
        throw new IdentitySystemPromptFileError(file, new Error('ENOENT'))
      },
      onThreadStop: threadId => stopped.push(threadId),
    })

    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: {
        cwd: '/r',
        threadId: 'identity-failed-thread',
        identitySystemPromptFile: '/missing/identity.md',
      },
    })
    await until(() => !!h.errorFor(1))
    expect(h.errorFor(1)!.error.code).toBe('identity_prompt_error')
    expect(stopped).toEqual(['identity-failed-thread'])

    h.ch.push({ id: 2, method: 'thread/list', params: {} })
    await until(() => !!h.resultFor(2))
    expect(h.resultFor(2)!.result.threads).toEqual([])
    h.ch.close()
    await h.done
  })

  it('thread/start 显式携带畸形身份字段时拒绝创建无身份 thread', async () => {
    const h = harness()
    h.ch.push({
      id: 1,
      method: 'thread/start',
      params: {
        cwd: '/r',
        identitySystemPromptFile: 42,
      },
    })

    await until(() => !!h.errorFor(1) || !!h.resultFor(1))
    expect(h.errorFor(1)?.error.code).toBe('invalid_params')
    expect(h.resultFor(1)).toBeUndefined()

    h.ch.push({ id: 2, method: 'thread/list', params: {} })
    await until(() => !!h.resultFor(2))
    expect(h.resultFor(2)!.result.threads).toEqual([])
    h.ch.close()
    await h.done
  })

  it('thread/start 携带 maxTurns → 起 thread 时即路由 onSetMaxTurns（runaway 兜底，对齐 legacy --max-turns）', async () => {
    const calls: Array<{ threadId: string; maxTurns: number }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onSetMaxTurns: (threadId, maxTurns) => calls.push({ threadId, maxTurns }),
    })
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r', maxTurns: 50 } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string
    expect(calls).toContainEqual({ threadId: tid, maxTurns: 50 })
    ch.close()
    await done
  })

  it('thread/start 不带 maxTurns → 不路由 onSetMaxTurns（缺省 = 不限）', async () => {
    const calls: number[] = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onSetMaxTurns: (_tid, maxTurns) => calls.push(maxTurns),
    })
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(1))
    expect(calls).toEqual([])
    ch.close()
    await done
  })

  it('turn/send：事件标 threadId 流出 + 完成 ack', async () => {
    const runner: TurnRunner = async function* () {
      // E1：fake yield raw 帧，经 daemon normalizer 产 typed assistant_text / result。
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }
      yield { type: 'result', ok: true }
    }
    const h = harness(runner)
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!h.resultFor(1))
    const tid = h.resultFor(1)!.result.threadId as string
    h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
    await until(() => !!h.resultFor(2))
    h.ch.close()
    await h.done
    const evs = h.events()
    expect(evs.map((e) => e.params.event.type)).toEqual(['assistant_text', 'result'])
    expect(evs.every((e) => e.params.threadId === tid)).toBe(true)
    expect(h.resultFor(2)!.result).toEqual({ ok: true })
  })

  it('turn/send：result 错误帧 errors[] 明细落 stderr（result_diagnostic 诊断行）', async () => {
    // typed ResultEvent 不带 errors[] 明细（normalizer 只留归类字段）；宿主红条指引用户看
    // Output "Loom" 频道 → daemon 必须把明细写 stderr，否则日志里无明细（诊断链断裂）。
    const runner: TurnRunner = async function* () {
      yield {
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null'],
      }
    }
    const stderrLines: string[] = []
    const realWrite = process.stderr.write.bind(process.stderr)
    // 转发式 spy：只截获待断言的 result_diagnostic 行，其余 stderr（daemon handler error /
    // normalizer 告警等）照常打出——全吞式 mock 会把解释测试失败的诊断一并藏掉（自遮蔽失败）。
    const spy = spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      const text = String(chunk)
      if (text.includes('result_diagnostic')) {
        stderrLines.push(text)
        return true
      }
      return (realWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write)
    const h = harness(runner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
      await until(() => !!h.resultFor(1))
      const tid = h.resultFor(1)!.result.threadId as string
      h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
      await until(() => !!h.resultFor(2))
      const diag = stderrLines.filter((l) => l.includes('result_diagnostic'))
      expect(diag.length).toBe(1)
      expect(diag[0]).toContain(`threadId=${tid}`)
      expect(diag[0]).toContain('subtype=error_during_execution')
      expect(diag[0]).toContain('[ede_diagnostic] result_type=user')
      // typed 事件本身不带明细（协议未变），红条行为不受影响
      const resultEv = h.events().find((e) => e.params.event.type === 'result')
      expect(resultEv!.params.event.errors).toBeUndefined()
    } finally {
      // teardown 恒执行：until 超时中途抛出时也要关 channel + 等 dispatch 收尾（EOF 路径
      // allSettled + teardownThread），否则泄漏的 dispatch 循环 / thread state 拖到后续测试
      spy.mockRestore()
      h.ch.close()
      await h.done.catch(() => {})
    }
  })

  it('turn/send：runner 抛错（thrown 失败类）→ stderr 落 subtype=turn_failed 诊断行', async () => {
    // 对位 legacy print.ts catch（errorMessage + in-memory 缓冲合成 result 帧）：daemon 路径
    // 只回 turn_failed RPC error，明细靠这行 stderr 诊断补齐（review 结论 #5）。
    const runner: TurnRunner = async function* () {
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }] } }
      throw new Error('boom mid-turn')
    }
    const stderrLines: string[] = []
    const realWrite = process.stderr.write.bind(process.stderr)
    const spy = spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      const text = String(chunk)
      if (text.includes('result_diagnostic')) {
        stderrLines.push(text)
        return true
      }
      return (realWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write)
    const h = harness(runner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
      await until(() => !!h.resultFor(1))
      const tid = h.resultFor(1)!.result.threadId as string
      h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
      await until(() => !!h.errorFor(2))
      expect(h.errorFor(2)!.error.code).toBe('turn_failed')
      const diag = stderrLines.filter((l) => l.includes('result_diagnostic'))
      expect(diag.length).toBe(1)
      expect(diag[0]).toContain(`threadId=${tid}`)
      expect(diag[0]).toContain('subtype=turn_failed')
      expect(diag[0]).toContain('boom mid-turn')
    } finally {
      spy.mockRestore()
      h.ch.close()
      await h.done.catch(() => {})
    }
  })

  it('turn/send：turn_failed 诊断只带本 turn 后的 in-memory 错误（watermark 隔离历史/其他 thread）', async () => {
    // in-memory 错误缓冲是全进程共享：daemon 多 thread 并发下，不加水位会把 turn 前的历史
    // 错误（含其他 thread 的）混进本 turn 的诊断行，还可能把真实致因挤出「保首条 + 最新
    // 尾部」窗口。对齐 QueryEngine 的 reference-based watermark：turn 开始记水位，
    // catch 只取其后的条目。
    // logError 受多个 env 开关门控（DISABLE_ERROR_REPORTING / bedrock 等），测试内暂存清空，
    // 保证两条 seed 都真实落 ring——否则 not.toContain 断言会因 seed 没写入而空过。
    const gateEnvs = [
      'DISABLE_ERROR_REPORTING',
      'LOOM_DISABLE_NONESSENTIAL_TRAFFIC',
      'LOOM_USE_BEDROCK',
      'LOOM_USE_VERTEX',
      'LOOM_USE_FOUNDRY',
    ]
    const savedEnv = new Map(gateEnvs.map((k) => [k, process.env[k]]))
    for (const k of gateEnvs) delete process.env[k]
    const runner: TurnRunner = async function* () {
      logError('fresh-in-turn-error')
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'partial' }] } }
      throw new Error('boom mid-turn-scoped')
    }
    const stderrLines: string[] = []
    const realWrite = process.stderr.write.bind(process.stderr)
    const spy = spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      const text = String(chunk)
      if (text.includes('result_diagnostic')) {
        stderrLines.push(text)
        return true
      }
      return (realWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write)
    const h = harness(runner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
      await until(() => !!h.resultFor(1))
      const tid = h.resultFor(1)!.result.threadId as string
      // turn 开始前落一条「历史」错误——模拟其他 thread / 上一轮 turn 留在共享 ring 里的条目
      logError('stale-pre-turn-error')
      h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
      await until(() => !!h.errorFor(2))
      const diag = stderrLines.filter((l) => l.includes('result_diagnostic'))
      expect(diag.length).toBe(1)
      expect(diag[0]).toContain('boom mid-turn-scoped')
      // 本 turn 内 logError 的条目在水位之后 → 带上（同时证明 seed 路径真实生效，非空过）
      expect(diag[0]).toContain('fresh-in-turn-error')
      // turn 前的历史条目被水位隔离 → 不混入
      expect(diag[0]).not.toContain('stale-pre-turn-error')
    } finally {
      spy.mockRestore()
      for (const [k, v] of savedEnv) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      h.ch.close()
      await h.done.catch(() => {})
    }
  })

  it('thread/stop 中断在飞 turn（干净停止语义）不产生 result_diagnostic 假阳性', async () => {
    // thread/stop 的 abort 带 'stop' reason（对齐 turnInterrupt）：正常关 tab / 切配置
    // 不该在宿主日志里留下 error_during_execution 诊断行（review 结论 #2）。
    //
    // fake runner 模拟内核 query.ts 语义：**干净的用户终止**静默收尾（不产错误 result），
    // 其余 reason 产 EDE 帧——守护 daemon 传对了 reason。
    // ⚠️ 判据必须与 query.ts 用同一个 isCleanUserAbort，不能在这里写死 `!== 'interrupt'`：
    // 那样 fake 就固化了旧规则，产出点一改 reason 这条就假红（2026-08-14 实测撞到）。
    // 「测试把旧行为固化成预期」是这类 fake 最容易犯的错，判据要引用生产单点。
    const runner: TurnRunner = async function* ({ abortController }) {
      for (let i = 0; i < 200; i++) {
        if (abortController.signal.aborted) {
          if (!isCleanUserAbort(abortController.signal.reason)) {
            yield {
              type: 'result',
              subtype: 'error_during_execution',
              is_error: true,
              errors: ['[ede_diagnostic] aborted without clean-user-abort reason'],
            }
          }
          return
        }
        yield { type: 'assistant', message: { content: [{ type: 'text', text: `tick-${i}` }] } }
        await new Promise<void>((r) => setTimeout(r, 5))
      }
    }
    const stderrLines: string[] = []
    const realWrite = process.stderr.write.bind(process.stderr)
    const spy = spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      const text = String(chunk)
      if (text.includes('result_diagnostic')) {
        stderrLines.push(text)
        return true
      }
      return (realWrite as (...args: unknown[]) => boolean)(chunk, ...rest)
    }) as typeof process.stderr.write)
    const h = harness(runner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
      await until(() => !!h.resultFor(1))
      const tid = h.resultFor(1)!.result.threadId as string
      h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'go' } })
      await until(() => h.events().length > 0) // turn 已开跑
      h.ch.push({ id: 3, method: 'thread/stop', params: { threadId: tid } })
      await until(() => !!h.resultFor(3))
      expect(h.resultFor(3)!.result).toEqual({ ok: true })
      expect(stderrLines).toEqual([]) // 用户主动停止 ≠ 执行错误
    } finally {
      spy.mockRestore()
      h.ch.close()
      await h.done.catch(() => {})
    }
  })

  it('turn/interrupt：abort 本 thread，turn 观察到 signal 终止', async () => {
    // E1：daemon 恒归一化，sentinel {type:'aborted'}/{type:'tick'} 会被 normalizer 丢，故改用闭包标记
    // sawAbort 观测「runner 看到 abort 终止」（替代被归一化丢弃的 'aborted' 事件）；ticks 用 raw 帧使有事件流出。
    let sawAbort = false
    const runner: TurnRunner = async function* ({ abortController }) {
      for (let i = 0; i < 100; i++) {
        if (abortController.signal.aborted) { sawAbort = true; return }
        yield { type: 'assistant', message: { content: [{ type: 'text', text: `tick-${i}` }] } }
        await new Promise<void>((r) => setTimeout(r, 5))
      }
    }
    const h = harness(runner)
    h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!h.resultFor(1))
    const tid = h.resultFor(1)!.result.threadId as string
    // turn/send 后紧接 interrupt（同 thread）：turn 在下一轮循环（或入口）观察到 abort 终止。
    h.ch.push({ id: 2, method: 'turn/send', params: { threadId: tid, text: 'go' } })
    h.ch.push({ id: 3, method: 'turn/interrupt', params: { threadId: tid } })
    await until(() => !!h.resultFor(2)) // turn 因 abort 收尾 → ack
    h.ch.close()
    await h.done
    expect(h.resultFor(3)!.result).toEqual({ ok: true })
    expect(sawAbort).toBe(true)
    // 中断后 thread 仍可列出且非 busy
    expect(h.events().every((e) => e.params.threadId === tid)).toBe(true)
  })

  it('turn/send 未知 thread → error', async () => {
    const h = harness(noopRunner)
    h.ch.push({ id: 1, method: 'turn/send', params: { threadId: 'nope', text: 'x' } })
    await until(() => !!h.errorFor(1))
    h.ch.close()
    await h.done
    expect(h.errorFor(1)!.error.code).toBe('unknown_thread')
  })

  it('未知 method → error', async () => {
    const h = harness(noopRunner)
    h.ch.push({ id: 1, method: 'bogus/method', params: {} })
    await until(() => !!h.errorFor(1))
    h.ch.close()
    await h.done
    expect(h.errorFor(1)!.error.code).toBe('unknown_method')
  })

  it('permission/respond：路由 {threadId,requestId,decision} 到 onPermissionRespond + ack', async () => {
    const calls: Array<{ threadId: string; requestId: string; decision: string }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const done = runAppServerDispatch(io, noopRunner, {
      onPermissionRespond: (threadId, requestId, decision) => calls.push({ threadId, requestId, decision }),
    })
    ch.push({ id: 1, method: 'permission/respond', params: { threadId: 't1', requestId: 'r1', decision: 'allow' } })
    await until(() => writes.some((w) => 'id' in w && w.id === 1 && 'result' in w))
    ch.close()
    await done
    expect(calls).toEqual([{ threadId: 't1', requestId: 'r1', decision: 'allow' }])
    const ack = writes.find((w) => 'id' in w && w.id === 1 && 'result' in w) as { result: any }
    expect(ack.result).toEqual({ ok: true })
  })

  it('permission/respond：路由 updatedInput + updatedPermissions（审批语义命门）', async () => {
    const calls: Array<{
      threadId: string
      requestId: string
      decision: string
      updatedInput?: Record<string, unknown>
      updatedPermissions?: Record<string, unknown>[]
    }> = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const done = runAppServerDispatch(io, noopRunner, {
      onPermissionRespond: (threadId, requestId, decision, updatedInput, updatedPermissions) =>
        calls.push({ threadId, requestId, decision, updatedInput, updatedPermissions }),
    })
    ch.push({
      id: 1,
      method: 'permission/respond',
      params: {
        threadId: 't1',
        requestId: 'r1',
        decision: 'allow',
        updatedInput: { command: 'ls -la' },
        updatedPermissions: [{ type: 'addRules' }],
      },
    })
    await until(() => writes.some((w) => 'id' in w && w.id === 1 && 'result' in w))
    ch.close()
    await done
    expect(calls).toEqual([
      {
        threadId: 't1',
        requestId: 'r1',
        decision: 'allow',
        updatedInput: { command: 'ls -la' },
        updatedPermissions: [{ type: 'addRules' }],
      },
    ])
  })
})

describe('runAppServerDaemon 生产装配 (Phase 2c)', () => {
  it('daemon 入口安装 kernel trace hook，turn 内 fetch 写入宿主诊断 session 日志', async () => {
    const oldConfigDir = process.env.LOOM_CONFIG_DIR
    const tmp = await mkdtemp(join(tmpdir(), 'loom-app-server-trace-'))
    process.env.LOOM_CONFIG_DIR = tmp

    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('server listen failed')

    try {
      const writes: DaemonOutbound[] = []
      const ch = makeChannel<DaemonRequest>()
      const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
      const resultFor = (id: number) =>
        writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
      const fakeRunTurn: TurnRunner = async function* () {
        await fetch(`http://127.0.0.1:${addr.port}/trace-ok`)
        yield { type: 'result', subtype: 'success' }
      }
      const done = runAppServerDaemon({ io, runTurn: fakeRunTurn })

      ch.push({ id: 1, method: 'initialize', params: {} })
      await until(() => !!resultFor(1))
      ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r', sessionId: 'host-session-trace' } })
      await until(() => !!resultFor(2))
      const tid = resultFor(2)!.result.threadId as string
      ch.push({ id: 3, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
      await until(() => !!resultFor(3))
      ch.close()
      await done

      const traceEvents = writes.filter((w): w is Extract<DaemonOutbound, { method: 'event' }> =>
        'method' in w &&
        w.method === 'event' &&
        w.params.threadId === tid &&
        w.params.event.type === 'kernel_trace')
      expect(traceEvents).toHaveLength(1)
      expect(traceEvents[0].params.event).toMatchObject({
        type: 'kernel_trace',
        urlPath: '/trace-ok',
      })

      const date = new Date().toISOString().slice(0, 10)
      const logPath = join(tmp, 'logs', 'sessions', date, 'host-session-trace.jsonl')
      await until(async () => {
        try {
          const text = await readFile(logPath, 'utf8')
          return text.includes('"type":"trace_request"') && text.includes('"sessionId":"host-session-trace"')
        } catch {
          return false
        }
      })
      const text = await readFile(logPath, 'utf8')
      expect(text).toContain('"type":"trace_request"')
      expect(text).toContain('"sessionId":"host-session-trace"')
      expect(text).toContain('"urlPath":"/trace-ok"')
    } finally {
      server.close()
      if (oldConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = oldConfigDir
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('daemon kernel_trace drain 按 thread 隔离，不把并发 thread 的 trace 串路由', async () => {
    const oldConfigDir = process.env.LOOM_CONFIG_DIR
    const tmp = await mkdtemp(join(tmpdir(), 'loom-app-server-trace-threads-'))
    process.env.LOOM_CONFIG_DIR = tmp

    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(req.url ?? 'ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('server listen failed')

    let releaseA: (() => void) | undefined
    const aCanYield = new Promise<void>((resolve) => { releaseA = resolve })
    let bFetched = false
    let threadA = ''
    let threadB = ''

    try {
      const writes: DaemonOutbound[] = []
      const ch = makeChannel<DaemonRequest>()
      const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
      const resultFor = (id: number) =>
        writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
      const fakeRunTurn: TurnRunner = async function* ({ threadId }) {
        const path = threadId === threadA ? '/trace-a' : '/trace-b'
        await fetch(`http://127.0.0.1:${addr.port}${path}`)
        if (threadId === threadB) bFetched = true
        if (threadId === threadA) await aCanYield
        yield { type: 'result', subtype: 'success' }
      }
      const done = runAppServerDaemon({ io, runTurn: fakeRunTurn })

      ch.push({ id: 1, method: 'initialize', params: {} })
      await until(() => !!resultFor(1))
      ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r', sessionId: 'host-session-a' } })
      await until(() => !!resultFor(2))
      threadA = resultFor(2)!.result.threadId as string
      ch.push({ id: 3, method: 'thread/start', params: { cwd: '/r', sessionId: 'host-session-b' } })
      await until(() => !!resultFor(3))
      threadB = resultFor(3)!.result.threadId as string

      ch.push({ id: 4, method: 'turn/send', params: { threadId: threadA, text: 'a' } })
      ch.push({ id: 5, method: 'turn/send', params: { threadId: threadB, text: 'b' } })
      await until(() => bFetched)
      releaseA?.()
      await until(() => !!resultFor(4) && !!resultFor(5))
      ch.close()
      await done

      const traceByThread = new Map<string, string[]>()
      for (const w of writes) {
        if (!('method' in w) || w.method !== 'event' || w.params.event.type !== 'kernel_trace') continue
        const arr = traceByThread.get(w.params.threadId) ?? []
        arr.push(String(w.params.event.urlPath ?? ''))
        traceByThread.set(w.params.threadId, arr)
      }
      expect(traceByThread.get(threadA)).toEqual(['/trace-a'])
      expect(traceByThread.get(threadB)).toEqual(['/trace-b'])
    } finally {
      server.close()
      if (oldConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = oldConfigDir
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('daemon turn 失败时也 drain 当前 thread kernel_trace，避免残留到下一轮', async () => {
    const oldConfigDir = process.env.LOOM_CONFIG_DIR
    const tmp = await mkdtemp(join(tmpdir(), 'loom-app-server-trace-failed-turn-'))
    process.env.LOOM_CONFIG_DIR = tmp

    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('server listen failed')

    try {
      const writes: DaemonOutbound[] = []
      const ch = makeChannel<DaemonRequest>()
      const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
      const resultFor = (id: number) =>
        writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
      const errorFor = (id: number) =>
        writes.find((w) => 'id' in w && w.id === id && 'error' in w) as { id: number; error: any } | undefined
      let turnSeq = 0
      const fakeRunTurn: TurnRunner = async function* () {
        turnSeq++
        if (turnSeq === 1) {
          await fetch(`http://127.0.0.1:${addr.port}/failed-turn`)
          throw new Error('boom after trace')
        }
        yield { type: 'result', subtype: 'success' }
      }
      const done = runAppServerDaemon({ io, runTurn: fakeRunTurn })

      ch.push({ id: 1, method: 'initialize', params: {} })
      await until(() => !!resultFor(1))
      ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r', sessionId: 'host-session-failed-turn' } })
      await until(() => !!resultFor(2))
      const tid = resultFor(2)!.result.threadId as string

      ch.push({ id: 3, method: 'turn/send', params: { threadId: tid, text: 'fail' } })
      await until(() => !!errorFor(3))
      const failedTurnTraceCount = writes.filter((w) =>
        'method' in w &&
        w.method === 'event' &&
        w.params.threadId === tid &&
        w.params.event.type === 'kernel_trace' &&
        w.params.event.urlPath === '/failed-turn').length
      expect(failedTurnTraceCount).toBe(1)

      ch.push({ id: 4, method: 'turn/send', params: { threadId: tid, text: 'next' } })
      await until(() => !!resultFor(4))
      const finalTraceCount = writes.filter((w) =>
        'method' in w &&
        w.method === 'event' &&
        w.params.threadId === tid &&
        w.params.event.type === 'kernel_trace' &&
        w.params.event.urlPath === '/failed-turn').length
      expect(finalTraceCount).toBe(1)

      ch.close()
      await done
    } finally {
      server.close()
      if (oldConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = oldConfigDir
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('daemon 不把上一轮迟到 trace drain 到下一轮，但保留非 trace side-channel 事件', async () => {
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const trace = (path: string) => ({
      type: 'kernel_trace' as const,
      trace_id: path,
      method: 'GET',
      url_host: 'h',
      url_path: path,
      latency_ms: 1,
      attempt: 1,
      started_at_ms: 0,
    })
    let lateSideChannelEnqueued = false
    const fakeRunTurn: TurnRunner = async function* ({ text }) {
      if (text === 'first') {
        yield { type: 'result', subtype: 'success' }
        setTimeout(() => {
          enqueueSdkEvent(trace('/late-first'))
          enqueueSdkEvent({
            type: 'system',
            subtype: 'task_notification',
            task_id: 'task-late-first',
            status: 'completed',
            output_file: '',
            summary: 'late task completed',
          })
          lateSideChannelEnqueued = true
        }, 0)
        return
      }
      yield { type: 'assistant', message: { content: [{ type: 'text', text: 'second' }] } }
      yield { type: 'result', subtype: 'success' }
    }
    const done = runAppServerDaemon({ io, runTurn: fakeRunTurn })

    ch.push({ id: 1, method: 'initialize', params: {} })
    await until(() => !!resultFor(1))
    ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r', sessionId: 'host-session-stale-trace' } })
    await until(() => !!resultFor(2))
    const tid = resultFor(2)!.result.threadId as string

    ch.push({ id: 3, method: 'turn/send', params: { threadId: tid, text: 'first' } })
    await until(() => !!resultFor(3))
    await until(() => lateSideChannelEnqueued)

    ch.push({ id: 4, method: 'turn/send', params: { threadId: tid, text: 'second' } })
    await until(() => !!resultFor(4))
    ch.close()
    await done

    const traceEvents = writes.filter((w): w is Extract<DaemonOutbound, { method: 'event' }> =>
      'method' in w &&
      w.method === 'event' &&
      w.params.threadId === tid &&
      w.params.event.type === 'kernel_trace')
    expect(traceEvents.map((w) => w.params.event.urlPath)).not.toContain('/late-first')
    const taskEvents = writes.filter((w): w is Extract<DaemonOutbound, { method: 'event' }> =>
      'method' in w &&
      w.method === 'event' &&
      w.params.threadId === tid &&
      w.params.event.type === 'task_notification')
    expect(taskEvents.map((w) => w.params.event.taskId)).toContain('task-late-first')
  })

  it('注入 io + runTurn：组合控制面端到端（initialize / thread / turn 事件标 threadId）', async () => {
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const events = () => writes.filter((w): w is Extract<DaemonOutbound, { method: 'event' }> => 'method' in w)

    // 注入 fake runTurn 跳过真实 bootstrap（bootstrap+ask 走 in-process / smoke 验证，不在控制面单测里）。
    const fakeRunTurn: TurnRunner = async function* ({ text }) {
      // E1：fake yield raw 帧，经 daemon normalizer 产 typed assistant_text(text=echo:...) / result。
      yield { type: 'assistant', message: { content: [{ type: 'text', text: `echo:${text}` }] } }
      yield { type: 'result', subtype: 'success' }
    }
    const done = runAppServerDaemon({ io, runTurn: fakeRunTurn, options: { serverName: 'prod-test', serverVersion: '1.0' } })

    ch.push({ id: 1, method: 'initialize', params: {} })
    await until(() => !!resultFor(1))
    expect(resultFor(1)!.result.serverInfo).toEqual({ name: 'prod-test', version: '1.0' })

    ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(2))
    const tid = resultFor(2)!.result.threadId as string

    ch.push({ id: 3, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
    await until(() => !!resultFor(3))
    ch.close()
    await done

    const evs = events()
    expect(evs.map((e) => e.params.event.type)).toEqual(['assistant_text', 'result'])
    expect(evs.every((e) => e.params.threadId === tid)).toBe(true)
    expect((evs[0]!.params.event as any).text).toBe('echo:hi')
    expect(resultFor(3)!.result).toEqual({ ok: true })
  })

  // ===== A2：slash 命令 / MCP 状态控制面 =====

  it('thread/reloadCommands：路由 onReloadCommands(threadId) → {commands,agents}；未知 thread → error', async () => {
    const calls: string[] = []
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const errorFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'error' in w) as { id: number; error: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {
      onReloadCommands: async (threadId) => {
        calls.push(threadId)
        return { commands: [{ name: 'foo', description: 'd', source: 'builtin' }], agents: [{ name: 'bar' }] }
      },
    })
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string

    ch.push({ id: 2, method: 'thread/reloadCommands', params: { threadId: tid } })
    await until(() => !!resultFor(2))
    expect(calls).toEqual([tid])
    expect(resultFor(2)!.result).toEqual({
      commands: [{ name: 'foo', description: 'd', source: 'builtin' }],
      agents: [{ name: 'bar' }],
    })

    ch.push({ id: 3, method: 'thread/reloadCommands', params: { threadId: 'nope' } })
    await until(() => !!errorFor(3))
    expect(errorFor(3)!.error.code).toBe('unknown_thread')
    ch.close()
    await done
  })

  it('thread/reloadCommands：无 onReloadCommands responder → 回空（不抛）', async () => {
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const done = runAppServerDispatch(io, noopRunner, {})
    ch.push({ id: 1, method: 'thread/start', params: { cwd: '/r' } })
    await until(() => !!resultFor(1))
    const tid = resultFor(1)!.result.threadId as string
    ch.push({ id: 2, method: 'thread/reloadCommands', params: { threadId: tid } })
    await until(() => !!resultFor(2))
    expect(resultFor(2)!.result).toEqual({ commands: [], agents: [] })
    ch.close()
    await done
  })

  it('mcp/status：路由 onMcpStatus → {mcpServers}；无 responder → 空列表', async () => {
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const servers = [{ name: 'srv', status: 'connected', config: { type: 'stdio', command: 'x' } }]
    const done = runAppServerDispatch(io, noopRunner, { onMcpStatus: () => servers })
    ch.push({ id: 1, method: 'mcp/status', params: {} })
    await until(() => !!resultFor(1))
    expect(resultFor(1)!.result).toEqual({ mcpServers: servers })
    ch.close()
    await done

    // 无 responder：另起一轮，回空列表（不抛）。
    const writes2: DaemonOutbound[] = []
    const ch2 = makeChannel<DaemonRequest>()
    const io2: DaemonIO = { read: () => ch2.stream(), write: (m) => writes2.push(m) }
    const done2 = runAppServerDispatch(io2, noopRunner, {})
    ch2.push({ id: 1, method: 'mcp/status', params: {} })
    await until(() => writes2.some((w) => 'id' in w && w.id === 1 && 'result' in w))
    expect((writes2.find((w) => 'id' in w && w.id === 1) as any).result).toEqual({ mcpServers: [] })
    ch2.close()
    await done2
  })

  it('mcp/reconnect：路由 onMcpReconnect → 刷新后 {mcpServers}；无 responder → 空列表（A2(a)）', async () => {
    const writes: DaemonOutbound[] = []
    const ch = makeChannel<DaemonRequest>()
    const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
    const resultFor = (id: number) =>
      writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined
    const refreshed = [{ name: 'srv', status: 'connected', config: { type: 'stdio', command: 'x' } }]
    let reconnectCalled = false
    const done = runAppServerDispatch(io, noopRunner, {
      onMcpReconnect: async () => {
        reconnectCalled = true
        return refreshed
      },
    })
    ch.push({ id: 1, method: 'mcp/reconnect', params: { serverName: 'srv' } })
    await until(() => !!resultFor(1))
    expect(reconnectCalled).toBe(true)
    expect(resultFor(1)!.result).toEqual({ mcpServers: refreshed })
    ch.close()
    await done

    // 无 responder：回空列表（不抛）。
    const writes2: DaemonOutbound[] = []
    const ch2 = makeChannel<DaemonRequest>()
    const io2: DaemonIO = { read: () => ch2.stream(), write: (m) => writes2.push(m) }
    const done2 = runAppServerDispatch(io2, noopRunner, {})
    ch2.push({ id: 1, method: 'mcp/reconnect', params: {} })
    await until(() => writes2.some((w) => 'id' in w && w.id === 1 && 'result' in w))
    expect((writes2.find((w) => 'id' in w && w.id === 1) as any).result).toEqual({ mcpServers: [] })
    ch2.close()
    await done2
  })
})

// ===== A4：typed-events 协商 + thread/read 删除 =====

/**
 * 辅助函数：发 initialize（携带 capabilities）+ thread/start + turn/send，收集 turn 事件。
 * rawFrames 是假 TurnRunner yield 的原始帧（Record<string,unknown>）；若协商了 typed-events，
 * daemon 应把每帧过 AppServerNormalizer 转为 typed ServerEvent 再 emit，否则原样 emit。
 */
async function runDaemonTurnCapture(opts: {
  capabilities: string[]
  rawFrames: Record<string, unknown>[]
}): Promise<Record<string, unknown>[]> {
  const writes: DaemonOutbound[] = []
  const ch = makeChannel<DaemonRequest>()
  const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
  const resultFor = (id: number) =>
    writes.find((w) => 'id' in w && w.id === id && 'result' in w) as { id: number; result: any } | undefined

  // fake runner yields the raw frames
  const fakeRunner: TurnRunner = async function* () {
    for (const f of opts.rawFrames) yield f as any
  }

  const done = runAppServerDispatch(io, fakeRunner, {})

  // Step 1: initialize with capabilities
  ch.push({ id: 1, method: 'initialize', params: { capabilities: opts.capabilities } })
  await until(() => !!resultFor(1))

  // Step 2: start thread
  ch.push({ id: 2, method: 'thread/start', params: { cwd: '/r' } })
  await until(() => !!resultFor(2))
  const tid = resultFor(2)!.result.threadId as string

  // Step 3: send turn
  ch.push({ id: 3, method: 'turn/send', params: { threadId: tid, text: 'hi' } })
  await until(() => !!resultFor(3))
  ch.close()
  await done

  const events = writes
    .filter((w): w is Extract<DaemonOutbound, { method: 'event' }> => 'method' in w)
    .map((w) => w.params.event as Record<string, unknown>)
  return events
}

async function dispatchExpectError(req: DaemonRequest): Promise<{ code: string; message: string }> {
  const writes: DaemonOutbound[] = []
  const ch = makeChannel<DaemonRequest>()
  const io: DaemonIO = { read: () => ch.stream(), write: (m) => writes.push(m) }
  const done = runAppServerDispatch(io, noopRunner, {})
  ch.push({ id: 1, ...req })
  await until(() => writes.some((w) => 'id' in w && w.id === 1 && 'error' in w))
  ch.close()
  await done
  const err = writes.find((w) => 'id' in w && w.id === 1 && 'error' in w) as
    | { error: { code: string; message: string } }
    | undefined
  if (!err) throw new Error('expected error response not found')
  return err.error
}

describe('Phase 6 终态：daemon 恒 emit typed v1 + thread/read 删除', () => {
  it('daemon 恒 emit typed v1 事件（不再依赖 typed-events 协商，E1）', async () => {
    const out = await runDaemonTurnCapture({
      // E1 后 capabilities 不再影响 turn 事件格式：即使空声明，daemon 仍归一化为 typed v1。
      capabilities: ['thread-api'],
      rawFrames: [
        { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'hi' }] } },
      ],
    })
    expect(out).toContainEqual(expect.objectContaining({ type: 'assistant_text', text: 'hi' }))
    // 终态无 raw 回退：不应出现原始 {type:"assistant"} 帧。
    expect(out.some((e) => (e as { type?: string }).type === 'assistant')).toBe(false)
  })

  it('thread/read method 已移除 → unknown_method', async () => {
    const err = await dispatchExpectError({ method: 'thread/read', params: { threadId: 'x' } })
    expect(err.code).toBe('unknown_method')
  })
})
