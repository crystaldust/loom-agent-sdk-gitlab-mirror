import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import type { ReviewCapabilities, ReviewContent } from '@loom/host-protocol'
import { SessionChangesBudget } from '../sessionChanges/budget.js'
import { diffFile } from '../sessionChanges/computeDiff.js'
import { logReviewDiagnostic } from './diagnostics.js'
import { hashBytes, TurnReviewStore } from './store.js'
import type { MutationSide, StoredSide, StoredTurn, TurnMutation, TurnReviewService } from './types.js'

const capabilities = (detail: boolean): ReviewCapabilities => ({ read: true, detail, comment: false, stage: false, unstage: false, revert: false, restore: false, publish: false })
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
function sameSide(left: StoredSide, right: StoredSide): boolean {
  if (left.content.state === 'absent') return right.content.state === 'absent'
  return left.content.state === 'available' && right.content.state === 'available' && left.content.sha256 === right.content.sha256 && left.mode === right.mode
}
function cloneSide(side: MutationSide): MutationSide { return side.exists === true ? { ...side, bytes: Buffer.from(side.bytes) } : { ...side } }
function sideIdentity(side: StoredSide): string {
  return side.content.state === 'available' ? `${side.content.sha256}:${side.mode}` : side.content.state === 'absent' ? 'absent' : `unknown:${side.content.reason}`
}

export function openTurnReview(input: { sessionId: string; cwd: string; configDir: string }):
  { available: true; service: TurnReviewService } | { available: false; reason: string } {
  let store: TurnReviewStore | undefined
  try {
    store = new TurnReviewStore(input)
    return { available: true, service: createService(store, input.cwd) }
  } catch (error) { store?.close(); return { available: false, reason: message(error) } }
}

function createService(store: TurnReviewStore, cwd: string): TurnReviewService {
  const root = realpathSync(cwd)
  const rootId = hashBytes(Buffer.from(root))
  const turns = new Map(store.readTurns().map(turn => [turn.turnId, turn]))
  // Execution classifications are process-local. Restored active turns are
  // interrupted below, so missing classifications never grant completeness.
  const executionReadOnly = new Map<string, Map<string, boolean>>()
  const turnsWithWriteRisk = new Set<string>()
  // Readers only see fully computed, committed versions, never a queued candidate.
  const published = new Map<string, StoredTurn>()
  const listeners = new Set<Parameters<TurnReviewService['subscribe']>[0]>()
  let queue = Promise.resolve()
  let queuedBytes = 0
  let closed = false
  function gap(turn: StoredTurn, reason: string) {
    if (!turn.snapshot.reasons.includes(reason)) turn.snapshot.reasons.push(reason)
    turn.snapshot.trackingCoverage = 'partial'
    delete turn.snapshot.totals
  }
  function publish(turn: StoredTurn) {
    const next = structuredClone(turn)
    const committed = new Map(published)
    committed.set(turn.turnId, next)
    store.commit([...committed.values()])
    published.set(turn.turnId, next)
    for (const listener of listeners) {
      try { listener({ ...service.readTurn(turn.turnId)!, pendingExecutions: next.executions.length, active: next.executions.length > 0 || next.outcome === undefined }) }
      catch (error) { logReviewDiagnostic(`Turn review subscriber failed: ${message(error)}`, 'warn') }
    }
  }
  function enqueue(turn: StoredTurn, action: () => void | Promise<void>) {
    queue = queue.then(async () => {
      try {
        const pending = action()
        // Sync lifecycle actions must keep freeze admission and publication in
        // one segment. Await actual async work (including Promise thenables).
        if (pending !== undefined) await pending
        updateSnapshot(turn)
        publish(turn)
      }
      catch (error) {
        gap(turn, `storage: ${message(error)}`)
        turn.snapshot.status = 'error'
        const previous = structuredClone(published.get(turn.turnId)!)
        if (turn.pool === 'history' && previous.pool === 'active') {
          // The failed publication reclaimed its copied history objects. A
          // retry must perform admission/copy again from the active snapshot.
          turn.pool = 'active'
          turn.frozen = false
          turn.mutations = structuredClone(previous.mutations)
        }
        gap(previous, `storage: ${message(error)}`)
        previous.snapshot.status = 'error'
        previous.snapshot.ref.revision = Math.max(previous.snapshot.ref.revision, turn.snapshot.ref.revision) + 1
        published.set(turn.turnId, previous)
        logReviewDiagnostic(`Turn review persistence failed: ${message(error)}`, 'error')
      }
    })
  }
  function getTurn(id: string) {
    const turn = turns.get(id)
    if (!turn) throw new Error(`unknown turn ${id}`)
    return turn
  }
  function releaseExecutionTracking(turn: StoredTurn) {
    if (!turn.frozen || turn.executions.length > 0) return
    executionReadOnly.delete(turn.turnId)
    turnsWithWriteRisk.delete(turn.turnId)
  }
  function updateSnapshot(turn: StoredTurn) {
    const files = turn.mutations.filter(m => m.changed).map(m => m.file)
    const confirmed = files.filter(file => file.verification === 'confirmed')
    turn.snapshot.confirmedFileCount = confirmed.length
    turn.snapshot.pendingFileCount = files.length - confirmed.length
    if (turn.snapshot.pendingFileCount) gap(turn, 'unconfirmed_mutation')
    const withStats = confirmed.filter(file => file.textStats !== undefined)
    turn.snapshot.statsCoverage = withStats.length === files.length ? 'complete' : withStats.length > 0 ? 'partial' : 'none'
    if (turn.snapshot.statsCoverage === 'complete' && turn.snapshot.trackingCoverage === 'complete') {
      turn.snapshot.totals = withStats.reduce((sum, file) => ({ additions: sum.additions + file.textStats!.additions, deletions: sum.deletions + file.textStats!.deletions }), { additions: 0, deletions: 0 })
    } else delete turn.snapshot.totals
    turn.snapshot.ref.revision = Math.max(turn.snapshot.ref.revision, published.get(turn.turnId)?.snapshot.ref.revision ?? 0) + 1
  }
  function freeze(turn: StoredTurn) {
    if (turn.frozen) return
    try { store.freeze(turn) }
    catch (error) {
      const reason = message(error) === 'history_budget' ? 'history_budget' : `history_storage: ${message(error)}`
      turn.snapshot.reasons.push(reason)
      logReviewDiagnostic(`Turn review detail retention unavailable: ${reason}`, 'warn')
      for (const mutation of turn.mutations) {
        for (const side of [mutation.before, mutation.after]) if (side.content.state === 'available') side.content = { state: 'unavailable', reason }
        mutation.file.capabilities = capabilities(false)
      }
      turn.pool = 'history'
    }
    turn.frozen = true
    turn.snapshot.status = 'ready'
  }
  for (const turn of turns.values()) if (!turn.frozen) {
    gap(turn, 'interrupted')
    turn.outcome = 'interrupted'
    turn.executions = []
    freeze(turn)
    updateSnapshot(turn)
  }
  store.commit([...turns.values()])
  for (const [id, turn] of turns) published.set(id, structuredClone(turn))
  const service: TurnReviewService = {
    get producer() { return { ...store.producer } },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    findTurn(ref) {
      const turn = [...published.values()].find(turn => turn.snapshot.ref.scopeKey === ref.scopeKey && turn.snapshot.ref.snapshotId === ref.snapshotId && turn.snapshot.ref.revision === ref.revision)
      return turn ? service.readTurn(turn.turnId) : undefined
    },
    beginTurn(turnId) {
      if (closed || !turnId) throw new Error('turn review requires an open service and nonempty turnId')
      if (turns.has(turnId)) throw new Error('turnId already exists')
      const turn: StoredTurn = {
        turnId, mutations: [], executions: [], frozen: false, pool: 'active',
        snapshot: { ref: { scopeKey: `${store.sessionKey}:turn:${turnId}`, snapshotId: randomUUID(), revision: 0 }, resolvedBase: `turn:${turnId}:before`, resolvedHead: `turn:${turnId}:after`, status: 'updating', trackingCoverage: 'complete', statsCoverage: 'complete', confirmedFileCount: 0, pendingFileCount: 0, omittedFileCount: 0, totals: { additions: 0, deletions: 0 }, reasons: [] },
      }
      turns.set(turnId, turn)
      executionReadOnly.set(turnId, new Map())
      published.set(turnId, structuredClone(turn))
      enqueue(turn, () => {})
    },
    identifyPath(filePath) {
      const absolute = resolve(filePath)
      let canonical: string
      try { canonical = realpathSync(absolute) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        canonical = resolve(realpathSync(dirname(absolute)), absolute.slice(dirname(absolute).length + 1))
      }
      const path = relative(root, canonical)
      if (!path) throw new Error('review path is a directory')
      if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
        let fileType: 'regular' | 'symlink' | 'unknown' = 'regular'
        try { const stat = lstatSync(absolute); fileType = stat.isSymbolicLink() ? 'symlink' : stat.isFile() ? 'regular' : 'unknown' }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        if (fileType !== 'regular') throw new Error('external review requires a regular file')
        const parent = statSync(dirname(canonical))
        const externalRoot = hashBytes(Buffer.from(`${store.producer.environmentId}:${store.producer.storeId}:file:${canonical}`))
        return { rootId: externalRoot, fileId: hashBytes(Buffer.from(`${externalRoot}:${basename(canonical)}`)), path: basename(canonical), capturedIdentity: { producer: service.producer, kind: 'file', canonicalPath: canonical, parentIdentity: `${parent.dev}:${parent.ino}:${parent.birthtimeMs}`, fileType } }
      }
      return { rootId, fileId: hashBytes(Buffer.from(`${rootId}:${path}`)), path }
    },
    recordMutation(input) {
      const turn = getTurn(input.turnId)
      if (closed || turn.frozen) { service.markGap(input.turnId, 'late_mutation_after_freeze'); return }
      if (!input.toolUseId || !input.fileId || !input.path || isAbsolute(input.path) || input.path.split(/[\\/]/).includes('..')) throw new Error('invalid mutation identity')
      if (input.rootId !== rootId) {
        if (!input.capturedIdentity) throw new Error('external mutation requires captured identity')
        const actual = service.identifyPath(input.capturedIdentity.canonicalPath)
        if (actual.rootId !== input.rootId || actual.fileId !== input.fileId || actual.path !== input.path || JSON.stringify(actual.capturedIdentity) !== JSON.stringify(input.capturedIdentity) || input.oldPath !== undefined) throw new Error('external mutation identity changed')
      } else if (input.capturedIdentity) throw new Error('workspace mutation cannot claim external identity')
      const bytes = [input.before, input.after].reduce((sum, side) => sum + (side.exists === true ? side.bytes.length : 0), 0)
      if (queuedBytes + bytes > SessionChangesBudget.MAX_SESSION_CONTENT_BYTES) { service.markGap(input.turnId, 'capture_queue_budget'); turn.snapshot.omittedFileCount++; return }
      const mutation: TurnMutation = { ...input, ...(input.capturedIdentity ? { capturedIdentity: structuredClone(input.capturedIdentity) } : {}), before: cloneSide(input.before), after: cloneSide(input.after) }
      queuedBytes += bytes
      enqueue(turn, async () => {
        try {
          // A timeout may have been queued before this writer registered its completion.
          if (turn.frozen) { gap(turn, 'late_mutation_after_freeze'); return }
          let existing = turn.mutations.find(item => item.file.fileId === mutation.fileId)
          const baselinePath = existing?.file.oldPath ?? existing?.file.path ?? mutation.oldPath ?? mutation.path
          if (!existing && turn.mutations.length >= SessionChangesBudget.MAX_TRACKED_FILES) { gap(turn, 'tracked_file_budget'); turn.snapshot.omittedFileCount++; return }
          const convert = (side: MutationSide): StoredSide => {
            if (side.exists === false) return { content: { state: 'absent' } }
            if (side.exists === 'unknown') return { content: { state: 'unavailable', reason: side.reason } }
            try {
              const object = store.put(side.bytes)
              return { content: { state: 'available', contentId: object.contentId, sha256: object.contentId, bytes: object.totalBytes }, mode: side.mode }
            } catch (error) { gap(turn, `capture_storage: ${message(error)}`); return { content: { state: 'unavailable', reason: message(error) }, mode: side.mode } }
          }
          const before = convert(mutation.before)
          const after = convert(mutation.after)
          const edge = { toolUseId: mutation.toolUseId, path: mutation.path, before: sideIdentity(before), after: sideIdentity(after) }
          let confirmed = before.content.state !== 'unavailable' && after.content.state !== 'unavailable'
          if (existing) {
            if (!sameSide(existing.after, before) || existing.file.verification !== 'confirmed' || JSON.stringify(existing.file.capturedIdentity) !== JSON.stringify(mutation.capturedIdentity) || (existing.file.path !== mutation.path && mutation.oldPath !== existing.file.path)) { confirmed = false; gap(turn, 'mutation_chain_broken') }
            existing.after = after
            existing.chain.push(edge)
          } else {
            existing = { before, after, chain: [edge], changed: true, file: { rootId: mutation.rootId, fileId: mutation.fileId, path: mutation.path, ...(mutation.capturedIdentity ? { capturedIdentity: mutation.capturedIdentity } : {}), changeKind: 'modified', verification: 'unknown', capabilities: capabilities(false) } }
            turn.mutations.push(existing)
          }
          existing.file.path = mutation.path
          existing.file.verification = confirmed ? 'confirmed' : 'unknown'
          if (existing.before.content.state !== 'absent' && after.content.state !== 'absent' && baselinePath !== mutation.path) existing.file.oldPath = baselinePath
          else delete existing.file.oldPath
          existing.file.changeKind = existing.file.oldPath ? 'renamed' : existing.before.content.state === 'absent' ? 'added' : after.content.state === 'absent' ? 'deleted' : 'modified'
          existing.changed = !confirmed || !sameSide(existing.before, after) || existing.file.oldPath !== undefined
          existing.file.capabilities = capabilities(confirmed)
          delete existing.file.textStats
          if (confirmed && existing.changed) {
            const asBytes = (side: StoredSide) => side.content.state === 'absent' ? { exists: false as const } : { exists: true as const, bytes: store.get('active', (side.content as Extract<ReviewContent, { state: 'available' }>).contentId)! }
            const left = asBytes(existing.before), right = asBytes(after)
            const canDiff = [left, right].every(side => !side.exists || side.bytes.length <= SessionChangesBudget.MAX_TEXT_BYTES && !side.bytes.includes(0))
            if (canDiff) {
              const diff = await diffFile(left, right)
              existing.file.textStats = diff.kind === 'identical' ? { additions: 0, deletions: 0 } : diff.textStats
            }
          }
        } finally { queuedBytes -= bytes }
      })
    },
    markGap(turnId, reason) { const turn = getTurn(turnId); gap(turn, reason || 'unknown_gap'); enqueue(turn, () => {}) },
    async prepareExecution(turnId, toolUseId, tracking) {
      const turn = getTurn(turnId)
      if (turn.frozen) { service.markGap(turnId, 'execution_after_freeze'); return }
      if (!turn.executions.includes(toolUseId)) turn.executions.push(toolUseId)
      const classifications = executionReadOnly.get(turnId) ?? new Map<string, boolean>()
      classifications.set(toolUseId, (classifications.get(toolUseId) ?? true) && tracking === 'readOnly')
      executionReadOnly.set(turnId, classifications)
      if (tracking !== 'readOnly') turnsWithWriteRisk.add(turnId)
      if (tracking === 'untracked') gap(turn, 'untracked_tool')
      enqueue(turn, () => {})
      await queue
    },
    async finishExecution(turnId, toolUseId, outcome) {
      const turn = getTurn(turnId)
      enqueue(turn, () => {
        const provenReadOnly = executionReadOnly.get(turnId)?.get(toolUseId) === true
        turn.executions = turn.executions.filter(id => id !== toolUseId)
        executionReadOnly.get(turnId)?.delete(toolUseId)
        if (outcome !== 'completed' && !provenReadOnly) gap(turn, `tool_${outcome}`)
        if (turn.outcome && turn.executions.length === 0) freeze(turn)
        releaseExecutionTracking(turn)
      })
      await queue
    },
    async finishTurn(turnId, outcome) {
      const turn = getTurn(turnId)
      enqueue(turn, () => {
        if (turn.frozen) return
        turn.outcome = outcome
        if (outcome !== 'completed' && (turnsWithWriteRisk.has(turnId) || turn.mutations.length > 0 || turn.snapshot.reasons.length > 0)) gap(turn, outcome)
        if (turn.executions.length === 0 || outcome === 'timeout' || outcome === 'interrupted') freeze(turn)
        releaseExecutionTracking(turn)
      })
      await queue
    },
    readTurn(turnId) {
      const turn = published.get(turnId)
      return turn ? structuredClone({ turnId, snapshot: turn.snapshot, files: turn.mutations.filter(m => m.changed).map(m => m.file), ...(turn.outcome ? { outcome: turn.outcome } : {}) }) : undefined
    },
    readDetail(turnId, fileId) {
      const turn = published.get(turnId)
      if (!turn) throw new Error(`unknown turn ${turnId}`)
      const mutation = turn.mutations.find(item => item.file.fileId === fileId && item.changed)
      if (!mutation) throw new Error('unknown review file')
      const ids = [mutation.before, mutation.after].flatMap(side => side.content.state === 'available' ? [side.content.contentId] : [])
      const lease = store.openLease(turn.pool, turn.snapshot.ref.revision, ids)
      return structuredClone({ ref: turn.snapshot.ref, fileId, rootId: mutation.file.rootId, path: mutation.file.path, ...(mutation.file.capturedIdentity ? { capturedIdentity: mutation.file.capturedIdentity } : {}), ...(mutation.file.oldPath ? { oldPath: mutation.file.oldPath } : {}), before: mutation.before.content, after: mutation.after.content, ...(mutation.before.mode !== undefined ? { beforeMode: mutation.before.mode } : {}), ...(mutation.after.mode !== undefined ? { afterMode: mutation.after.mode } : {}), leaseId: lease.leaseId })
    },
    readChunk(leaseId, contentId, offset, maxBytes = SessionChangesBudget.MAX_CONTENT_CHUNK_BYTES) { return store.readChunk(leaseId, contentId, offset, maxBytes) },
    releaseLease(leaseId) { store.releaseLease(leaseId) },
    async flush() { await queue },
    async dispose() { if (closed) return; await queue; closed = true; listeners.clear(); store.close() },
  }
  return service
}
