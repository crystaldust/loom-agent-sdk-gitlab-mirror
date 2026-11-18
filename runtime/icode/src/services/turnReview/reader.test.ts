import { afterEach, expect, test, spyOn } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { buildSessionKey, sessionKeyDigest } from '../sessionChanges/store.js'
import { openTurnReview } from './service.js'
import { openTurnReviewReader } from './reader.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'turn-review-reader-')); roots.push(root)
  const input = { sessionId: 's', cwd: root, configDir: root }
  const opened = openTurnReview(input)
  if (opened.available === false) throw new Error(opened.reason)
  const domain = join(root, 'turn-review-v1', sessionKeyDigest(buildSessionKey('s', root)))
  return { root, input, domain, service: opened.service }
}

test('opens only an existing frozen snapshot without changing persisted bytes', async () => {
  const { root, input, domain, service } = fixture()
  const path = join(root, 'a.txt')
  writeFileSync(path, 'READY\n')
  service.beginTurn('t')
  const identity = service.identifyPath(path)
  service.recordMutation({ turnId: 't', toolUseId: 'edit', ...identity, before: { exists: true, bytes: Buffer.from('READY\n'), mode: 0o100644 }, after: { exists: true, bytes: Buffer.from('DONE\n'), mode: 0o100644 } })
  await service.finishTurn('t', 'completed'); await service.dispose()
  const manifest = join(domain, 'manifest.json')
  const before = readFileSync(manifest)
  const objects = readdirSync(join(domain, 'history', 'session-changes-v1', sessionKeyDigest(buildSessionKey('s', root)), 'objects')).sort()
  const opened = openTurnReviewReader(input)
  if (opened.available === false) throw new Error(opened.reason)
  try {
    const snapshot = opened.reader.readTurn('t')!
    expect(snapshot.snapshot.status).toBe('ready')
    expect(snapshot.files).toHaveLength(1)
    const detail = opened.reader.readDetail('t', identity.fileId)
    const after = detail.after
    if (after.state !== 'available') throw new Error('missing after content')
    expect(Buffer.from(opened.reader.readChunk(detail.leaseId, after.contentId, 0).base64, 'base64').toString()).toBe('DONE\n')
    expect(() => opened.reader.readChunk(detail.leaseId, after.contentId, 0, 65_537)).toThrow('offset')
    const now = Date.now(), clock = spyOn(Date, 'now').mockReturnValue(now + 60_001)
    try { expect(() => opened.reader.readChunk(detail.leaseId, after.contentId, 0)).toThrow('expired') }
    finally { clock.mockRestore() }
    opened.reader.releaseLease(detail.leaseId)
  } finally { opened.reader.dispose() }
  expect(readFileSync(manifest)).toEqual(before)
  expect(readdirSync(join(domain, 'history', 'session-changes-v1', sessionKeyDigest(buildSessionKey('s', root)), 'objects')).sort()).toEqual(objects)
  const live = openTurnReview(input); expect(live.available).toBe(true); if (live.available) await live.service.dispose()
})

test('missing archive is rejected without creating a store', () => {
  const root = mkdtempSync(join(tmpdir(), 'turn-review-reader-missing-')); roots.push(root)
  const result = openTurnReviewReader({ sessionId: 's', cwd: root, configDir: root })
  expect(result.available).toBe(false)
  expect(existsSync(join(root, 'turn-review-v1'))).toBe(false)
})

test('read-only opening recovers dead locks without repairing archive data', async () => {
  const { input, domain, service } = fixture()
  service.beginTurn('t'); await service.finishTurn('t', 'completed'); await service.dispose()
  const dead = spawnSync(process.execPath, ['-e', ''])
  expect(dead.status).toBe(0)
  expect(dead.pid).toBeGreaterThan(0)
  const digest = sessionKeyDigest(buildSessionKey(input.sessionId, input.cwd))
  const pools = ['active', 'history'].map(pool => join(domain, pool, 'session-changes-v1', digest))
  const manifests = [join(domain, 'manifest.json'), ...pools.map(pool => join(pool, 'manifest.json'))]
  const before = manifests.map(path => readFileSync(path))
  for (const pool of pools) writeFileSync(join(pool, '.lock'), `${dead.pid}\ndead-owner\n`)
  const opened = openTurnReviewReader(input)
  if (opened.available === false) throw new Error(opened.reason)
  expect(opened.reader.readTurn('t')!.snapshot.status).toBe('ready')
  await opened.reader.dispose()
  expect(manifests.map(path => readFileSync(path))).toEqual(before)
  for (const pool of pools) {
    expect(existsSync(join(pool, '.lock'))).toBe(false)
    expect(readdirSync(pool).filter(name => name.startsWith('.reaped-'))).toHaveLength(1)
  }
  const writer = openTurnReview(input)
  expect(writer.available).toBe(true)
  if (writer.available) await writer.service.dispose()
})

test('validates shared objects once per pool while checking every referenced length', async () => {
  const { root, input, domain, service } = fixture()
  service.beginTurn('t')
  const identity = service.identifyPath(join(root, 'a.txt'))
  service.recordMutation({ turnId: 't', toolUseId: 'edit', ...identity, before: { exists: false }, after: { exists: true, bytes: Buffer.from('hello') } })
  await service.finishTurn('t', 'completed'); await service.dispose()
  const path = join(domain, 'manifest.json'), manifest = JSON.parse(readFileSync(path, 'utf8'))
  const turn = manifest.turns[0], sessionKey = buildSessionKey(input.sessionId, input.cwd)
  manifest.turns = Array.from({ length: 100 }, (_, i) => {
    const copy = structuredClone(turn)
    copy.turnId = `t-${i}`; copy.snapshot.ref.scopeKey = `${sessionKey}:turn:${copy.turnId}`
    return copy
  })
  writeFileSync(path, JSON.stringify(manifest))
  const read = fs.readFileSync
  const reads = spyOn(fs, 'readFileSync').mockImplementation(read)
  try {
    const opened = openTurnReviewReader(input)
    if (opened.available === false) throw new Error(opened.reason)
    try { expect(opened.reader.readTurn('t-99')!.files).toHaveLength(1) }
    finally { await opened.reader.dispose() }
    expect(reads.mock.calls.filter(([path]) => String(path).includes('/objects/'))).toHaveLength(1)
  } finally { reads.mockRestore() }
  manifest.turns[99].mutations[0].after.content.bytes++
  writeFileSync(path, JSON.stringify(manifest))
  expect(openTurnReviewReader(input).available).toBe(false)
})

test('reader rejects writer lock, corruption, and unfinished turns without publishing repairs', async () => {
  const { root, input, domain, service } = fixture()
  service.beginTurn('pending')
  const identity = service.identifyPath(join(root, 'pending'))
  service.recordMutation({ turnId: 'pending', toolUseId: 'edit', ...identity, before: { exists: false }, after: { exists: true, bytes: Buffer.from('value'), mode: 0o100644 } })
  await service.flush()
  expect(openTurnReviewReader(input).available).toBe(false)
  await service.dispose()
  const manifest = join(domain, 'manifest.json'), before = readFileSync(manifest)
  const invalidScope = JSON.parse(before.toString())
  invalidScope.turns[0].snapshot.ref.scopeKey = 'other-owner'
  writeFileSync(manifest, JSON.stringify(invalidScope))
  expect(openTurnReviewReader(input).available).toBe(false)
  writeFileSync(manifest, before)
  const missingProducer = JSON.parse(before.toString())
  delete missingProducer.producer
  writeFileSync(manifest, JSON.stringify(missingProducer))
  expect(openTurnReviewReader(input).available).toBe(false)
  writeFileSync(manifest, before)
  const reader = openTurnReviewReader(input)
  if (reader.available === false) throw new Error(reader.reason)
  try { expect(() => reader.reader.readTurn('pending')).toThrow('unfinished') }
  finally { reader.reader.dispose() }
  expect(readFileSync(manifest)).toEqual(before)
  const record = JSON.parse(before.toString())
  const contentId = record.turns[0].mutations[0].after.content.contentId
  const object = join(domain, 'active', 'session-changes-v1', sessionKeyDigest(buildSessionKey('s', root)), 'objects', contentId)
  writeFileSync(object, 'corrupt')
  expect(openTurnReviewReader(input).available).toBe(false)
})
