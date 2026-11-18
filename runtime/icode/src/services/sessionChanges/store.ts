// 会话净差异的持久化存储（spec 2026-09-07-composer-diff-summary §6.5）。
//
// 目录布局（configRoot 下按 sessionKey 摘要隔离）：
//   <configRoot>/session-changes-v1/<keyDigest>/
//     objects/<sha256>          内容对象（字节原样，内容寻址去重）
//     manifest.json             原子清单（先写对象，再整体替换清单）
//     .lock                     跨进程写锁（占用时报告 store_in_use，不并行写）
//
// sessionKey 由规范化 cwd 与宿主 sessionId 组合生成；目录名使用该组合的摘要，
// 禁止原始 sessionId 作为未校验路径片段。
import { createHash, randomUUID } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, unlinkSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SessionChangesBudget } from './budget.js'

/** 内容对象引用（按 sha256 内容寻址）。 */
export interface ContentObject {
  contentId: string
  totalBytes: number
}

/** 单文件的持久化记录。 */
export interface StoredFileEntry {
  fileId: string
  /** 规范化后的绝对路径（清单键）。 */
  filePath: string
  /** 基线内容对象；exists=false 表示基线时文件不存在。 */
  baseline: { exists: false } | { exists: true; contentId: string; totalBytes: number; mode?: number }
  /** 最近已提交统计版本的右侧；缺失表示尚未核实，不能拿实时磁盘替代。 */
  current?: { exists: false } | { exists: true; contentId: string; totalBytes: number }
  /** 首次捕获的工具身份（诊断用）。 */
  toolUseId: string
  capturedAt: number
}

/** 持久化清单。 */
export interface SessionManifest {
  version: 1
  sessionKey: string
  storeId: string
  /** 已提交的 revision（每会话单调递增）。 */
  revision: number
  files: StoredFileEntry[]
  coverageReasons: string[]
  /** 未完成标志：进入可能写入的执行阶段前保存；清单提交成功且无在途写入才清除。 */
  pendingWrite: boolean
  updatedAt: number
}

export type StoreOpenResult =
  | { available: true; store: SessionChangesStore }
  | { available: false; reason: string; code?: 'store_in_use' | 'corrupt_manifest' | 'invalid_identity' }

/** 详情读取租约。 */
export interface ContentLease {
  leaseId: string
  sessionKey: string
  revision: number
  contentIds: Set<string>
  expiresAt: number
}

export interface ReadDetailResult {
  sessionKey: string
  storeId: string
  revision: number
  fileId: string
  baselineId: string
  left: { exists: false } | { exists: true; contentId: string; totalBytes: number; encoding?: string }
  right: { exists: false } | { exists: true; contentId: string; totalBytes: number; encoding?: string }
  leaseId: string
}

/** 存储 API：写入 / 读取 / 租约 / 删除。文件捕获语义在 service 层，本层只管字节与清单。 */
export interface SessionChangesStore {
  readonly sessionKey: string
  readonly storeId: string
  /** 内容对象写入（内容寻址去重；超预算抛 StoreError）。 */
  putObject(bytes: Uint8Array): ContentObject
  /** 读取内容对象字节；不存在抛 StoreError。 */
  getObject(contentId: string): Uint8Array | undefined
  /** 当前清单（内存态）。 */
  readManifest(): SessionManifest
  /** 原子提交清单（先写临时文件再 rename）。失败抛 StoreError，不清空既有清单。 */
  commitManifest(mutate: (m: SessionManifest) => SessionManifest): void
  /** 打开详情读取租约（60 秒；超历史预算抛 StoreError）。 */
  openLease(revision: number, contentIds: string[]): ContentLease
  /** 读内容块（64 KiB；越界 / 跨租约 / 过期拒绝）。 */
  readChunk(lease: ContentLease, contentId: string, offset: number, maxBytes: number):
    | { contentId: string; base64: string; totalBytes: number; nextOffset: number | null }
  /** 幂等释放租约。 */
  releaseLease(leaseId: string): void
  /** 按 id 找活动租约（daemon 的 content RPC 分派用；过期租约返回 undefined）。 */
  findLease(leaseId: string): ContentLease | undefined
  /** 活动租约数（诊断）。 */
  readonly activeLeaseCount: number
  /** 释放进程写锁（服务关闭时；保留持久化数据）。 */
  releaseLock(): void
  /** 完成一次版本提交后回收无引用对象；活动租约始终保留。 */
  collectGarbage(): void
}

export class StoreError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'budget_exceeded'
      | 'object_missing'
      | 'lease_expired'
      | 'lease_unknown'
      | 'invalid_offset'
      | 'cross_lease_content'
      | 'read_only',
  ) {
    super(message)
  }
}

/** sessionKey = 规范化 cwd + 宿主 sessionId 的稳定组合（摘要做目录名）。 */
export function buildSessionKey(sessionId: string, cwd: string): string {
  return `sc:${sessionId}:${normalizeCwd(cwd)}`
}

export function sessionKeyDigest(sessionKey: string): string {
  return createHash('sha256').update(sessionKey).digest('hex').slice(0, 24)
}

function normalizeCwd(cwd: string): string {
  // 尾分隔符归一（/var/folders/x 与 /var/folders/x/ 是同一根）
  const trimmed = cwd.replace(/[\\/]+$/, '')
  return trimmed === '' ? cwd : trimmed
}

function objectsSha(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 打开（或创建）一个会话域的存储。跨进程写锁被占用时返回 store_in_use 不可用。
 */
export function openSessionChangesStore(input: {
  sessionId: string
  cwd: string
  configDir: string
}, options: { readOnly?: boolean } = {}): StoreOpenResult {
  const { sessionId, cwd, configDir } = input
  if (sessionId === '' || cwd === '') {
    return { available: false, reason: 'sessionId 与 cwd 均为必填身份', code: 'invalid_identity' }
  }
  const sessionKey = buildSessionKey(sessionId, cwd)
  const domainDir = join(configDir, 'session-changes-v1', sessionKeyDigest(sessionKey))
  const objectsDir = join(domainDir, 'objects')
  const manifestPath = join(domainDir, 'manifest.json')
  const lockPath = join(domainDir, '.lock')
  const ownerStamp = `${process.pid}\n${randomUUID()}\n`

  if (options.readOnly) {
    if (!existsSync(objectsDir) || !existsSync(manifestPath)) return { available: false, reason: '历史存储不存在', code: 'invalid_identity' }
  } else {
    try {
      mkdirSync(objectsDir, { recursive: true })
    } catch (err) {
      return { available: false, reason: `存储目录创建失败: ${errorMessage(err)}` }
    }
  }

  // 跨进程写锁：非阻塞获取；占用即不可用（聊天可继续，统计覆盖降级）
  try {
    // O_EXCL 语义：独占创建，存在即失败
    writeFileSync(lockPath, ownerStamp, { flag: 'wx' })
  } catch {
    try {
      const previous = readFileSync(lockPath, 'utf8')
      const pidText = previous.split('\n')[0] ?? ''
      const pid = Number(pidText)
      if (!/^[1-9][0-9]*$/.test(pidText) || !Number.isSafeInteger(pid) || pid > 2147483647) {
        return { available: false, reason: '存储锁拥有者无效，无法确认其已退出', code: 'store_in_use' }
      }
      let dead = false
      try { process.kill(pid, 0) } catch (error) { dead = (error as NodeJS.ErrnoException).code === 'ESRCH' }
      if (!dead) return { available: false, reason: '存储写锁被其他进程占用', code: 'store_in_use' }
      // 同一旧 owner 只允许一个恢复者认领，防迟到清理者删除后继进程的新锁。
      // 标记随会话域删除；恢复者再次崩溃时保守拒绝，不按时间抢占。
      const claimPath = join(domainDir, `.reaped-${objectsSha(Buffer.from(previous))}`)
      writeFileSync(claimPath, ownerStamp, { flag: 'wx' })
      if (readFileSync(lockPath, 'utf8') !== previous) {
        return { available: false, reason: '存储锁拥有者已变化，请重试', code: 'store_in_use' }
      }
      unlinkSync(lockPath)
      writeFileSync(lockPath, ownerStamp, { flag: 'wx' })
    } catch {
      return { available: false, reason: '存储锁恢复被其他恢复者认领或恢复失败，请检查会话存储', code: 'store_in_use' }
    }
  }

  let manifest: SessionManifest
  try {
    if (existsSync(manifestPath)) {
      const raw = JSON.parse(readFileSync(manifestPath, 'utf-8')) as SessionManifest
      if (raw.version !== 1 || typeof raw.storeId !== 'string' || !Array.isArray(raw.files)) {
        releaseLock()
        return { available: false, reason: '清单损坏或版本不识别', code: 'corrupt_manifest' }
      }
      manifest = raw
    } else {
      if (options.readOnly) {
        releaseLock()
        return { available: false, reason: '历史清单不存在', code: 'invalid_identity' }
      }
      manifest = {
        version: 1,
        sessionKey,
        storeId: `scs-${randomUUID()}`,
        revision: 0,
        files: [],
        coverageReasons: [],
        pendingWrite: false,
        updatedAt: Date.now(),
      }
    }
  } catch (err) {
    releaseLock()
    return { available: false, reason: `清单读取失败: ${errorMessage(err)}`, code: 'corrupt_manifest' }
  }
  if (options.readOnly && manifest.sessionKey !== sessionKey) {
    releaseLock()
    return { available: false, reason: '历史清单会话身份不匹配', code: 'invalid_identity' }
  }

  function releaseLock(): void {
    try {
      if (readFileSync(lockPath, 'utf8') === ownerStamp) unlinkSync(lockPath)
    } catch {
      /* 已释放 */
    }
  }

  /** 持久化内容字节数（按对象摘要去重后计费）。 */
  let contentBudgetUsed: number
  try { contentBudgetUsed = computeObjectBytes() }
  catch (error) {
    releaseLock()
    return { available: false, reason: `内容对象读取失败: ${errorMessage(error)}`, code: 'corrupt_manifest' }
  }

  function computeObjectBytes(): number {
    let total = 0
    for (const id of readdirSync(objectsDir)) total += statSync(join(objectsDir, id)).size
    return total
  }

  const leases = new Map<string, ContentLease>()
  // 对象级预算：对象去重后总量不超过每会话上限
  const store: SessionChangesStore = {
    sessionKey,
    storeId: manifest.storeId,
    putObject(bytes) {
      if (options.readOnly) throw new StoreError('只读历史存储不能写入对象', 'read_only')
      const sha = objectsSha(bytes)
      if (bytes.length > SessionChangesBudget.MAX_TEXT_BYTES * 2) {
        // 单对象超过单文本预算的两倍：内容对象仍可保存（详情需要），但计入预算
      }
      const isNew = !existsSync(join(objectsDir, sha))
      if (isNew && contentBudgetUsed + bytes.length > SessionChangesBudget.MAX_SESSION_CONTENT_BYTES) {
        throw new StoreError('会话内容预算超限', 'budget_exceeded')
      }
      if (isNew) {
        writeFileSync(join(objectsDir, sha), bytes)
        contentBudgetUsed += bytes.length
      }
      return { contentId: sha, totalBytes: bytes.length }
    },
    getObject(contentId) {
      try {
        const buf = readFileSync(join(objectsDir, contentId))
        return new Uint8Array(buf)
      } catch {
        return undefined
      }
    },
    readManifest() {
      return manifest
    },
    commitManifest(mutate) {
      if (options.readOnly) throw new StoreError('只读历史存储不能提交清单', 'read_only')
      const next = mutate(manifest)
      next.updatedAt = Date.now()
      const tmpPath = join(domainDir, `manifest.${randomUUID()}.tmp`)
      writeFileSync(tmpPath, JSON.stringify(next, null, 0))
      renameSync(tmpPath, manifestPath)
      manifest = next
      contentBudgetUsed = computeObjectBytes()
    },
    openLease(revision, contentIds) {
      // 历史版本与有效租约预算：粗粒度按对象总量约束
      let leased = 0
      const now = Date.now()
      for (const l of leases.values()) {
        if (l.expiresAt <= now) leases.delete(l.leaseId)
        else leased += l.contentIds.size * SessionChangesBudget.MAX_CONTENT_CHUNK_BYTES
      }
      if (leased + contentIds.length * SessionChangesBudget.MAX_CONTENT_CHUNK_BYTES > SessionChangesBudget.MAX_HISTORY_BYTES) {
        throw new StoreError('历史版本租约预算超限', 'budget_exceeded')
      }
      // 内容对象必须存在（清单引用对象缺失 → 恢复缺口，不允许开租约）
      for (const id of contentIds) {
        if (!existsSync(join(objectsDir, id))) {
          throw new StoreError(`内容对象缺失: ${id}`, 'object_missing')
        }
      }
      const lease: ContentLease = {
        leaseId: `sl-${randomUUID()}`,
        sessionKey,
        revision,
        contentIds: new Set(contentIds),
        expiresAt: now + SessionChangesBudget.LEASE_TIMEOUT_MS,
      }
      leases.set(lease.leaseId, lease)
      return lease
    },
    readChunk(lease, contentId, offset, maxBytes) {
      if (!leases.has(lease.leaseId)) {
        throw new StoreError('租约不存在或已释放', 'lease_unknown')
      }
      if (lease.expiresAt <= Date.now()) {
        leases.delete(lease.leaseId)
        throw new StoreError('租约已过期', 'lease_expired')
      }
      if (!lease.contentIds.has(contentId)) {
        throw new StoreError('内容标识不属于该租约', 'cross_lease_content')
      }
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > SessionChangesBudget.MAX_CONTENT_CHUNK_BYTES) {
        throw new StoreError('offset / maxBytes 非法', 'invalid_offset')
      }
      const bytes = store.getObject(contentId)
      if (bytes === undefined) {
        throw new StoreError(`内容对象缺失: ${contentId}`, 'object_missing')
      }
      if (offset > bytes.length) {
        throw new StoreError('offset 越界', 'invalid_offset')
      }
      const slice = bytes.subarray(offset, offset + maxBytes)
      const nextOffset = offset + slice.length
      return {
        contentId,
        base64: Buffer.from(slice).toString('base64'),
        totalBytes: bytes.length,
        nextOffset: nextOffset >= bytes.length ? null : nextOffset,
      }
    },
    releaseLease(leaseId) {
      leases.delete(leaseId) // 幂等：未知 id 即 no-op
    },
    findLease(leaseId) {
      const lease = leases.get(leaseId)
      if (lease === undefined) return undefined
      if (lease.expiresAt <= Date.now()) {
        leases.delete(leaseId)
        return undefined
      }
      return lease
    },
    get activeLeaseCount() {
      return leases.size
    },
    releaseLock() {
      releaseLock()
    },
    collectGarbage() {
      if (options.readOnly) throw new StoreError('只读历史存储不能回收对象', 'read_only')
      const retained = new Set<string>()
      for (const entry of manifest.files) {
        if (entry.baseline.exists) retained.add(entry.baseline.contentId)
        if (entry.current?.exists) retained.add(entry.current.contentId)
      }
      for (const lease of leases.values()) {
        if (lease.expiresAt <= Date.now()) leases.delete(lease.leaseId)
        else for (const id of lease.contentIds) retained.add(id)
      }
      for (const id of readdirSync(objectsDir)) {
        if (/^[a-f0-9]{64}$/.test(id) && !retained.has(id)) unlinkSync(join(objectsDir, id))
      }
      contentBudgetUsed = computeObjectBytes()
    },
  }

  return { available: true, store }
}

/**
 * 删除一个会话域的持久化数据（宿主已确认的历史删除）。限制在 configRoot 的
 * session-changes-v1 目录内，不接收任意路径。未知 / 已删除目录幂等成功。
 */
export function deleteSessionChangesDomain(input: {
  sessionId: string
  cwd: string
  configDir: string
}): { ok: true } | { ok: false; error: string } {
  const { sessionId, cwd, configDir } = input
  if (sessionId === '' || cwd === '') {
    return { ok: false, error: 'sessionId 与 cwd 均为必填' }
  }
  const sessionKey = buildSessionKey(sessionId, cwd)
  const digest = sessionKeyDigest(sessionKey)
  // 摘要是十六进制（[0-9a-f]{24}），天然不可能路径穿越；仍显式校验
  if (!/^[0-9a-f]{24}$/.test(digest)) {
    return { ok: false, error: '非法 sessionKey 摘要' }
  }
  const domainDir = join(configDir, 'session-changes-v1', digest)
  if (!existsSync(domainDir)) return { ok: true }
  try {
    rmSyncRecursive(domainDir)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }
}

function rmSyncRecursive(path: string): void {
  rmSync(path, { recursive: true, force: true })
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 详情读取：返回该 revision 两侧内容描述 + 租约（详情必须匹配 storeId / revision）。 */
export function readDetail(
  store: SessionChangesStore,
  fileId: string,
  revision: number,
  _currentBytes?: Uint8Array,
): ReadDetailResult | { error: string; code: 'file_unknown' | 'revision_mismatch' } {
  const manifest = store.readManifest()
  const entry = manifest.files.find(f => f.fileId === fileId)
  if (entry === undefined) {
    return { error: `未知文件: ${fileId}`, code: 'file_unknown' }
  }
  if (revision !== manifest.revision || entry.current === undefined) {
    return { error: '请求版本已过期或尚未核实，请刷新后重新打开', code: 'revision_mismatch' }
  }
  const contentIds: string[] = []
  const left: ReadDetailResult['left'] = entry.baseline.exists
    ? (() => {
        contentIds.push(entry.baseline.contentId)
        return { exists: true, contentId: entry.baseline.contentId, totalBytes: entry.baseline.totalBytes }
      })()
    : { exists: false }
  let right: ReadDetailResult['right']
  if (!entry.current.exists) {
    right = { exists: false }
  } else {
    contentIds.push(entry.current.contentId)
    right = { ...entry.current }
  }
  const lease = store.openLease(revision, contentIds)
  return {
    sessionKey: store.sessionKey,
    storeId: store.storeId,
    revision,
    fileId,
    baselineId: entry.baseline.exists ? entry.baseline.contentId : 'none',
    left,
    right,
    leaseId: lease.leaseId,
  }
}
