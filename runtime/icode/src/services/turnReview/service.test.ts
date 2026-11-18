import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, statSync, renameSync, chmodSync, mkdirSync, symlinkSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTurnReview } from './service.js'
import { beginReviewCapture, completeReviewCapture } from './capture.js'
import type { TurnReviewService, MutationSide } from './types.js'

const roots: string[] = []
const services: TurnReviewService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'turn-review-'))
  roots.push(root)
  const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (opened.available === false) throw new Error(opened.reason)
  services.push(opened.service)
  opened.service.beginTurn('t')
  return { root, service: opened.service }
}
function side(path: string): MutationSide {
  try { return { exists: true, bytes: readFileSync(path), mode: statSync(path).mode } }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false }; throw error }
}
function write(service: TurnReviewService, path: string, bytes: Buffer, turnId = 't') {
  const before = side(path)
  writeFileSync(path, bytes)
  service.recordMutation({ turnId, toolUseId: 'w', ...service.identifyPath(path), before, after: side(path) })
}
test('preserves original BOM/CRLF bytes across two writes and external edits before detail read', async () => {
  const { root, service } = fixture()
  const path = join(root, 'a')
  const original = Buffer.from([0xef, 0xbb, 0xbf, 0x41, 0x0d, 0x0a])
  writeFileSync(path, original)
  write(service, path, Buffer.from('B\r\n'))
  write(service, path, Buffer.from('C\r\n'))
  await service.finishTurn('t', 'completed')
  writeFileSync(path, 'external')
  const turn = service.readTurn('t')!
  const detail = service.readDetail('t', turn.files[0]!.fileId)
  if (detail.before.state !== 'available' || detail.after.state !== 'available') throw new Error('missing bytes')
  const restoredBeforeBytes = Buffer.from(service.readChunk(detail.leaseId, detail.before.contentId, 0).base64, 'base64')
  expect(Buffer.compare(restoredBeforeBytes, original)).toBe(0)
  expect(turn.snapshot.confirmedFileCount).toBe(1)
  expect(turn.snapshot.pendingFileCount).toBe(0)
  expect(Buffer.from(service.readChunk(detail.leaseId, detail.after.contentId, 0).base64, 'base64').toString()).toBe('C\r\n')
})
test('external captures preserve original bytes across roots, restart and deleted active files', async () => {
  const { root, service } = fixture()
  const outside = mkdtempSync(join(tmpdir(), 'turn-review-external-')); roots.push(outside)
  const original = Buffer.from([0xef, 0xbb, 0xbf, 65, 13, 10])
  for (const parent of [root, outside]) {
    const path = join(parent, 'same.txt'); writeFileSync(path, original)
    const capture = beginReviewCapture({ service, turnId: 't' }, path, 'edit', true, original)
    writeFileSync(path, 'after\r\n'); completeReviewCapture(capture, Buffer.from('after\r\n'))
  }
  await service.finishTurn('t', 'completed')
  const record = service.readTurn('t')!
  expect(record.snapshot.trackingCoverage).toBe('complete')
  expect(new Set(record.files.map(file => file.rootId)).size).toBe(2)
  const file = record.files.find(file => file.capturedIdentity)!
  expect(file.capturedIdentity!.producer).toEqual(service.producer)
  const producer = service.producer
  await service.dispose(); rmSync(join(outside, 'same.txt'))
  const reopened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (reopened.available === false) throw new Error(reopened.reason)
  services.push(reopened.service)
  expect(reopened.service.producer).toEqual(producer)
  expect(reopened.service.readTurn('t')).toEqual(record)
  const detail = reopened.service.readDetail('t', file.fileId)
  if (detail.before.state !== 'available') throw new Error('baseline unavailable')
  expect(Buffer.from(reopened.service.readChunk(detail.leaseId, detail.before.contentId, 0).base64, 'base64')).toEqual(original)
  expect(() => reopened.service.readDetail('t', 'adjacent')).toThrow('unknown review file')
})
test('external capture rejects final symlinks and parent replacement during the writer', async () => {
  const { service } = fixture()
  const outside = mkdtempSync(join(tmpdir(), 'turn-review-replace-')); roots.push(outside)
  const parent = join(outside, 'parent'); mkdirSync(parent)
  const path = join(parent, 'a'); writeFileSync(path, 'before')
  symlinkSync(path, join(outside, 'link'))
  expect(beginReviewCapture({ service, turnId: 't' }, join(outside, 'link'), 'link', true, Buffer.from('before'))).toBeUndefined()
  const captured = beginReviewCapture({ service, turnId: 't' }, path, 'replace', true, Buffer.from('before'))
  renameSync(parent, join(outside, 'old')); mkdirSync(parent); writeFileSync(path, 'after')
  completeReviewCapture(captured, Buffer.from('after'))
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.files).toHaveLength(0)
  expect(service.readTurn('t')!.snapshot.trackingCoverage).toBe('partial')
})
test('queued external capture owns its nested producer identity', async () => {
  const { service } = fixture()
  const outside = mkdtempSync(join(tmpdir(), 'turn-review-owned-')); roots.push(outside)
  const path = join(outside, 'a'); writeFileSync(path, 'bytes')
  const identity = service.identifyPath(path)
  service.recordMutation({ ...identity, turnId: 't', toolUseId: 'write', before: { exists: false }, after: side(path) })
  identity.capturedIdentity!.producer.storeId = '22e7c723-f1aa-4ec2-a356-44574e486a1d'
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.files[0]!.capturedIdentity!.producer).toEqual(service.producer)
})
test('corrupt environment marker fails closed without replacing the marker', async () => {
  const { root, service } = fixture(); await service.dispose()
  const marker = join(root, 'turn-review-v1', 'environment.json')
  writeFileSync(marker, '{broken')
  expect(openTurnReview({ sessionId: 's', cwd: root, configDir: root }).available).toBe(false)
  expect(readFileSync(marker, 'utf8')).toBe('{broken')
})
test('old cwd manifests remain readable while store and environment mismatches fail closed', async () => {
  const { root, service } = fixture(); write(service, join(root, 'a'), Buffer.from('old'))
  await service.finishTurn('t', 'completed'); const record = service.readTurn('t')!
  await service.dispose()
  const domain = join(root, 'turn-review-v1')
  const manifestPath = join(domain, readdirSync(domain).find(name => name !== 'environment.json')!, 'manifest.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')); delete manifest.producer
  writeFileSync(manifestPath, JSON.stringify(manifest))
  const legacy = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (legacy.available === false) throw new Error(legacy.reason)
  expect(legacy.service.readTurn('t')).toEqual(record); await legacy.service.dispose()
  const migrated = JSON.parse(readFileSync(manifestPath, 'utf8'))
  migrated.producer.environmentId = '22e7c723-f1aa-4ec2-a356-44574e486a1d'
  writeFileSync(manifestPath, JSON.stringify(migrated))
  expect(openTurnReview({ sessionId: 's', cwd: root, configDir: root }).available).toBe(false)
})
test('addition merged with rewrite; restoring exact baseline removes net change', async () => {
  const { root, service } = fixture()
  const path = join(root, 'new')
  write(service, path, Buffer.from('one'))
  write(service, path, Buffer.from('two'))
  await service.flush()
  expect(service.readTurn('t')!.files[0]!.changeKind).toBe('added')
  const before = side(path)
  rmSync(path)
  service.recordMutation({ turnId: 't', toolUseId: 'd', ...service.identifyPath(path), before, after: side(path) })
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.files).toHaveLength(0)
})
test('hash-chain breaks and unproven partial writes become pending', async () => {
  const { root, service } = fixture()
  const path = join(root, 'a')
  write(service, path, Buffer.from('one'))
  writeFileSync(path, 'external')
  write(service, path, Buffer.from('two'))
  service.recordMutation({ turnId: 't', toolUseId: 'failed', ...service.identifyPath(join(root, 'partial')), before: { exists: false }, after: { exists: 'unknown', reason: 'writer_failed' } })
  await service.finishTurn('t', 'failed')
  expect(service.readTurn('t')!.snapshot.pendingFileCount).toBe(2)
  expect(service.readTurn('t')!.snapshot.trackingCoverage).toBe('partial')
  expect(service.readTurn('t')!.files.every(file => !file.capabilities.revert)).toBe(true)
})
test('late child finishes the original turn; next turn does not consume its mutation', async () => {
  const { root, service } = fixture()
  await service.prepareExecution('t', 'child', 'captured')
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.snapshot.status).toBe('updating')
  service.beginTurn('next')
  write(service, join(root, 'late'), Buffer.from('child'))
  await service.finishExecution('t', 'child', 'completed')
  expect(service.readTurn('t')!.snapshot.status).toBe('ready')
  expect(service.readTurn('next')!.files).toHaveLength(0)
})
test('restart marks active turns interrupted and retains fixed original bytes', async () => {
  const { root, service } = fixture()
  write(service, join(root, 'a'), Buffer.from('persisted'))
  await service.flush()
  await service.dispose()
  const reopened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (reopened.available === false) throw new Error(reopened.reason)
  services.push(reopened.service)
  const turn = reopened.service.readTurn('t')!
  expect(turn.outcome).toBe('interrupted')
  expect(turn.snapshot.trackingCoverage).toBe('partial')
  expect(turn.snapshot.reasons).toContain('interrupted')
  expect(turn.files).toHaveLength(1)
})
test('delete/recreate and change-back preserve each turn baseline', async () => {
  const { root, service } = fixture()
  const path = join(root, 'a')
  writeFileSync(path, 'original')
  const before = side(path)
  rmSync(path)
  service.recordMutation({ turnId: 't', toolUseId: 'delete', ...service.identifyPath(path), before, after: side(path) })
  write(service, path, Buffer.from('recreated'))
  write(service, path, Buffer.from('original'))
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.snapshot.confirmedFileCount).toBe(0)
  service.beginTurn('next')
  write(service, path, Buffer.from('next'), 'next')
  await service.finishTurn('next', 'completed')
  const detail = service.readDetail('next', service.readTurn('next')!.files[0]!.fileId)
  if (detail.before.state !== 'available') throw new Error('missing before')
  expect(Buffer.from(service.readChunk(detail.leaseId, detail.before.contentId, 0).base64, 'base64').toString()).toBe('original')
})
test('move over an existing target preserves source deletion and overwritten target bytes', async () => {
  const { root, service } = fixture()
  const source = join(root, 'source'), target = join(root, 'target')
  writeFileSync(source, 'source bytes'); writeFileSync(target, 'old target')
  const sourceBefore = side(source), targetBefore = side(target)
  const sourceId = service.identifyPath(source), targetId = service.identifyPath(target)
  renameSync(source, target)
  // A replacing move has two path effects; never discard the overwritten target baseline.
  service.recordMutation({ turnId: 't', toolUseId: 'move', ...sourceId, before: sourceBefore, after: side(source) })
  service.recordMutation({ turnId: 't', toolUseId: 'move', ...targetId, before: targetBefore, after: side(target) })
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.files.map(file => file.changeKind).sort()).toEqual(['deleted', 'modified'])
  const detail = service.readDetail('t', targetId.fileId)
  if (detail.before.state !== 'available') throw new Error('missing replaced target')
  expect(Buffer.from(service.readChunk(detail.leaseId, detail.before.contentId, 0).base64, 'base64').toString()).toBe('old target')
})
test('mode-only and proven pure rename survive zero textual diff', async () => {
  const { root, service } = fixture()
  const path = join(root, 'mode')
  writeFileSync(path, 'same')
  const before = side(path)
  chmodSync(path, 0o700)
  service.recordMutation({ turnId: 't', toolUseId: 'chmod', ...service.identifyPath(path), before, after: side(path) })
  const source = join(root, 'source'), target = join(root, 'renamed')
  writeFileSync(source, 'move')
  const identity = service.identifyPath(source), sourceBefore = side(source)
  renameSync(source, target)
  service.recordMutation({ turnId: 't', toolUseId: 'rename', ...identity, path: 'renamed', oldPath: 'source', before: sourceBefore, after: side(target) })
  await service.finishTurn('t', 'completed')
  const turn = service.readTurn('t')!
  expect(turn.snapshot.confirmedFileCount).toBe(2)
  expect(turn.files.every(file => file.textStats?.additions === 0 && file.textStats?.deletions === 0)).toBe(true)
  expect(turn.files.find(file => file.changeKind === 'renamed')!.oldPath).toBe('source')
})
test('read-only is complete empty; shell/MCP is partial empty; timeout cannot contaminate next turn', async () => {
  const { root, service } = fixture()
  await service.prepareExecution('t', 'read', 'readOnly')
  await service.finishExecution('t', 'read', 'completed')
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.snapshot).toMatchObject({ trackingCoverage: 'complete', totals: { additions: 0, deletions: 0 } })
  service.beginTurn('shell')
  await service.prepareExecution('shell', 'mcp', 'untracked')
  await service.finishTurn('shell', 'timeout')
  expect(service.readTurn('shell')!.snapshot).toMatchObject({ status: 'ready', trackingCoverage: 'partial' })
  service.beginTurn('next')
  write(service, join(root, 'late'), Buffer.from('late'), 'shell')
  await service.finishExecution('shell', 'mcp', 'completed')
  expect(service.readTurn('shell')!.snapshot.reasons).toContain('late_mutation_after_freeze')
  expect(service.readTurn('next')!.files).toHaveLength(0)
})
test.each(['failed', 'cancelled'] as const)('a proven read-only tool %s without a file write keeps the turn empty', async outcome => {
  const { service } = fixture()
  await service.prepareExecution('t', 'read', 'readOnly')
  await service.finishExecution('t', 'read', outcome)
  await service.finishTurn('t', 'completed')
  expect(service.readTurn('t')!.snapshot).toMatchObject({
    status: 'ready', trackingCoverage: 'complete', confirmedFileCount: 0,
    pendingFileCount: 0, omittedFileCount: 0, reasons: [],
  })
})
test('cancelling a turn without any tool keeps an empty complete snapshot', async () => {
  const { service } = fixture()
  await service.finishTurn('t', 'cancelled')
  expect(service.readTurn('t')!.snapshot).toMatchObject({
    status: 'ready', trackingCoverage: 'complete', confirmedFileCount: 0, reasons: [],
  })
})
test('a failed captured writer still leaves an explicit coverage gap', async () => {
  const { service } = fixture()
  await service.prepareExecution('t', 'writer', 'captured')
  await service.finishExecution('t', 'writer', 'failed')
  await service.finishTurn('t', 'failed')
  expect(service.readTurn('t')!.snapshot).toMatchObject({
    status: 'ready', trackingCoverage: 'partial', confirmedFileCount: 0,
  })
  expect(service.readTurn('t')!.snapshot.reasons).toContain('tool_failed')
})
test('history capacity refuses new detail without rewriting old leases or confirmed facts', async () => {
  const { root, service } = fixture()
  const large = Buffer.alloc(33 * 1024 * 1024, 65)
  write(service, join(root, 'first'), large)
  await service.finishTurn('t', 'completed')
  const first = service.readTurn('t')!
  const detail = service.readDetail('t', first.files[0]!.fileId)
  service.beginTurn('second')
  large.fill(66)
  write(service, join(root, 'second'), large, 'second')
  await service.finishTurn('second', 'completed')
  const second = service.readTurn('second')!
  expect(second.snapshot.confirmedFileCount).toBe(1)
  expect(second.snapshot.pendingFileCount).toBe(0)
  expect(second.snapshot.trackingCoverage).toBe('complete')
  expect(second.snapshot.reasons).toContain('history_budget')
  expect(service.readDetail('second', second.files[0]!.fileId).after).toEqual({ state: 'unavailable', reason: 'history_budget' })
  if (detail.after.state !== 'available') throw new Error('first detail missing')
  expect(Buffer.from(service.readChunk(detail.leaseId, detail.after.contentId, 0, 4).base64, 'base64').toString()).toBe('AAAA')
})
test('active capture budget becomes pending and never exposes unpersisted bytes', async () => {
  const { root, service } = fixture()
  write(service, join(root, 'first'), Buffer.alloc(33 * 1024 * 1024, 65))
  await service.flush()
  write(service, join(root, 'second'), Buffer.alloc(33 * 1024 * 1024, 66))
  await service.finishTurn('t', 'completed')
  const turn = service.readTurn('t')!
  expect(turn.snapshot.confirmedFileCount).toBe(1)
  expect(turn.snapshot.pendingFileCount).toBe(1)
  const pending = turn.files.find(file => file.verification === 'unknown')!
  expect(service.readDetail('t', pending.fileId).after.state).toBe('unavailable')
})
test('pending asynchronous diff never exposes new files or bytes under the published revision', async () => {
  const { root, service } = fixture()
  await service.flush()
  const empty = service.readTurn('t')!
  const path = join(root, 'atomic')
  write(service, path, Buffer.from('first\n'))
  await Promise.resolve()
  expect(service.readTurn('t')).toEqual(empty)
  expect(() => service.readDetail('t', service.identifyPath(path).fileId)).toThrow('unknown review file')
  await service.flush()
  const first = service.readTurn('t')!
  const oldDetail = service.readDetail('t', first.files[0]!.fileId)
  write(service, path, Buffer.from('second\n'))
  await Promise.resolve()
  const pending = service.readTurn('t')!
  expect(pending).toEqual(first)
  const detail = service.readDetail('t', first.files[0]!.fileId)
  expect(detail.ref).toEqual(first.snapshot.ref)
  expect(detail.after).toEqual(oldDetail.after)
  service.releaseLease(detail.leaseId)
  await service.flush()
  expect(service.readTurn('t')!.snapshot.ref.revision).toBeGreaterThan(first.snapshot.ref.revision)
  expect(service.readTurn('t')!.snapshot.confirmedFileCount).toBe(service.readTurn('t')!.files.length)
  if (oldDetail.after.state !== 'available') throw new Error('missing first bytes')
  expect(Buffer.from(service.readChunk(oldDetail.leaseId, oldDetail.after.contentId, 0).base64, 'base64').toString()).toBe('first\n')
})
test('freezing B and leasing C in the next microtask cannot retain A30+B20+C20 MiB', async () => {
  const { root, service } = fixture()
  write(service, join(root, 'A'), Buffer.alloc(30 * 1024 * 1024, 65))
  await service.finishTurn('t', 'completed')
  service.beginTurn('B')
  write(service, join(root, 'B'), Buffer.alloc(20 * 1024 * 1024, 66), 'B')
  service.beginTurn('C')
  write(service, join(root, 'C'), Buffer.alloc(20 * 1024 * 1024, 67), 'C')
  await service.flush()
  const cId = service.readTurn('C')!.files[0]!.fileId
  const finishing = service.finishTurn('B', 'completed')
  await Promise.resolve()
  expect(() => service.readDetail('C', cId)).toThrow('history_budget')
  await finishing
  const b = service.readTurn('B')!
  expect(b.snapshot.status).toBe('ready')
  expect(b.snapshot.reasons).toEqual([])
  const detail = service.readDetail('B', b.files[0]!.fileId)
  if (detail.after.state !== 'available') throw new Error('missing admitted B content')
  expect(Buffer.from(service.readChunk(detail.leaseId, detail.after.contentId, 0, 1).base64, 'base64').toString()).toBe('B')
})
