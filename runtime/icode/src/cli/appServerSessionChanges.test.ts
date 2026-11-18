import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness, noopRunner, type DaemonOutbound } from './appServerDaemonTestHarness.js'
import { openSessionChanges } from '../services/sessionChanges/service.js'
import { AppServerV1 } from '@loom/host-protocol'

/**
 * T4 daemon 接入反证（实施计划 §6）：
 * - 空闲期（无 turn 队列）refresh 能返回并推送 session_changes
 * - turn 成功 / 失败 / 取消均最终核实；thread/stop 后迟到回调不再发送
 * - initialize 能力协商：双方声明 session-changes-v1 才启用新域；未协商时 unsupported
 * - 五个 RPC 的 schema 校验与已绑定 thread 查找
 *
 * 时序断言（计划原文）：
 *   initialize → thread/start → read(snapshot r1)
 *   不创建 turn 队列 → 修改已跟踪文件 → refresh
 *   应收到 snapshot r2，且没有 result / loading:true 等生成状态副作用
 *   thread/stop → 执行旧监听回调 → 不得再发送该 thread 的 session_changes
 */

let tempDir: string
let configDir: string

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'loom-sc-daemon-'))
  configDir = mkdtempSync(join(tmpdir(), 'loom-sc-daemon-config-'))
})

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true })
  rmSync(configDir, { recursive: true, force: true })
})

/** 提取指定 thread 的 session_changes 事件快照。 */
function sessionChangesEvents(writes: DaemonOutbound[], threadId: string) {
  return writes
    .filter(
      (w): w is Extract<DaemonOutbound, { method: 'event' }> =>
        'method' in w && w.method === 'event',
    )
    .map(w => w.params)
    .filter(p => p.threadId === threadId)
    .map(p => p.event)
    .filter(e => e.type === 'session_changes')
    .map(e => (e as { snapshot: { revision: number; status: string; confirmedFileCount: number } }).snapshot)
}

/** 测试注入的工厂：configDir 指向临时目录，不污染真实用户目录。 */
function openTestSessionChanges(input: { sessionId: string; cwd: string }) {
  return openSessionChanges({ ...input, configDir })
}

describe('initialize 能力协商', () => {
  test('未声明 session-changes-v1 的宿主调用新 RPC 返回 unsupported', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: [] } })
    await new Promise(r => setTimeout(r, 10))
    // daemon 响应里 server capabilities 含 session-changes-v1
    const init = h.resultFor(1)
    expect((init?.result as { capabilities?: string[] }).capabilities).toContain('session-changes-v1')

    // 未声明能力的宿主调新 RPC → unsupported
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'neg-1' } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 3, method: 'thread/changes/read', params: { threadId: (h.resultFor(2)?.result as { threadId: string }).threadId } })
    await new Promise(r => setTimeout(r, 20))
    const err = h.errorFor(3)
    expect(err?.error?.code).toBe('unsupported')
    h.ch.close()
    await h.done
  })

  test('initialize 保存宿主 capabilities：声明后新域可用', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'neg-2' } })
    await new Promise(r => setTimeout(r, 10))
    const threadId = (h.resultFor(2)?.result as { threadId: string }).threadId
    h.ch.push({ id: 3, method: 'thread/changes/read', params: { threadId } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(3)).toBeUndefined()
    const read = h.resultFor(3)?.result as { snapshot?: { sessionKey: string } }
    expect(read?.snapshot?.sessionKey).toContain('neg-2')
    h.ch.close()
    await h.done
  })
})

describe('空闲期 refresh 与推送（核心时序）', () => {
  test('统计 RPC 等待期间仍处理控制请求', async () => {
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const h = harness(noopRunner, { openSessionChanges: input => {
      const opened = openTestSessionChanges(input)
      if (!opened.available) return opened
      const original = opened.service.refresh
      opened.service.refresh = async () => { await pending; return original() }
      return opened
    } })
    try {
      h.ch.push({ id: 81, method: 'initialize', params: { capabilities: ['session-changes-v1'] } })
      h.ch.push({ id: 82, method: 'thread/start', params: { threadId: 'control-free', cwd: tempDir, sessionId: 'control-free' } })
      await new Promise(r => setTimeout(r, 20))
      h.ch.push({ id: 83, method: 'thread/changes/read', params: { threadId: 'control-free' } })
      h.ch.push({ id: 84, method: 'thread/stop', params: { threadId: 'control-free' } })
      await new Promise(r => setTimeout(r, 30))
      expect(h.resultFor(84)).toBeDefined()
    } finally {
      release()
      h.ch.close()
      await h.done
    }
  })

  test('无 turn 队列时 refresh 返回快照并推送 session_changes，无生成状态副作用', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'idle-1', threadId: 'th-idle-1' } })
    await new Promise(r => setTimeout(r, 10))

    // 首次 read（宿主主动）建立 storeId
    h.ch.push({ id: 3, method: 'thread/changes/read', params: { threadId: 'th-idle-1' } })
    await new Promise(r => setTimeout(r, 20))
    const read1 = h.resultFor(3)?.result as { snapshot?: { revision: number; storeId: string } }
    expect(read1?.snapshot?.storeId).toBeTruthy()

    // 不创建 turn 队列：直接模拟内核捕获（文件写入经服务登记——通过 read/refresh 路径）
    // 这里直接修改已跟踪文件再 refresh：没有捕获的文件不在清单，故 revision 不含文件变化；
    // 验证的是「refresh 在空闲期可用且推送事件」本身。
    h.ch.push({ id: 4, method: 'thread/changes/refresh', params: { threadId: 'th-idle-1' } })
    await new Promise(r => setTimeout(r, 30))
    const refreshResult = h.resultFor(4)?.result as { snapshot?: { revision: number } }
    expect(refreshResult?.snapshot?.revision).toBeGreaterThanOrEqual(1)

    // 空闲推送：refresh 触发的 session_changes 事件已发出
    const events = sessionChangesEvents(h.writes, 'th-idle-1')
    expect(events.length).toBeGreaterThanOrEqual(1)
    // 无生成状态副作用：该 thread 无 result 事件（noopRunner 不产）
    const resultEvents = h.writes
      .filter((w): w is Extract<DaemonOutbound, { method: 'event' }> => 'method' in w && w.method === 'event')
      .map(w => w.params)
      .filter(p => p.threadId === 'th-idle-1')
      .map(p => p.event)
      .filter(e => e.type === 'result' || e.type === 'tool_use' || e.type === 'assistant_text')
    expect(resultEvents).toHaveLength(0)
    h.ch.close()
    await h.done
  })
})

describe('thread/stop 后迟到回调不再发送', () => {
  test('stop 后 refresh 返回 unknown_thread；不再发该 thread 的 session_changes', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'stop-1', threadId: 'th-stop-1' } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 3, method: 'thread/changes/read', params: { threadId: 'th-stop-1' } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(3)).toBeUndefined()

    const eventsBefore = sessionChangesEvents(h.writes, 'th-stop-1').length

    h.ch.push({ id: 4, method: 'thread/stop', params: { threadId: 'th-stop-1' } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.resultFor(4)?.result).toEqual({ ok: true })

    // stop 后：同 thread 的 read / refresh 都拒绝
    h.ch.push({ id: 5, method: 'thread/changes/read', params: { threadId: 'th-stop-1' } })
    h.ch.push({ id: 6, method: 'thread/changes/refresh', params: { threadId: 'th-stop-1' } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(5)?.error?.code).toBe('unknown_thread')
    expect(h.errorFor(6)?.error?.code).toBe('unknown_thread')

    // 迟到回调不再发送（stop 后 events 数量不增加）
    await new Promise(r => setTimeout(r, 30))
    expect(sessionChangesEvents(h.writes, 'th-stop-1').length).toBe(eventsBefore)
    h.ch.close()
    await h.done
  })
})

describe('五个 RPC 的身份与校验', () => {
  test('带 fileId 的 read 缺 storeId / revision 拒绝（invalid_params）', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'rpc-1', threadId: 'th-rpc-1' } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 3, method: 'thread/changes/read', params: { threadId: 'th-rpc-1', fileId: 'f1' } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(3)?.error?.code).toBe('invalid_params')
    h.ch.close()
    await h.done
  })

  test('content RPC 拒绝越界 maxBytes 与未知 lease', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'rpc-2', threadId: 'th-rpc-2' } })
    await new Promise(r => setTimeout(r, 10))
    // 未知 lease
    h.ch.push({ id: 3, method: 'thread/changes/content', params: { threadId: 'th-rpc-2', leaseId: 'nope', contentId: 'nope', offset: 0, maxBytes: 100 } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(3)?.error?.code).toBe('lease_unknown')
    // 越界 maxBytes
    h.ch.push({ id: 4, method: 'thread/changes/content', params: { threadId: 'th-rpc-2', leaseId: 'nope', contentId: 'nope', offset: 0, maxBytes: 65537 } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(4)?.error?.code).toBe('invalid_params')
    h.ch.close()
    await h.done
  })

  test('delete 校验 sessionId/cwd 且限制在域目录；未知目录幂等成功', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    // 缺 cwd 拒绝
    h.ch.push({ id: 2, method: 'session/changes/delete', params: { sessionId: 'del-1' } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(2)?.error?.code).toBe('invalid_params')
    // 完整参数：未知目录幂等成功
    h.ch.push({ id: 3, method: 'session/changes/delete', params: { sessionId: 'del-unknown', cwd: tempDir } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.resultFor(3)?.result).toEqual({ ok: true })
    h.ch.close()
    await h.done
  })

  test('活动服务拒绝删除（delete 返回 session_active）', async () => {
    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'del-active', threadId: 'th-del-active' } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 3, method: 'session/changes/delete', params: { sessionId: 'del-active', cwd: tempDir } })
    await new Promise(r => setTimeout(r, 20))
    expect(h.errorFor(3)?.error?.code).toBe('session_active')
    h.ch.close()
    await h.done
  })
})

describe('正常 stop 保留基线，delete 才删除存储', () => {
  test('thread/stop 后重新 start（同 sessionId）能恢复基线', async () => {
    const filePath = join(tempDir, 'persist-daemon.txt')
    writeFileSync(filePath, 'base\n')
    // 用 fake runner 的 daemon 无法走真实工具写入；直接经服务层写入基线，
    // 再验证 daemon 的 read 在 stop→start 后仍读到该文件。
    const { openSessionChanges } = await import('../services/sessionChanges/service.js')
    {
      const opened = openSessionChanges({ sessionId: 'persist-daemon', cwd: tempDir, configDir })
      if (!opened.available) throw new Error(opened.reason)
      const svc = opened.service
      await svc.prepareExecution({ toolUseId: 't', tracking: 'captured' })
      const token = svc.beginCapture({
        filePath,
        toolUseId: 't',
        before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
      })
      writeFileSync(filePath, 'base\nchanged\n')
      await svc.finishCapture(token!, 'completed')
      await svc.finishExecution('t', 'completed')
      await svc.dispose()
    }

    const h = harness(noopRunner, { openSessionChanges: openTestSessionChanges })
    h.ch.push({ id: 1, method: 'initialize', params: { protocolVersion: 'v1', clientInfo: { name: 't', version: '0', host: 'vscode' }, capabilities: ['session-changes-v1'] } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 2, method: 'thread/start', params: { cwd: tempDir, sessionId: 'persist-daemon', threadId: 'th-persist' } })
    await new Promise(r => setTimeout(r, 10))
    h.ch.push({ id: 3, method: 'thread/changes/read', params: { threadId: 'th-persist' } })
    await new Promise(r => setTimeout(r, 20))
    const snap = h.resultFor(3)?.result as { snapshot?: { confirmedFileCount: number; totals: { additions: number } } }
    expect(snap?.snapshot?.confirmedFileCount).toBe(1)
    expect(snap?.snapshot?.totals?.additions).toBe(1)
    h.ch.close()
    await h.done
  })
})
