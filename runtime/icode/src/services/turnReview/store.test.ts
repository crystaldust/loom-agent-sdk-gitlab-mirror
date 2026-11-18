import { afterEach, expect, test, spyOn } from 'bun:test'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSessionKey, sessionKeyDigest } from '../sessionChanges/store.js'
import { openTurnReview } from './service.js'
import { hashBytes, TurnReviewStore } from './store.js'
import * as debug from '../../utils/debug.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'review-store-')); roots.push(root)
  const input = { sessionId: 's', cwd: root, configDir: root }
  const opened = openTurnReview(input)
  if (opened.available === false) throw new Error(opened.reason)
  return { root, input, service: opened.service, manifest: join(root, 'turn-review-v1', sessionKeyDigest(buildSessionKey('s', root)), 'manifest.json') }
}
test('persists full mutation hash chain, raw mode metadata and frozen terminal state', async () => {
  const { input, root, service } = fixture()
  service.beginTurn('t')
  const identity = service.identifyPath(join(root, 'a'))
  const mode = 0o100644
  service.recordMutation({ turnId: 't', toolUseId: 'one', ...identity, before: { exists: false }, after: { exists: true, bytes: Buffer.from('one'), mode } })
  service.recordMutation({ turnId: 't', toolUseId: 'two', ...identity, before: { exists: true, bytes: Buffer.from('one'), mode }, after: { exists: true, bytes: Buffer.from('two'), mode } })
  await service.finishTurn('t', 'completed')
  await service.dispose()
  const store = new TurnReviewStore(input)
  try {
    const turn = store.readTurns()[0]!
    const mutation = turn.mutations[0]!
    expect(mutation.chain).toHaveLength(2)
    expect(mutation.chain[0]!.after).toBe(mutation.chain[1]!.before)
    expect(mutation.chain[1]!.after).toBe(`${hashBytes(Buffer.from('two'))}:${mode}`)
    expect(mutation.after.mode).toBe(mode)
    expect(turn.frozen).toBe(true)
    expect(turn.pool).toBe('history')
  } finally { store.close() }
})
test('invalid persisted protocol fields fail closed with field-specific diagnostics and release locks', async () => {
  const { input, service, manifest } = fixture()
  service.beginTurn('t'); await service.finishTurn('t', 'completed'); await service.dispose()
  const valid = readFileSync(manifest, 'utf8')
  const corrupt = JSON.parse(valid)
  corrupt.turns[0].snapshot.confirmedFileCount = -1
  writeFileSync(manifest, JSON.stringify(corrupt))
  const rejected = openTurnReview(input)
  expect(rejected.available).toBe(false)
  if (rejected.available === false) expect(rejected.reason).toContain('confirmedFileCount')
  writeFileSync(manifest, valid)
  const recovered = openTurnReview(input)
  expect(recovered.available).toBe(true)
  if (recovered.available) await recovered.service.dispose()
})
test('timeout queued before writer completion cannot create dangling active references in history', async () => {
  const { root, service, input } = fixture()
  service.beginTurn('t')
  const finishing = service.finishTurn('t', 'timeout')
  service.recordMutation({ turnId: 't', toolUseId: 'late', ...service.identifyPath(join(root, 'a')), before: { exists: false }, after: { exists: true, bytes: Buffer.from('late'), mode: 0o100644 } })
  await finishing; await service.flush()
  expect(service.readTurn('t')!.files).toHaveLength(0)
  expect(service.readTurn('t')!.snapshot.reasons).toContain('late_mutation_after_freeze')
  await service.dispose()
  const reopened = openTurnReview(input)
  expect(reopened.available).toBe(true)
  if (reopened.available) await reopened.service.dispose()
})
test.each(['retained', 'released', 'expired', 'deduplicated', 'exact_limit'] as const)('history and active leases share exact bytes by hash: %s', async disposition => {
  const { root, service } = fixture()
  const a = Buffer.alloc(20 * 1024 * 1024, 65), b = Buffer.alloc(20 * 1024 * 1024, 66)
  let clock: ReturnType<typeof spyOn> | undefined
  try {
    service.beginTurn('t')
    const id = service.identifyPath(join(root, 'a'))
    service.recordMutation({ turnId: 't', toolUseId: 'a', ...id, before: { exists: false }, after: { exists: true, bytes: a, mode: 0o100644 } })
    await service.flush()
    const lease = service.readDetail('t', id.fileId)
    // Several leases for the same bytes consume the same historical capacity.
    const duplicate = service.readDetail('t', id.fileId)
    service.recordMutation({ turnId: 't', toolUseId: 'b', ...id, before: { exists: true, bytes: a, mode: 0o100644 }, after: { exists: true, bytes: b, mode: 0o100644 } })
    await service.finishTurn('t', 'completed')
    if (disposition === 'released') { service.releaseLease(lease.leaseId); service.releaseLease(duplicate.leaseId) }
    if (disposition === 'expired') { const now = Date.now(); clock = spyOn(Date, 'now').mockReturnValue(now + 60_001) }
    service.beginTurn('next')
    const nextId = service.identifyPath(join(root, 'c'))
    const bytes = disposition === 'deduplicated' ? a : Buffer.alloc((disposition === 'exact_limit' ? 24 : 30) * 1024 * 1024, 67)
    service.recordMutation({ turnId: 'next', toolUseId: 'c', ...nextId, before: { exists: false }, after: { exists: true, bytes, mode: 0o100644 } })
    await service.flush()
    if (disposition === 'retained') expect(() => service.readDetail('next', nextId.fileId)).toThrow('history_budget')
    await service.finishTurn('next', 'completed')
    const next = service.readDetail('next', nextId.fileId)
    expect(next.after.state).toBe(disposition === 'retained' ? 'unavailable' : 'available')
    expect(service.readTurn('next')!.snapshot.confirmedFileCount).toBe(1)
    if (disposition === 'retained' || disposition === 'deduplicated' || disposition === 'exact_limit') {
      if (lease.after.state !== 'available') throw new Error('missing active lease')
      expect(Buffer.from(service.readChunk(lease.leaseId, lease.after.contentId, 0, 1).base64, 'base64').toString()).toBe('A')
    }
  } finally { clock?.mockRestore(); await service.dispose() }
})
test('logical detail leases remain isolated and repeated hashes do not consume estimated blocks', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-lease-')); roots.push(root)
  const store = new TurnReviewStore({ sessionId: 'leases', cwd: root, configDir: root })
  try {
    const a = store.put(Buffer.from('A')), b = store.put(Buffer.from('B'))
    const leaseA = store.openLease('active', 0, [a.contentId])
    const leaseB = store.openLease('active', 0, [b.contentId])
    expect(() => store.readChunk(leaseA.leaseId, b.contentId, 0, 1)).toThrow('content not in turn review lease')
    for (let i = 0; i < 1025; i++) store.openLease('active', 0, [a.contentId])
    store.releaseLease(leaseA.leaseId)
    expect(() => store.readChunk(leaseA.leaseId, a.contentId, 0, 1)).toThrow('lease expired or unknown')
    expect(Buffer.from(store.readChunk(leaseB.leaseId, b.contentId, 0, 1).base64, 'base64').toString()).toBe('B')
  } finally { store.close() }
})
test('failed freeze publication releases candidate capacity and preserves existing leases', async () => {
  const { root, service, manifest } = fixture()
  const add = async (turnId: string, size: number, byte: number) => {
    service.beginTurn(turnId)
    const identity = service.identifyPath(join(root, turnId))
    service.recordMutation({ turnId, toolUseId: turnId, ...identity, before: { exists: false }, after: { exists: true, bytes: Buffer.alloc(size * 1024 * 1024, byte), mode: 0o100644 } })
    await service.flush()
    return identity.fileId
  }
  try {
    const aId = await add('A', 30, 65)
    await service.finishTurn('A', 'completed')
    const lease = service.readDetail('A', aId)
    const bId = await add('B', 20, 66)
    const cId = await add('C', 30, 67)
    // Runtime validation fails after freeze copied B, before manifest replacement.
    const commit = TurnReviewStore.prototype.commit
    const fault = spyOn(TurnReviewStore.prototype, 'commit').mockImplementationOnce(function (turns) {
      return commit.call(this, turns.map(turn => turn.turnId === 'B' ? { ...turn, snapshot: { ...turn.snapshot, confirmedFileCount: -1 } } : turn))
    })
    try { await service.finishTurn('B', 'completed') } finally { fault.mockRestore() }
    expect(service.readTurn('B')!.snapshot.status).toBe('error')
    expect(JSON.parse(readFileSync(manifest, 'utf8')).turns.find(turn => turn.turnId === 'B').pool).toBe('active')
    await service.finishTurn('C', 'completed')
    const detail = service.readDetail('C', cId)
    expect(detail.after.state).toBe('available')
    await service.finishTurn('B', 'completed')
    expect(service.readDetail('B', bId).after).toEqual({ state: 'unavailable', reason: 'history_budget' })
    if (lease.after.state !== 'available') throw new Error('missing retained A')
    expect(Buffer.from(service.readChunk(lease.leaseId, lease.after.contentId, 0, 1).base64, 'base64').toString()).toBe('A')
  } finally { await service.dispose() }
})
test('final store admission rejects a lease acquired after provisional freeze and can retry', async () => {
  const { root, service, input } = fixture()
  for (const [id, size, byte] of [['A', 30, 65], ['B', 20, 66], ['C', 20, 67]] as const) {
    service.beginTurn(id)
    service.recordMutation({ turnId: id, toolUseId: id, ...service.identifyPath(join(root, id)), before: { exists: false }, after: { exists: true, bytes: Buffer.alloc(size * 1024 * 1024, byte), mode: 0o100644 } })
    await service.flush()
    if (id === 'A') await service.finishTurn(id, 'completed')
  }
  await service.dispose()
  const store = new TurnReviewStore(input)
  try {
    const turns = store.readTurns()
    const b = turns.find(turn => turn.turnId === 'B')!, c = turns.find(turn => turn.turnId === 'C')!
    const contentC = c.mutations[0]!.after.content
    if (contentC.state !== 'available') throw new Error('missing C')
    store.freeze(b)
    const lease = store.openLease('active', c.snapshot.ref.revision, [contentC.contentId])
    expect(() => store.commit(turns)).toThrow('history_budget')
    expect(store.readTurns().find(turn => turn.turnId === 'B')!.pool).toBe('active')
    expect(Buffer.from(store.readChunk(lease.leaseId, contentC.contentId, 0, 1).base64, 'base64').toString()).toBe('C')
    store.releaseLease(lease.leaseId)
    store.freeze(b)
    store.commit(turns)
    expect(store.readTurns().find(turn => turn.turnId === 'B')!.pool).toBe('history')
  } finally { store.close() }
})

test.each([
  ['active', 'commitManifest', false], ['history', 'commitManifest', false],
  ['active', 'collectGarbage', false], ['history', 'collectGarbage', false],
  ['history', 'commitManifest', true],
] as const)('committed turns survive %s pool %s failure (diagnostic fails: %s) and a later rejected publication', async (pool, operation, diagnosticFails) => {
  const { root, service, input } = fixture()
  const identity = service.identifyPath(join(root, 'kept'))
  const commit = TurnReviewStore.prototype.commit
  let fault: ReturnType<typeof spyOn> | undefined
  try {
    service.beginTurn('kept')
    service.recordMutation({ turnId: 'kept', toolUseId: 'write', ...identity, before: { exists: false }, after: { exists: true, bytes: Buffer.from('retained bytes'), mode: 0o100644 } })
    await service.flush()
    fault = spyOn(TurnReviewStore.prototype, 'commit').mockImplementationOnce(function (turns) {
      // Fail only the auxiliary storage operation after the turn manifest commits.
      const maintenance = spyOn(this['pools'][pool], operation).mockImplementationOnce(() => { throw new Error('injected storage maintenance failure') })
      const diagnostic = diagnosticFails ? spyOn(debug, 'logForDebugging').mockImplementation(() => { throw new Error('injected debug append failure') }) : undefined
      try { return commit.call(this, turns) } finally { maintenance.mockRestore(); diagnostic?.mockRestore() }
    })
    await service.finishTurn('kept', 'completed')
    fault.mockRestore(); fault = undefined
    expect(service.readTurn('kept')!.snapshot.status).toBe('ready')

    // Failed candidate cleanup must refresh stale pool references before GC.
    fault = spyOn(TurnReviewStore.prototype, 'commit').mockImplementationOnce(function (turns) {
      return commit.call(this, turns.map(turn => turn.turnId === 'next' ? { ...turn, snapshot: { ...turn.snapshot, confirmedFileCount: -1 } } : turn))
    })
    service.beginTurn('next'); await service.flush()
    fault.mockRestore(); fault = undefined
    expect(service.readTurn('next')!.snapshot.status).toBe('error')
    const detail = service.readDetail('kept', identity.fileId)
    if (detail.after.state !== 'available') throw new Error('committed bytes unavailable')
    expect(Buffer.from(service.readChunk(detail.leaseId, detail.after.contentId, 0).base64, 'base64').toString()).toBe('retained bytes')
    service.releaseLease(detail.leaseId)
    await service.finishTurn('next', 'completed')
    await service.dispose()
    const reopened = openTurnReview(input)
    if (reopened.available === false) throw new Error(reopened.reason)
    try {
      const restored = reopened.service.readDetail('kept', identity.fileId)
      if (restored.after.state !== 'available') throw new Error('restored bytes unavailable')
      expect(Buffer.from(reopened.service.readChunk(restored.leaseId, restored.after.contentId, 0).base64, 'base64').toString()).toBe('retained bytes')
    } finally { await reopened.service.dispose() }
  } finally { fault?.mockRestore(); await service.dispose() }
})
