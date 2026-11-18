import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  buildSessionKey,
  deleteSessionChangesDomain,
  openSessionChangesStore,
  readDetail,
  sessionKeyDigest,
  StoreError,
  type SessionChangesStore,
} from './store.js'
import { SessionChangesBudget } from './budget.js'

/**
 * T2 存储层反证（实施计划 §4）：
 * - 原子清单：三类故障注入（对象已写、清单未写 / 清单引用对象缺失 / 写锁占用）不变成完整空会话
 * - 租约：60 秒过期、幂等释放、跨租约 contentId / 越界 offset / 过期引用拒绝
 * - 分块：读到一半刷新不改变后半段内容
 */

let tempDir: string
let configDir: string

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'loom-sc-store-'))
  configDir = mkdtempSync(join(tmpdir(), 'loom-sc-store-config-'))
})

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true })
  rmSync(configDir, { recursive: true, force: true })
})

function openStore(sessionId: string): SessionChangesStore {
  const r = openSessionChangesStore({ sessionId, cwd: tempDir, configDir })
  if (!r.available) throw new Error(`store 不可用: ${r.reason}`)
  return r.store
}

describe('内容对象与原子清单', () => {
  test('持锁进程退出后恢复同一域，存活进程锁仍不可抢占', () => {
    const source = new URL('./store.ts', import.meta.url).href
    const child = spawnSync(process.execPath, ['-e', `import {openSessionChangesStore} from ${JSON.stringify(source)}; const r=openSessionChangesStore(JSON.parse(process.env.LOOM_LOCK_TEST_INPUT)); if(!r.available) process.exit(2);`], {
      env: { ...process.env, LOOM_LOCK_TEST_INPUT: JSON.stringify({ sessionId: 'dead-owner', cwd: tempDir, configDir }) },
    })
    expect(child.status).toBe(0)
    const reopened = openSessionChangesStore({ sessionId: 'dead-owner', cwd: tempDir, configDir })
    expect(reopened.available).toBe(true)
    if (reopened.available) {
      const contender = openSessionChangesStore({ sessionId: 'dead-owner', cwd: tempDir, configDir })
      expect(contender.available).toBe(false)
      reopened.store.releaseLock()
    }
  })

  test('putObject 内容寻址去重：同字节同 id，不重复计费', () => {
    const store = openStore('dedup')
    const a = store.putObject(new TextEncoder().encode('hello'))
    const b = store.putObject(new TextEncoder().encode('hello'))
    expect(a.contentId).toBe(b.contentId)
    store.releaseLock()
  })

  test('对象已写、清单未写 → 重新打开不变成空会话（孤儿对象无害，基线在清单里才生效）', () => {
    const store = openStore('orphan')
    const obj = store.putObject(new TextEncoder().encode('base-data'))
    // 故意不 commitManifest（模拟崩溃窗口：对象落盘、清单未写）
    expect(existsSync(join(configDir, 'session-changes-v1', digestOf('orphan'), 'objects', obj.contentId))).toBe(true)
    const manifest = store.readManifest()
    expect(manifest.files).toHaveLength(0) // 清单确实没有该文件
    // 重新打开：清单为空（孤儿对象不计入统计），不会把未提交对象伪装成基线
    store.releaseLock()
    const reopened = openStore('orphan')
    expect(reopened.readManifest().files).toHaveLength(0)
    reopened.releaseLock()
  })

  test('commitManifest 原子替换：清单更新后重新打开能读回', () => {
    const store = openStore('atomic')
    const obj = store.putObject(new TextEncoder().encode('v1\n'))
    store.commitManifest(m => ({
      ...m,
      files: [
        { fileId: 'f1', filePath: join(tempDir, 'atomic.txt'), baseline: { exists: true, contentId: obj.contentId, totalBytes: obj.totalBytes }, toolUseId: 't', capturedAt: Date.now() },
      ],
    }))
    store.releaseLock()
    const reopened = openStore('atomic')
    expect(reopened.readManifest().files).toHaveLength(1)
    expect(reopened.readManifest().files[0].fileId).toBe('f1')
    reopened.releaseLock()
  })

  test('清单引用对象缺失（人为删除对象文件）→ openLease 拒绝（不伪装可读）', () => {
    const store = openStore('missing-obj')
    const obj = store.putObject(new TextEncoder().encode('gone'))
    store.commitManifest(m => ({
      ...m,
      files: [
        { fileId: 'f1', filePath: join(tempDir, 'm.txt'), baseline: { exists: true, contentId: obj.contentId, totalBytes: obj.totalBytes }, toolUseId: 't', capturedAt: Date.now() },
      ],
    }))
    rmSync(join(configDir, 'session-changes-v1', digestOf('missing-obj'), 'objects', obj.contentId))
    expect(() => store.openLease(1, [obj.contentId])).toThrow(StoreError)
    store.releaseLock()
  })

  test('写锁占用 → 第二次打开返回 store_in_use', () => {
    const first = openStore('locked')
    const second = openSessionChangesStore({ sessionId: 'locked', cwd: tempDir, configDir })
    expect(second.available).toBe(false)
    if (!second.available) expect(second.code).toBe('store_in_use')
    // 释放后可重新获得
    first.releaseLock()
    const third = openSessionChangesStore({ sessionId: 'locked', cwd: tempDir, configDir })
    expect(third.available).toBe(true)
    if (third.available) third.store.releaseLock()
  })
})

describe('租约与分块', () => {
  test('基础分块读取：base64 / totalBytes / nextOffset', () => {
    const store = openStore('chunk')
    const data = new TextEncoder().encode('0123456789abcdef') // 16 bytes
    const obj = store.putObject(data)
    const lease = store.openLease(1, [obj.contentId])
    const c1 = store.readChunk(lease, obj.contentId, 0, 8)
    expect(c1.base64).toBe(Buffer.from('01234567').toString('base64'))
    expect(c1.nextOffset).toBe(8)
    const c2 = store.readChunk(lease, obj.contentId, 8, 8)
    expect(c2.nextOffset).toBe(null)
    // 读块上限校验
    expect(() => store.readChunk(lease, obj.contentId, 0, SessionChangesBudget.MAX_CONTENT_CHUNK_BYTES + 1)).toThrow(StoreError)
    store.releaseLease(lease.leaseId)
    store.releaseLock()
  })

  test('幂等释放：重复 release 是 no-op；释放后读块拒绝', () => {
    const store = openStore('release')
    const obj = store.putObject(new TextEncoder().encode('data'))
    const lease = store.openLease(1, [obj.contentId])
    store.releaseLease(lease.leaseId)
    store.releaseLease(lease.leaseId) // 幂等
    expect(() => store.readChunk(lease, obj.contentId, 0, 4)).toThrow(StoreError)
    store.releaseLock()
  })

  test('跨租约 contentId 拒绝', () => {
    const store = openStore('cross')
    const objA = store.putObject(new TextEncoder().encode('aaaa'))
    const objB = store.putObject(new TextEncoder().encode('bbbb'))
    const leaseA = store.openLease(1, [objA.contentId])
    expect(() => store.readChunk(leaseA, objB.contentId, 0, 4)).toThrow(StoreError)
    store.releaseLock()
  })

  test('越界 offset 拒绝（负数 / 非整数 / 超 totalBytes）', () => {
    const store = openStore('offset')
    const obj = store.putObject(new TextEncoder().encode('1234'))
    const lease = store.openLease(1, [obj.contentId])
    expect(() => store.readChunk(lease, obj.contentId, -1, 2)).toThrow(StoreError)
    // @ts-expect-error 非整数是运行时边界（协议输入），故意传错类型
    expect(() => store.readChunk(lease, obj.contentId, 1.5, 2)).toThrow(StoreError)
    expect(() => store.readChunk(lease, obj.contentId, 5, 2)).toThrow(StoreError)
    store.releaseLock()
  })

  test('读到一半提交新 revision：后半段内容不变（租约固定该版本对象）', () => {
    const store = openStore('stable-read')
    const v1Bytes = new TextEncoder().encode('revision-one-content')
    const obj = store.putObject(v1Bytes)
    const lease = store.openLease(1, [obj.contentId])
    // 中途提交新 revision（对象内容寻址，旧对象不被改写）
    const v2Bytes = new TextEncoder().encode('revision-two-content!')
    store.putObject(v2Bytes)
    store.commitManifest(m => ({ ...m, revision: m.revision + 1 }))
    // 继续读旧租约的后半段：内容仍来自 v1 对象
    const chunk = store.readChunk(lease, obj.contentId, 0, 64)
    expect(Buffer.from(chunk.base64, 'base64').toString()).toBe('revision-one-content')
    store.releaseLock()
  })
})

describe('readDetail', () => {
  test('exists=false 与空内容严格区分；详情带租约', () => {
    const store = openStore('detail')
    const current = store.putObject(new TextEncoder().encode('after'))
    store.commitManifest(m => ({
      ...m,
      files: [
        { fileId: 'f1', filePath: join(tempDir, 'd.txt'), baseline: { exists: false }, current: { exists: true, ...current }, toolUseId: 't', capturedAt: Date.now() },
      ],
      revision: 1,
    }))
    const detail = readDetail(store, 'f1', 1)
    expect('error' in detail).toBe(false)
    if (!('error' in detail)) {
      expect(detail.left.exists).toBe(false)
      expect(detail.right.exists).toBe(true)
      expect(detail.right.totalBytes).toBe(5)
      expect(detail.leaseId).toBeTruthy()
    }
    store.releaseLock()
  })

  test('未知文件拒绝；超前的 revision 拒绝', () => {
    const store = openStore('detail-err')
    const r1 = readDetail(store, 'nope', 0, undefined)
    expect('error' in r1 ? r1.code : '').toBe('file_unknown')
    store.commitManifest(m => ({
      ...m,
      files: [
        { fileId: 'f1', filePath: join(tempDir, 'x.txt'), baseline: { exists: false }, toolUseId: 't', capturedAt: Date.now() },
      ],
      revision: 3,
    }))
    const r2 = readDetail(store, 'f1', 9, undefined)
    expect('error' in r2 ? r2.code : '').toBe('revision_mismatch')
    const old = readDetail(store, 'f1', 1)
    expect('error' in old ? old.code : '').toBe('revision_mismatch')
    store.releaseLock()
  })
})

describe('域删除', () => {
  test('delete 限制在 session-changes-v1 目录内；未知目录幂等成功', () => {
    const store = openStore('del')
    const obj = store.putObject(new TextEncoder().encode('x'))
    store.releaseLock()
    const r1 = deleteSessionChangesDomain({ sessionId: 'del', cwd: tempDir, configDir })
    expect(r1.ok).toBe(true)
    // 已删除 → 目录不存在
    expect(existsSync(join(configDir, 'session-changes-v1', digestOf('del')))).toBe(false)
    // 幂等
    const r2 = deleteSessionChangesDomain({ sessionId: 'del', cwd: tempDir, configDir })
    expect(r2.ok).toBe(true)
    // 不触碰其它会话域
    const other = openStore('other')
    other.releaseLock()
    expect(existsSync(join(configDir, 'session-changes-v1', digestOf('other')))).toBe(true)
  })

  test('空身份拒绝', () => {
    const r = deleteSessionChangesDomain({ sessionId: '', cwd: tempDir, configDir })
    expect(r.ok).toBe(false)
  })
})

describe('sessionKey', () => {
  test('cwd 尾分隔符归一：同根不同写法得到同 key', () => {
    expect(buildSessionKey('s', '/a/b')).toBe(buildSessionKey('s', '/a/b/'))
    expect(buildSessionKey('s', '/a/b')).not.toBe(buildSessionKey('s', '/a/c'))
    expect(buildSessionKey('s1', '/a/b')).not.toBe(buildSessionKey('s2', '/a/b'))
  })
})

function digestOf(sessionId: string): string {
  return sessionKeyDigest(buildSessionKey(sessionId, tempDir))
}
