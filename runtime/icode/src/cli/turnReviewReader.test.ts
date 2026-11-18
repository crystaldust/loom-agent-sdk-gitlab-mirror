import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTurnReview } from '../services/turnReview/service.js'
import { TurnReviewControl } from './turnReviewControl.js'
import { openTurnReviewArchive } from '../../../../packages/icode-sdk/src/turnReviewArchive.js'
import { buildSessionKey, sessionKeyDigest } from '../services/sessionChanges/store.js'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

test('archive negotiation rejects a missing domain without creating configuration files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-archive-missing-')); roots.push(root)
  const configDir = join(root, 'config')
  const control = new TurnReviewControl({ cwd: root, configDir, emit: () => {}, readOnly: true })
  try {
    expect(await control.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 'missing', bindingId: 'binding', cwd: root })).toMatchObject({ ok: false, error: { code: 'STALE' } })
    expect(existsSync(configDir)).toBe(false)
  } finally { await control.dispose() }
})

test.each(['busy', 'content-corrupt', 'content-missing', 'producer-missing', 'pool-missing'] as const)('archive negotiation preserves the typed %s failure', async kind => {
  const root = mkdtempSync(join(tmpdir(), 'review-archive-error-')); roots.push(root)
  const input = { sessionId: 'owner', cwd: root, configDir: root }
  const opened = openTurnReview(input)
  if (opened.available === false) throw new Error(opened.reason)
  opened.service.beginTurn('turn')
  const identity = opened.service.identifyPath(join(root, 'a.txt'))
  opened.service.recordMutation({ turnId: 'turn', toolUseId: 'edit', ...identity, before: { exists: false }, after: { exists: true, bytes: Buffer.from('hello') } })
  await opened.service.finishTurn('turn', 'completed')
  if (kind !== 'busy') await opened.service.dispose()
  const digest = sessionKeyDigest(buildSessionKey(input.sessionId, root)), domain = join(root, 'turn-review-v1', digest)
  const manifestPath = join(domain, 'manifest.json'), manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const pool = join(domain, 'history', 'session-changes-v1', digest)
  const object = join(pool, 'objects', manifest.turns[0].mutations[0].after.content.contentId)
  if (kind === 'content-corrupt') writeFileSync(object, 'wrong')
  if (kind === 'content-missing') unlinkSync(object)
  if (kind === 'producer-missing') { delete manifest.producer; writeFileSync(manifestPath, JSON.stringify(manifest)) }
  if (kind === 'pool-missing') unlinkSync(join(pool, 'manifest.json'))
  const control = new TurnReviewControl({ cwd: root, configDir: root, emit: () => {}, readOnly: true })
  try {
    expect(await control.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 'owner', bindingId: 'binding', cwd: root })).toMatchObject({ ok: false, error: { code: kind === 'busy' ? 'BUSY' : 'IO' } })
  } finally { await control.dispose(); await opened.service.dispose() }
})

test('archive control reads a fixed turn and rejects wrong owner, ref, content and lease', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-archive-control-')); roots.push(root)
  const input = { sessionId: 'owner', cwd: root, configDir: root }
  const opened = openTurnReview(input)
  if (opened.available === false) throw new Error(opened.reason)
  opened.service.beginTurn('turn')
  const identity = opened.service.identifyPath(join(root, 'a.txt'))
  opened.service.recordMutation({ turnId: 'turn', toolUseId: 'edit', ...identity, before: { exists: true, bytes: Buffer.from('READY'), mode: 0o100644 }, after: { exists: true, bytes: Buffer.from('DONE'), mode: 0o100644 } })
  await opened.service.finishTurn('turn', 'completed'); await opened.service.dispose()
  const manifest = join(root, 'turn-review-v1')
  const control = new TurnReviewControl({ cwd: root, configDir: root, emit: () => { throw new Error('archive emitted writer event') }, readOnly: true })
  const negotiation = await control.handle({ subtype: 'review_negotiate', capability: 'turn-review-v1', sessionId: 'owner', bindingId: 'binding', cwd: root })
  expect(negotiation.ok).toBe(true)
  const envelope = (subtype: string, value: unknown, sessionId = 'owner') => ({ subtype, owner: { kind: 'session', sessionId }, bindingId: 'binding', requestId: 'request', value })
  try {
    const result = await control.handle(envelope('review_read_turn', { turnId: 'turn' }))
    if (result.ok === false) throw new Error(result.error.message)
    const ref = (result.value as { ref: { scopeKey: string; snapshotId: string; revision: number } }).ref
    expect(await control.handle(envelope('review_read_turn', { turnId: 'turn' }, 'other'))).toMatchObject({ ok: false, error: { code: 'DENIED' } })
    expect(await control.handle(envelope('review_list_files', { ref: { ...ref, revision: ref.revision + 1 } }))).toMatchObject({ ok: false, error: { code: 'STALE' } })
    const files = await control.handle(envelope('review_list_files', { ref }))
    if (files.ok === false) throw new Error(files.error.message)
    expect((files.value as { files: unknown[] }).files).toHaveLength(1)
    const detailResult = await control.handle(envelope('review_read_detail', { ref, fileId: identity.fileId }))
    if (detailResult.ok === false) throw new Error(detailResult.error.message)
    const detail = detailResult.value as { leaseId: string; after: { contentId: string; state: string } }
    expect(await control.handle(envelope('review_read_content', { ref, leaseId: detail.leaseId, contentId: 'f'.repeat(64), offset: 0 }))).toMatchObject({ ok: false, error: { code: 'DENIED' } })
    const chunk = await control.handle(envelope('review_read_content', { ref, leaseId: detail.leaseId, contentId: detail.after.contentId, offset: 0 }))
    if (chunk.ok === false) throw new Error(chunk.error.message)
    expect(Buffer.from((chunk.value as { base64: string }).base64, 'base64').toString()).toBe('DONE')
    expect(await control.handle(envelope('review_release_lease', { ref, leaseId: detail.leaseId }))).toMatchObject({ ok: true })
    expect(await control.handle(envelope('review_read_content', { ref, leaseId: detail.leaseId, contentId: detail.after.contentId, offset: 0 }))).toMatchObject({ ok: false, error: { code: 'EXPIRED' } })
  } finally { await control.dispose() }
  expect(readFileSync(join(manifest, 'environment.json')).length).toBeGreaterThan(0)
  const resumed = openTurnReview(input); expect(resumed.available).toBe(true); if (resumed.available) await resumed.service.dispose()
})

test.skipIf(!process.env.LOOM_REVIEW_TEST_BINARY)('real binary archive reader returns fixed bytes without starting a model', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-archive-binary-'))); roots.push(root)
  const configDir = join(root, 'config'), file = join(root, 'verify.txt')
  const opened = openTurnReview({ sessionId: 'binary-owner', cwd: root, configDir })
  if (opened.available === false) throw new Error(opened.reason)
  opened.service.beginTurn('turn')
  const identity = opened.service.identifyPath(file)
  opened.service.recordMutation({ turnId: 'turn', toolUseId: 'edit', ...identity, before: { exists: true, bytes: Buffer.from('READY\n'), mode: 0o100644 }, after: { exists: true, bytes: Buffer.from('DONE\n'), mode: 0o100644 } })
  await opened.service.finishTurn('turn', 'completed')
  const snapshot = opened.service.readTurn('turn')!.snapshot
  await opened.service.dispose()
  writeFileSync(file, 'THIRD\n')
  const archive = await openTurnReviewArchive({ sessionId: 'binary-owner', cwd: root, binaryPath: process.env.LOOM_REVIEW_TEST_BINARY!, env: { LOOM_CONFIG_DIR: configDir } })
  try {
    expect(await archive.readTurn('turn')).toEqual(snapshot)
    await expect(archive.listFiles({ ref: snapshot.ref, cursor: { ref: snapshot.ref, cursorId: 'x'.repeat(600_000) } })).rejects.toMatchObject({ failure: { code: 'BUDGET' } })
    const page = await archive.listFiles({ ref: snapshot.ref })
    expect(page.files).toHaveLength(1)
    const detail = await archive.readDetail(snapshot.ref, identity.fileId)
    expect(await archive.readContent(detail, 'before', undefined, { lease: 'borrow' })).toEqual(Buffer.from('READY\n'))
    expect(await archive.readContent(detail, 'after', undefined, { lease: 'borrow' })).toEqual(Buffer.from('DONE\n'))
    await archive.releaseLease(detail)
    expect(readFileSync(file, 'utf8')).toBe('THIRD\n')
  } finally { await archive.close() }
  const domain = join(configDir, 'turn-review-v1', sessionKeyDigest(buildSessionKey('binary-owner', root)))
  for (const pool of ['active', 'history']) expect(existsSync(join(domain, pool, 'session-changes-v1', sessionKeyDigest(buildSessionKey('binary-owner', root)), '.lock'))).toBe(false)
  const reopened = openTurnReview({ sessionId: 'binary-owner', cwd: root, configDir })
  expect(reopened.available).toBe(true)
  if (reopened.available) await reopened.service.dispose()
})

test.skipIf(!process.env.LOOM_REVIEW_TEST_BINARY)('real binary rejects a missing archive without creating its configuration domain', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-archive-binary-missing-'))); roots.push(root)
  const configDir = join(root, 'config')
  await expect(openTurnReviewArchive({ sessionId: 'missing', cwd: root, binaryPath: process.env.LOOM_REVIEW_TEST_BINARY!, env: { LOOM_CONFIG_DIR: configDir } })).rejects.toMatchObject({ failure: { code: 'STALE' } })
  expect(existsSync(configDir)).toBe(false)
})
