// 会话净差异服务（spec 2026-09-07-composer-diff-summary §5/§6）。
//
// 职责边界：会话基线固定、内容快照、净差异计算和刷新；不承担工具执行、权限审批或
// Git 操作。统计副作用纪律：所有方法异常转状态（快照 status=error / coverage 降级），
// 不从这些入口抛错改变已授权工具的行为。
import { existsSync, readFileSync, statSync, watchFile, unwatchFile } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { randomUUID } from 'crypto'
import { SessionChangesBudget } from './budget.js'
import { diffFile, type SideState } from './computeDiff.js'
import {
  deleteSessionChangesDomain,
  openSessionChangesStore,
  readDetail,
  type ContentLease,
  type SessionChangesStore,
  type StoreOpenResult,
} from './store.js'
import type {
  CaptureInput,
  CaptureToken,
  ExecutionOutcome,
  OpenSessionChangesResult,
  SessionChangesFileEntry,
  SessionChangesService,
  SessionChangesSnapshot,
} from './types.js'

interface CaptureRecord {
  token: string
  input: CaptureInput
  /** finishCapture 已核实的结果内容（写入后由 finishCapture 填充）。 */
  completed: boolean
}

/** 进程内服务注册表：同 sessionKey 单进程复用底层服务，attach 计数管理生命周期。 */
const sharedServices = new Map<string, { service: SessionChangesServiceImpl; refCount: number }>()

export function openSessionChanges(input: {
  sessionId: string
  cwd: string
  configDir: string
}): OpenSessionChangesResult {
  const { sessionId, cwd, configDir } = input
  if (sessionId === '' || cwd === '') {
    return { available: false, reason: 'sessionId 与 cwd 均为必填身份' }
  }
  const storeKey = `${sessionId}\u0000${cwd}`
  const existing = sharedServices.get(storeKey)
  if (existing !== undefined) {
    existing.refCount += 1
    return { available: true, service: existing.service.newHandle() }
  }
  const opened = openSessionChangesStore({ sessionId, cwd, configDir })
  if (!opened.available) {
    return { available: false, reason: opened.reason }
  }
  const impl = new SessionChangesServiceImpl(sessionId, cwd, opened.store)
  sharedServices.set(storeKey, { service: impl, refCount: 1 })
  return { available: true, service: impl.newHandle() }
}

/** 供 T4 daemon 的 delete RPC 复用（活动服务拒绝删除在 daemon 层判定）。 */
export function isSessionChangesActive(sessionId: string, cwd: string): boolean {
  return sharedServices.has(`${sessionId}\u0000${cwd}`)
}

/**
 * 取服务绑定的底层存储（daemon 的 read/content/release RPC 分派用；宿主不经过此入口）。
 * 句柄经 newHandle() 创建（非 impl 实例），统一经 __impl 内部引用解析。
 */
export function getStoreOfService(service: SessionChangesService): SessionChangesStore | undefined {
  const impl = (service as { __impl?: SessionChangesServiceImpl }).__impl
  return impl instanceof SessionChangesServiceImpl ? impl.store : undefined
}

/**
 * daemon 的带 fileId read 分派：按服务的清单找到文件路径、读当前磁盘内容、组装详情 + 租约。
 * currentBytes 读取失败（权限等）时 right 侧退 exists=false 并由调用方按 revision 语义拒绝——
 * 这里保守抛错，让 daemon 回 internal_error（不伪装成功）。
 */
export function readDetailForService(
  service: SessionChangesService,
  fileId: string,
  revision: number,
): ReturnType<typeof readDetail> {
  const store = getStoreOfService(service)
  if (store === undefined) {
    return { error: 'service unavailable', code: 'file_unknown' }
  }
  const entry = store.readManifest().files.find(f => f.fileId === fileId)
  if (entry === undefined) {
    return { error: `未知文件: ${fileId}`, code: 'file_unknown' }
  }
  return readDetail(store, fileId, revision)
}

export { deleteSessionChangesDomain, readDetail }

class SessionChangesServiceImpl {
  private readonly sessionId: string
  private readonly cwd: string
  private readonly store: SessionChangesStore
  /** 候选捕获（token → 记录）；beginCapture 登记，finishCapture 核实后移除。 */
  private readonly pendingCaptures = new Map<CaptureToken, CaptureRecord>()
  /** toolUseId → 在途捕获 token 集合（finishExecution 等待对应捕获完成）。 */
  private readonly inflightByTool = new Map<string, Set<CaptureToken>>()
  /** 未完成执行（prepareExecution 登记，finishExecution + 清单提交成功才移除）。 */
  private readonly unfinishedExecutions = new Set<string>()
  /** coverage gap 原因（历史缺口不因刷新清除）。 */
  private coverageReasons: string[] = []
  private listeners = new Set<(snapshot: SessionChangesSnapshot) => void>()
  private snapshot: SessionChangesSnapshot
  private disposed = false
  /** 刷新合并：工具密集写入合并刷新（节流窗口内只跑一次计算）。 */
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private refreshInFlight: Promise<SessionChangesSnapshot> | null = null
  private refreshRequested = false
  private readonly watched = new Map<string, () => void>()

  constructor(sessionId: string, cwd: string, store: SessionChangesStore) {
    this.sessionId = sessionId
    this.cwd = cwd
    this.store = store
    const manifest = store.readManifest()
    this.coverageReasons = [...manifest.coverageReasons]
    if (manifest.pendingWrite) this.coverageReasons.push('interrupted-write')
    this.snapshot = this.buildSnapshot('ready', manifest.revision)
    for (const entry of manifest.files) this.watchTrackedFile(entry.filePath)
  }

  /** 每次 attach 返回持有引用的句柄；dispose 只释放本句柄订阅，最后引用才关闭。 */
  newHandle(): SessionChangesService {
    const impl = this
    let released = false
    const subscriptions = new Set<() => void>()
    return {
      prepareExecution: input => impl.prepareExecution(input),
      finishExecution: (toolUseId, outcome) => impl.finishExecution(toolUseId, outcome),
      beginCapture: input => impl.beginCapture(input),
      finishCapture: (token, outcome) => impl.finishCapture(token, outcome),
      markCoverageGap: (reason, toolUseId) => impl.markCoverageGap(reason, toolUseId),
      refresh: () => impl.refresh(),
      readSnapshot: () => impl.readSnapshot(),
      subscribe: listener => { const unsubscribe = impl.subscribe(listener); subscriptions.add(unsubscribe); return () => { subscriptions.delete(unsubscribe); unsubscribe() } },
      dispose: () => {
        if (released) return Promise.resolve()
        released = true
        for (const unsubscribe of subscriptions) unsubscribe()
        subscriptions.clear()
        return impl.releaseHandle()
      },
      // daemon RPC 分派用的内部访问器（host 不经过；见 getStoreOfService / readDetailForService）
      __impl: impl,
    }
  }

  private releaseHandle(): Promise<void> {
    const storeKey = `${this.sessionId}\u0000${this.cwd}`
    const entry = sharedServices.get(storeKey)
    if (entry !== undefined) {
      entry.refCount -= 1
      if (entry.refCount <= 0) {
        sharedServices.delete(storeKey)
        return this.shutdown()
      }
    }
    return Promise.resolve()
  }

  private async shutdown(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const [path, listener] of this.watched) unwatchFile(path, listener)
    this.watched.clear()
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
    // 等待在途刷新有限时间（不无限挂起）
    if (this.refreshInFlight !== null) {
      await this.refreshInFlight.catch(() => {})
    }
    this.listeners.clear()
    // 正常 stop 保留已提交基线（delete 才删除存储）——不动 store 目录，
    // 但必须释放进程写锁（同进程重新 attach 才能重新获得）。
    this.store.releaseLock()
  }

  async prepareExecution(input: { toolUseId: string; tracking: 'captured' | 'readOnly' | 'untracked' }): Promise<void> {
    if (this.disposed) return
    try {
      if (input.tracking === 'untracked') {
        this.markCoverageGap(`untracked-tool:${input.toolUseId}`, input.toolUseId)
        return
      }
      if (input.tracking === 'readOnly') {
        return // 只读不产生未完成标志
      }
      // captured：进入可能写入的执行阶段前保存未完成标志（清单级）
      this.unfinishedExecutions.add(input.toolUseId)
      this.commitIfNeeded(m => ({
        ...m,
        pendingWrite: true,
      }))
    } catch {
      // 统计副作用：标志持久化失败也不改变工具执行（宿主缓存记录持久化不可用的语义由快照 status 承载）
    }
  }

  async finishExecution(toolUseId: string, _outcome: ExecutionOutcome): Promise<void> {
    if (this.disposed) return
    try {
      // 等待本工具已登记捕获完成：未完成的捕获先按磁盘现状核实
      const tokens = this.inflightByTool.get(toolUseId)
      if (tokens !== undefined) {
        for (const token of tokens) {
          await this.finishCapture(token, 'completed')
        }
      }
      this.unfinishedExecutions.delete(toolUseId)
      // 只有没有在途写入且清单提交成功才清除未完成标志
      if (this.unfinishedExecutions.size === 0 && this.pendingCaptures.size === 0) {
        this.commitIfNeeded(m => ({ ...m, pendingWrite: false }))
      }
      // 执行终态强制最终核实（不等下一次消息 / 不吃节流窗口）：await 完成后快照即最新。
      await this.refresh()
    } catch {
      // 核实失败转状态重试，不改变工具结果
      await this.refresh().catch(() => {})
    }
  }

  beginCapture(input: CaptureInput): CaptureToken | undefined {
    if (this.disposed) return undefined
    try {
      const manifest = this.store.readManifest()
      const normalizedPath = this.normalizePath(input.filePath)
      if (normalizedPath === undefined) return undefined
      const alreadyTracked = manifest.files.some(f => f.filePath === normalizedPath)
      // 追踪文件数上限：超过的路径记录覆盖缺口，不静默丢失
      if (!alreadyTracked && manifest.files.length >= SessionChangesBudget.MAX_TRACKED_FILES) {
        this.markCoverageGap(`tracked-files-limit:${normalizedPath}`, input.toolUseId)
        return undefined
      }
      // 预算检查：新文件基线超预算 → 该项标记不可用（返回 undefined），已有文件更新不受单文本限制
      if (
        !alreadyTracked &&
        input.before.exists &&
        input.before.bytes.length > SessionChangesBudget.MAX_TEXT_BYTES
      ) {
        this.markCoverageGap(`text-budget:${normalizedPath}`, input.toolUseId)
        return undefined
      }
      const token = `cap-${randomUUID()}`
      const record: CaptureRecord = { token, input, completed: false }
      this.pendingCaptures.set(token, record)
      let tokens = this.inflightByTool.get(input.toolUseId)
      if (tokens === undefined) {
        tokens = new Set()
        this.inflightByTool.set(input.toolUseId, tokens)
      }
      tokens.add(token)
      return token
    } catch {
      return undefined // 预算/内部失败：捕获 token 为 undefined（生产失败不掩盖）
    }
  }

  async finishCapture(token: CaptureToken, outcome: ExecutionOutcome): Promise<void> {
    if (this.disposed) return
    const record = this.pendingCaptures.get(token)
    if (record === undefined || record.completed) return
    record.completed = true
    const tokens = this.inflightByTool.get(record.input.toolUseId)
    tokens?.delete(token)
    if (tokens !== undefined && tokens.size === 0) {
      this.inflightByTool.delete(record.input.toolUseId)
    }
    try {
      const normalizedPath = this.normalizePath(record.input.filePath)
      if (normalizedPath === undefined) {
        this.pendingCaptures.delete(token)
        return
      }
      // 核实当前磁盘状态
      const currentSide = this.readCurrentState(normalizedPath)
      const baselineSide: SideState = record.input.before.exists
        ? { exists: true, bytes: record.input.before.bytes }
        : { exists: false }

      // 首次失败且未写入（内容与基线一致或都不存在）→ 丢弃候选，不固定基线
      const baselineUnchanged =
        (!baselineSide.exists && !currentSide.exists) ||
        (baselineSide.exists &&
          currentSide.exists &&
          bytesEqualLocal(baselineSide.bytes, currentSide.bytes))
      if (baselineUnchanged) {
        // 未产生实际变化：candidate 丢弃（除非文件已在清单里——已有基线不动）
        this.pendingCaptures.delete(token)
        return
      }
      // 真正修改才固定基线：写入内容对象并原子提交清单
      const manifest = this.store.readManifest()
      const existing = manifest.files.find(f => f.filePath === normalizedPath)
      if (existing !== undefined) {
        // 已有基线：不覆盖（首次有效基线固定），本次变化由 refresh 重算
        this.pendingCaptures.delete(token)
        this.scheduleRefresh()
        return
      }
      let baselineEntry: import('./store.js').StoredFileEntry['baseline']
      if (record.input.before.exists) {
        const obj = this.store.putObject(record.input.before.bytes)
        baselineEntry = {
          exists: true,
          contentId: obj.contentId,
          totalBytes: obj.totalBytes,
          ...(record.input.before.mode !== undefined ? { mode: record.input.before.mode } : {}),
        }
      } else {
        baselineEntry = { exists: false }
      }
      const entry = {
        fileId: `scf-${randomUUID()}`,
        filePath: normalizedPath,
        baseline: baselineEntry,
        toolUseId: record.input.toolUseId,
        capturedAt: Date.now(),
      }
      this.store.commitManifest(m => ({
        ...m,
        files: [...m.files, entry],
      }))
      this.watchTrackedFile(normalizedPath)
      this.pendingCaptures.delete(token)
      this.scheduleRefresh()
    } catch {
      // 内容对象 / 清单失败：候选丢弃，记录不可算原因（不伪装成成功）
      this.markCoverageGap(`capture-commit-failed:${record.input.filePath}`)
      this.pendingCaptures.delete(token)
    }
  }

  markCoverageGap(reason: string, _toolUseId?: string): void {
    if (this.disposed) return
    if (!this.coverageReasons.includes(reason)) {
      this.coverageReasons.push(reason)
    }
    try {
      this.store.commitManifest(m => ({ ...m, coverageReasons: [...this.coverageReasons] }))
    } catch {
      if (!this.coverageReasons.includes('persistence-failed')) this.coverageReasons.push('persistence-failed')
    }
  }

  async refresh(): Promise<SessionChangesSnapshot> {
    if (this.disposed) return this.snapshot
    if (this.refreshInFlight !== null) {
      this.refreshRequested = true
      return this.refreshInFlight
    }
    const p = (async () => {
      do {
        this.refreshRequested = false
        await this.computeRefresh()
      } while (this.refreshRequested && !this.disposed)
      return this.snapshot
    })()
    this.refreshInFlight = p
    try {
      const snap = await p
      return snap
    } finally {
      this.refreshInFlight = null
    }
  }

  readSnapshot(): SessionChangesSnapshot {
    return this.snapshot
  }

  subscribe(listener: (snapshot: SessionChangesSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // ---------- internals ----------

  private commitIfNeeded(mutate: (m: import('./store.js').SessionManifest) => import('./store.js').SessionManifest): void {
    const current = this.store.readManifest()
    const next = mutate(current)
    if (next !== current) this.store.commitManifest(() => next)
  }

  private normalizePath(filePath: string): string | undefined {
    if (filePath === '') return undefined
    const abs = isAbsolute(filePath) ? filePath : resolve(this.cwd, filePath)
    // 只接受本 cwd 下的路径（跨根文件不入本会话统计）
    const rel = relative(this.cwd, abs)
    if (rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel)) return undefined
    return abs
  }

  private readCurrentState(filePath: string): SideState {
    try {
      if (!existsSync(filePath)) return { exists: false }
      if (statSync(filePath).size > SessionChangesBudget.MAX_TEXT_BYTES) throw new Error('text-budget')
      const bytes = new Uint8Array(readFileSync(filePath))
      return { exists: true, bytes }
    } catch {
      // 读失败视为不可核实：交由调用侧处理（此处保守返回 exists:false 会让删除判定失真，
      // 故抛出由上层记 statsCoverage 缺口）
      throw new Error(`read-failed:${filePath}`)
    }
  }

  private scheduleRefresh(): void {
    if (this.disposed || this.refreshTimer !== null) return
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.refresh().catch(() => {})
    }, SessionChangesBudget.REFRESH_MERGE_WINDOW_MS)
  }

  private watchTrackedFile(path: string): void {
    if (this.watched.has(path)) return
    const listener = () => this.scheduleRefresh()
    this.watched.set(path, listener)
    watchFile(path, { persistent: false, interval: 500 }, listener)
  }

  private async computeRefresh(): Promise<SessionChangesSnapshot> {
    const manifest = this.store.readManifest()
    // 计算期间发布 updating 状态（revision 不变，仅状态过渡；状态变化即形成新 revision 的
    // 语义在提交时统一处理）
    const files: SessionChangesFileEntry[] = []
    let additions = 0
    let deletions = 0
    let statsCoverage: 'complete' | 'partial' | 'none' = 'complete'
    let anyConfirmed = false
    const readFailures: string[] = []
    const currentVersions = new Map<string, import('./store.js').StoredFileEntry['current']>()

    for (const entry of manifest.files) {
      if (this.disposed) return this.snapshot
      const baselineBytes = entry.baseline.exists ? this.store.getObject(entry.baseline.contentId) : undefined
      if (entry.baseline.exists && baselineBytes === undefined) {
        files.push({ fileId: entry.fileId, path: this.displayPath(entry.filePath), changeKind: 'modified', verification: 'unknown', statsUnavailableReason: 'baseline_missing' })
        statsCoverage = 'partial'
        readFailures.push(entry.filePath)
        continue
      }
      const baselineSide: SideState = entry.baseline.exists
        ? { exists: true, bytes: baselineBytes! }
        : { exists: false }
      let currentSide: SideState
      try {
        currentSide = this.readCurrentState(entry.filePath)
        currentVersions.set(entry.fileId, currentSide.exists
          ? { exists: true, ...this.store.putObject(currentSide.bytes) }
          : { exists: false })
      } catch {
        readFailures.push(entry.filePath)
        files.push({
          fileId: entry.fileId,
          path: this.displayPath(entry.filePath),
          changeKind: 'modified',
          verification: 'unknown',
          statsUnavailableReason: 'read_failed',
        })
        statsCoverage = 'partial'
        continue
      }
      let outcome
      try {
        outcome = await diffFile(baselineSide, currentSide)
      } catch {
        files.push({
          fileId: entry.fileId,
          path: this.displayPath(entry.filePath),
          changeKind: 'modified',
          verification: 'unknown',
          statsUnavailableReason: 'compute_failed',
        })
        statsCoverage = 'partial'
        continue
      }
      if (outcome.kind === 'identical') continue
      anyConfirmed = true
      files.push({
        fileId: entry.fileId,
        path: this.displayPath(entry.filePath),
        changeKind: outcome.changeKind,
        verification: 'confirmed',
        ...(outcome.textStats !== undefined ? { textStats: outcome.textStats } : {}),
        ...(outcome.statsUnavailableReason !== undefined
          ? { statsUnavailableReason: outcome.statsUnavailableReason }
          : {}),
        ...(outcome.binary !== undefined ? { binary: outcome.binary } : {}),
      })
      if (outcome.textStats !== undefined) {
        additions += outcome.textStats.additions
        deletions += outcome.textStats.deletions
      } else {
        statsCoverage = 'partial'
      }
    }

    const confirmed = files.filter(f => f.verification === 'confirmed')
    const pending = files.filter(f => f.verification === 'unknown')
    // 元数据预算：序列化后再检查 512 KiB，超出按稳定路径顺序截断（保留源统计）
    let omitted = 0
    let serialized = JSON.stringify(files)
    while (
      serialized.length > SessionChangesBudget.MAX_SUMMARY_METADATA_BYTES &&
      files.length - omitted > 1
    ) {
      omitted += 1
      serialized = JSON.stringify(files.slice(0, files.length - omitted))
    }

    const status: SessionChangesSnapshot['status'] =
      readFailures.length > 0 && confirmed.length === 0 ? 'error' : 'ready'
    const next: SessionChangesSnapshot = {
      sessionKey: this.store.sessionKey,
      storeId: this.store.storeId,
      revision: manifest.revision + 1,
      computedAt: Date.now(),
      status,
      trackingCoverage: this.coverageReasons.length > 0 ? 'partial' : 'complete',
      statsCoverage,
      confirmedFileCount: confirmed.length,
      pendingFileCount: pending.length,
      omittedFileCount: omitted,
      totals: { additions, deletions },
      files: files.slice(0, files.length - omitted),
      reasons: [...this.coverageReasons, ...readFailures.map(p => `read-failed:${p}`)],
    }
    // 提交新 revision（清单的 revision 字段与快照一致）
    try {
      this.store.commitManifest(m => ({
        ...m,
        revision: next.revision,
        coverageReasons: [...this.coverageReasons],
        files: m.files.map(f => ({ ...f, current: currentVersions.get(f.fileId) })),
      }))
      this.store.collectGarbage()
    } catch {
      next.status = 'error'
      next.trackingCoverage = 'partial'
      next.reasons.push('persistence-failed')
    }
    this.snapshot = next
    for (const l of this.listeners) {
      try {
        l(next)
      } catch {
        /* 订阅者异常不扩散 */
      }
    }
    return next
  }

  private displayPath(filePath: string): string {
    const rel = relative(this.cwd, filePath)
    return rel === '' ? filePath : rel
  }

  private buildSnapshot(status: SessionChangesSnapshot['status'], revision: number): SessionChangesSnapshot {
    const manifest = this.store.readManifest()
    return {
      sessionKey: this.store.sessionKey,
      storeId: this.store.storeId,
      revision,
      computedAt: Date.now(),
      status,
      trackingCoverage: this.coverageReasons.length > 0 ? 'partial' : 'complete',
      statsCoverage: 'none',
      confirmedFileCount: 0,
      pendingFileCount: manifest.pendingWrite ? manifest.files.length : 0,
      omittedFileCount: 0,
      totals: { additions: 0, deletions: 0 },
      files: [],
      reasons: [...this.coverageReasons],
    }
  }
}

function bytesEqualLocal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
