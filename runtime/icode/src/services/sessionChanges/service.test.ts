import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSessionChanges, getStoreOfService, readDetailForService } from './service.js'
import type { SessionChangesService } from './types.js'

/**
 * T2 净差异服务的行为反证（spec 2026-09-07-composer-diff-summary §5 / 实施计划 §4）。
 * 全部用真实临时目录文件操作，不手工注入最终统计——要反证的正是「逐次累计」与
 * 「丢基线当空文件」两类错误实现。
 */

let tempDir: string
let configDir: string

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'loom-session-changes-'))
  configDir = mkdtempSync(join(tmpdir(), 'loom-session-changes-config-'))
})

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true })
  rmSync(configDir, { recursive: true, force: true })
})

async function openService(sessionId: string, cwd: string): Promise<SessionChangesService> {
  const opened = await openSessionChanges({ sessionId, cwd, configDir })
  if (!opened.available) throw new Error(`openSessionChanges 不可用: ${opened.reason}`)
  return opened.service
}

describe('净差异的核心语义', () => {
  let service: SessionChangesService
  let sessionSeq = 0
  beforeEach(async () => {
    // 每个用例独立 sessionId：同 key 会复用底层服务与持久化清单，跨用例会互相污染
    sessionSeq += 1
    service = await openService(`s-core-${sessionSeq}`, tempDir)
  })
  afterEach(async () => {
    await service.dispose()
  })

  test('原文件 A→B→A 后计数为 0（反证：逐次累计会得 +1+1）', async () => {
    const filePath = join(tempDir, 'a.txt')
    writeFileSync(filePath, 'old\n')
    await service.prepareExecution({ toolUseId: 't1', tracking: 'captured' })
    const first = service.beginCapture({
      filePath,
      toolUseId: 't1',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'new\n')
    await service.finishCapture(first!, 'completed')
    await service.finishExecution('t1', 'completed')
    expect(service.readSnapshot().totals).toEqual({ additions: 1, deletions: 1 })

    // 第二次改回原样
    await service.prepareExecution({ toolUseId: 't2', tracking: 'captured' })
    const second = service.beginCapture({
      filePath,
      toolUseId: 't2',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'old\n')
    await service.finishCapture(second!, 'completed')
    await service.finishExecution('t2', 'completed')
    expect((await service.refresh()).confirmedFileCount).toBe(0)
    expect(service.readSnapshot().totals).toEqual({ additions: 0, deletions: 0 })
  })

  test('空文件不存在→存在计数为 1；存在→不存在为删除；新增→删除回到 0', async () => {
    const filePath = join(tempDir, 'created.txt')
    // 不存在 → 存在（空文件）：added 计 1
    await service.prepareExecution({ toolUseId: 't1', tracking: 'captured' })
    const c1 = service.beginCapture({ filePath, toolUseId: 't1', before: { exists: false } })
    writeFileSync(filePath, '')
    await service.finishCapture(c1!, 'completed')
    await service.finishExecution('t1', 'completed')
    const snap1 = await service.refresh()
    expect(snap1.confirmedFileCount).toBe(1)
    const created = snap1.files.find(f => f.path.endsWith('created.txt'))
    expect(created?.changeKind).toBe('added')

    // 存在 → 不存在：deleted
    await service.prepareExecution({ toolUseId: 't2', tracking: 'captured' })
    const c2 = service.beginCapture({
      filePath,
      toolUseId: 't2',
      before: { exists: true, bytes: new Uint8Array(0) },
    })
    rmSync(filePath)
    await service.finishCapture(c2!, 'completed')
    await service.finishExecution('t2', 'completed')
    const snap2 = await service.refresh()
    expect(snap2.confirmedFileCount).toBe(0)
  })

  test('同一文件多次编辑只算一个文件', async () => {
    const filePath = join(tempDir, 'multi.txt')
    writeFileSync(filePath, 'line1\n')
    for (let i = 0; i < 3; i++) {
      await service.prepareExecution({ toolUseId: `t${i}`, tracking: 'captured' })
      const token = service.beginCapture({
        filePath,
        toolUseId: `t${i}`,
        before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
      })
      writeFileSync(filePath, `line1\nline${i + 2}\n`)
      await service.finishCapture(token!, 'completed')
      await service.finishExecution(`t${i}`, 'completed')
    }
    const snap = await service.refresh()
    expect(snap.confirmedFileCount).toBe(1)
  })

  test('被拒绝/取消且无内容变化不计数', async () => {
    const filePath = join(tempDir, 'rejected.txt')
    writeFileSync(filePath, 'stable\n')
    await service.prepareExecution({ toolUseId: 't-denied', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 't-denied',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    // 文件没动，工具被拒绝
    await service.finishCapture(token!, 'cancelled')
    await service.finishExecution('t-denied', 'cancelled')
    const snap = await service.refresh()
    expect(snap.confirmedFileCount).toBe(0)
  })

  test('失败但留下实际修改时仍统计磁盘净变化', async () => {
    const filePath = join(tempDir, 'failed.txt')
    writeFileSync(filePath, 'base\n')
    await service.prepareExecution({ toolUseId: 't-fail', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 't-fail',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'base\nchanged\n')
    await service.finishCapture(token!, 'failed')
    await service.finishExecution('t-fail', 'failed')
    const snap = await service.refresh()
    expect(snap.confirmedFileCount).toBe(1)
    expect(snap.totals).toEqual({ additions: 1, deletions: 0 })
  })

  test('首次失败且未写入的尝试不固定基线；第二次成功以第二次写前内容为基线', async () => {
    const filePath = join(tempDir, 'retry.txt')
    writeFileSync(filePath, 'v1\n')
    // 第一次尝试失败，文件未动
    await service.prepareExecution({ toolUseId: 't-a', tracking: 'captured' })
    const t1 = service.beginCapture({
      filePath,
      toolUseId: 't-a',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    await service.finishCapture(t1!, 'failed')
    await service.finishExecution('t-a', 'failed')
    // 外部修改
    writeFileSync(filePath, 'v2\n')
    // 第二次尝试成功：基线是第二次写前内容 v2（不是 v1）
    await service.prepareExecution({ toolUseId: 't-b', tracking: 'captured' })
    const t2 = service.beginCapture({
      filePath,
      toolUseId: 't-b',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'v3\n')
    await service.finishCapture(t2!, 'completed')
    await service.finishExecution('t-b', 'completed')
    const snap = await service.refresh()
    // v2 → v3：+1 -1，而不是 v1 → v3
    expect(snap.totals).toEqual({ additions: 1, deletions: 1 })
  })
})

describe('覆盖状态（trackingCoverage / statsCoverage）', () => {
  let service: SessionChangesService
  let sessionSeq = 0
  beforeEach(async () => {
    sessionSeq += 1
    service = await openService(`s-coverage-${sessionSeq}`, tempDir)
  })
  afterEach(async () => {
    await service.dispose()
  })

  test('untracked 执行记录 coverage gap，refresh 不抹除', async () => {
    await service.prepareExecution({ toolUseId: 't-bash', tracking: 'untracked' })
    service.markCoverageGap('bash:unverified-write', 't-bash')
    await service.finishExecution('t-bash', 'completed')
    const snap = await service.refresh()
    expect(snap.trackingCoverage).toBe('partial')
    expect(snap.reasons.some(r => r.includes('bash:unverified-write'))).toBe(true)
    // 再 refresh 一次：历史 gap 不因刷新消失
    const snap2 = await service.refresh()
    expect(snap2.trackingCoverage).toBe('partial')
  })

  test('readOnly 执行不产生 coverage gap', async () => {
    await service.prepareExecution({ toolUseId: 't-read', tracking: 'readOnly' })
    await service.finishExecution('t-read', 'completed')
    const snap = await service.refresh()
    expect(snap.trackingCoverage).toBe('complete')
  })

  test('纯二进制内容变化计为文件数但行数未知（不填 0）', async () => {
    const filePath = join(tempDir, 'logo.bin')
    await service.prepareExecution({ toolUseId: 't-bin', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 't-bin',
      before: { exists: true, bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]) },
    })
    writeFileSync(filePath, new Uint8Array([0xff, 0xfe, 0x02, 0x03]))
    await service.finishCapture(token!, 'completed')
    await service.finishExecution('t-bin', 'completed')
    const snap = await service.refresh()
    expect(snap.confirmedFileCount).toBe(1)
    const entry = snap.files.find(f => f.path.endsWith('logo.bin'))
    expect(entry).toBeTruthy()
    expect(entry!.textStats).toBeUndefined()
    expect(entry!.statsUnavailableReason).toBeTruthy()
  })
})

describe('会话身份与隔离', () => {
  test('不同 sessionId 的服务相互隔离', async () => {
    const s1 = await openService('iso-1', tempDir)
    const s2 = await openService('iso-2', tempDir)
    const filePath = join(tempDir, 'iso.txt')
    writeFileSync(filePath, 'x\n')
    await s1.prepareExecution({ toolUseId: 't', tracking: 'captured' })
    const token = s1.beginCapture({
      filePath,
      toolUseId: 't',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'y\n')
    await s1.finishCapture(token!, 'completed')
    await s1.finishExecution('t', 'completed')
    const snap1 = await s1.refresh()
    expect(snap1.confirmedFileCount).toBe(1)
    const snap2 = await s2.refresh()
    expect(snap2.confirmedFileCount).toBe(0)
    await s1.dispose()
    await s2.dispose()
  })

  test('快照 revision 在状态变化后递增，订阅者收到推送', async () => {
    const service = await openService('s-rev', tempDir)
    const revs: number[] = []
    const unsub = service.subscribe(s => revs.push(s.revision))
    const filePath = join(tempDir, 'rev.txt')
    writeFileSync(filePath, 'a\n')
    await service.prepareExecution({ toolUseId: 't', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 't',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'b\n')
    await service.finishCapture(token!, 'completed')
    await service.finishExecution('t', 'completed')
    await service.refresh()
    const final = service.readSnapshot()
    expect(final.revision).toBeGreaterThan(0)
    expect(revs.length).toBeGreaterThan(0)
    unsub()
    await service.dispose()
  })

  test('同 key 二次 attach 复用底层服务，先释放一个不影响另一个', async () => {
    const a = await openService('s-shared', tempDir)
    const b = await openService('s-shared', tempDir)
    const before = a.readSnapshot()
    // a 的变更对 b 可见（同 sessionKey 复用）
    const filePath = join(tempDir, 'shared.txt')
    writeFileSync(filePath, 'one\n')
    await a.prepareExecution({ toolUseId: 't', tracking: 'captured' })
    const token = a.beginCapture({
      filePath,
      toolUseId: 't',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    writeFileSync(filePath, 'two\n')
    await a.finishCapture(token!, 'completed')
    await a.finishExecution('t', 'completed')
    await a.refresh()
    expect(b.readSnapshot().revision).toBeGreaterThan(before.revision)
    await a.dispose()
    // b 仍可用
    await b.refresh()
    await b.dispose()
  })

  test('缺失身份（空 sessionId / 空 cwd）返回不可用', async () => {
    const noId = await openSessionChanges({ sessionId: '', cwd: tempDir, configDir })
    expect(noId.available).toBe(false)
    const noCwd = await openSessionChanges({ sessionId: 'x', cwd: '', configDir })
    expect(noCwd.available).toBe(false)
  })
})

describe('持久化与恢复', () => {
  test('刷新回收无引用旧内容，同时保留有效租约', async () => {
    const service = await openService('object-gc', tempDir)
    try {
      const filePath = join(tempDir, 'gc.txt')
      const token = service.beginCapture({ filePath, toolUseId: 't', before: { exists: false } })
      writeFileSync(filePath, 'first')
      await service.finishCapture(token!, 'completed')
      const snap = await service.refresh()
      const detail = readDetailForService(service, snap.files[0]!.fileId, snap.revision)
      if ('error' in detail || !detail.right.exists) throw new Error('no detail')
      for (let i = 0; i < 6; i++) { writeFileSync(filePath, `version ${i}`); await service.refresh() }
      const store = getStoreOfService(service)!
      const { sessionKeyDigest } = await import('./store.js')
      expect(Buffer.from(store.getObject(detail.right.contentId)!).toString()).toBe('first')
      const objects = join(configDir, 'session-changes-v1', sessionKeyDigest(store.sessionKey), 'objects')
      expect(readdirSync(objects).length).toBeLessThanOrEqual(2)
      store.releaseLease(detail.leaseId)
      await service.refresh()
      expect(readdirSync(objects)).toHaveLength(1)
    } finally { await service.dispose() }
  })

  test('空闲期外部保存已跟踪文件会自动更新统计', async () => {
    const service = await openService('idle-watch', tempDir)
    try {
      const filePath = join(tempDir, 'watch.txt')
      const token = service.beginCapture({ filePath, toolUseId: 't', before: { exists: false } })
      writeFileSync(filePath, 'first\n')
      await service.finishCapture(token!, 'completed')
      await service.finishExecution('t', 'completed')
      await new Promise(r => setTimeout(r, 600))
      writeFileSync(filePath, 'first\nsecond\n')
      const deadline = Date.now() + 2500
      while (service.readSnapshot().totals.additions !== 2 && Date.now() < deadline) await new Promise(r => setTimeout(r, 40))
      expect(service.readSnapshot().totals.additions).toBe(2)
    } finally { await service.dispose() }
  })

  test('详情使用统计版本的内容，不读取点击时的磁盘', async () => {
    const service = await openService('revision-content', tempDir)
    try {
      const filePath = join(tempDir, 'revision-content.txt')
      const token = service.beginCapture({ filePath, toolUseId: 't', before: { exists: false } })
      writeFileSync(filePath, 'snapshot\n')
      await service.finishCapture(token!, 'completed')
      const snap = await service.refresh()
      writeFileSync(filePath, 'later\n')
      const detail = readDetailForService(service, snap.files[0]!.fileId, snap.revision)
      expect('error' in detail).toBe(false)
      if ('error' in detail || !detail.right.exists) throw new Error('missing detail')
      const store = getStoreOfService(service)!
      expect(Buffer.from(store.getObject(detail.right.contentId)!).toString()).toBe('snapshot\n')
      store.releaseLease(detail.leaseId)
    } finally { await service.dispose() }
  })

  test('恢复后仍保留未覆盖工具和未完成写入的覆盖缺口', async () => {
    const service = await openService('coverage-recovery', tempDir)
    await service.prepareExecution({ toolUseId: 'shell', tracking: 'untracked' })
    await service.finishExecution('shell', 'completed')
    await service.dispose()
    const restored = await openService('coverage-recovery', tempDir)
    try {
      expect((await restored.refresh()).trackingCoverage).toBe('partial')
    } finally { await restored.dispose() }
    const interrupted = await openService('pending-recovery', tempDir)
    await interrupted.prepareExecution({ toolUseId: 'write', tracking: 'captured' })
    await interrupted.dispose()
    const resumed = await openService('pending-recovery', tempDir)
    try {
      expect((await resumed.refresh()).trackingCoverage).toBe('partial')
    } finally { await resumed.dispose() }
  })

  test('基线对象缺失不将当前文件全部算为新增', async () => {
    const service = await openService('missing-baseline', tempDir)
    try {
      const filePath = join(tempDir, 'missing-baseline.txt')
      const token = service.beginCapture({ filePath, toolUseId: 't', before: { exists: true, bytes: Buffer.from('old\n') } })
      writeFileSync(filePath, 'new\n')
      await service.finishCapture(token!, 'completed')
      const store = getStoreOfService(service)!
      const { sessionKeyDigest } = await import('./store.js')
      const baseline = store.readManifest().files[0]!.baseline
      if (!baseline.exists) throw new Error('missing baseline')
      rmSync(join(configDir, 'session-changes-v1', sessionKeyDigest(store.sessionKey), 'objects', baseline.contentId))
      const snap = await service.refresh()
      expect(snap.confirmedFileCount).toBe(0)
      expect(snap.files[0]?.verification).toBe('unknown')
      expect(snap.statsCoverage).not.toBe('complete')
    } finally { await service.dispose() }
  })

  test('dispose 后重新 attach 能恢复基线（净差异跨句柄保留）', async () => {
    const filePath = join(tempDir, 'persist.txt')
    writeFileSync(filePath, 'keep\n')
    {
      const service = await openService('s-persist', tempDir)
      await service.prepareExecution({ toolUseId: 't', tracking: 'captured' })
      const token = service.beginCapture({
        filePath,
        toolUseId: 't',
        before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
      })
      writeFileSync(filePath, 'keep\nchanged\n')
      await service.finishCapture(token!, 'completed')
      await service.finishExecution('t', 'completed')
      await service.refresh()
      await service.dispose()
    }
    const reopened = await openService('s-persist', tempDir)
    const snap = await reopened.refresh()
    expect(snap.confirmedFileCount).toBe(1)
    expect(snap.totals).toEqual({ additions: 1, deletions: 0 })
    await reopened.dispose()
  })
})
