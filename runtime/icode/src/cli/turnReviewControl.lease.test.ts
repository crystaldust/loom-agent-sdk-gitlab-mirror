import { expect, test, spyOn } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TurnReviewControl } from './turnReviewControl.js'
import { SubprocessTurnReviewClient } from '../../../../packages/icode-sdk/src/turnReviewClient.js'
import { SessionChangesBudget } from '@loom/host-protocol'

test('issued detail leases survive metadata revisions and multi-chunk reads without granting latest-ref access', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'turn-lease-'))
  const control = new TurnReviewControl({ cwd, configDir: join(cwd, 'config'), emit: () => {} })
  let duringRead: (() => Promise<void>) | undefined
  const client = new SubprocessTurnReviewClient('s', cwd, async request => {
    const result = await control.handle(request)
    if (request.subtype === 'review_read_content' && duringRead) { const update = duringRead; duringRead = undefined; await update() }
    return result
  }, () => {})
  try {
    await client.negotiate()
    const binding = control.beginTurn('t')!
    const before = Buffer.alloc(70_000, 65), after = Buffer.alloc(80_000, 66)
    binding.service.recordMutation({ ...binding.service.identifyPath(join(cwd, 'a')), turnId: 't', toolUseId: 'write', before: { exists: true, bytes: before, mode: 0o100644 }, after: { exists: true, bytes: after, mode: 0o100644 } })
    binding.service.recordMutation({ ...binding.service.identifyPath(join(cwd, 'b')), turnId: 't', toolUseId: 'other', before: { exists: false }, after: { exists: true, bytes: Buffer.from('other'), mode: 0o100644 } })
    await binding.service.flush()
    const snapshot = await client.readTurn('t'), page = await client.listFiles({ ref: snapshot.ref })
    const file = page.files.find(file => file.path === 'a')!, otherFile = page.files.find(file => file.path === 'b')!
    const detail = await client.readDetail(snapshot.ref, file.fileId), other = await client.readDetail(snapshot.ref, otherFile.fileId)
    if (detail.after.state !== 'available' || other.after.state !== 'available') throw new Error('missing content')
    const value = { ref: detail.ref, leaseId: detail.leaseId, contentId: detail.after.contentId, offset: 0 }
    const wire = (value: unknown) => ({ subtype: 'review_read_content', owner: { kind: 'session', sessionId: 's' }, bindingId: client.bindingId, requestId: 'r', value })
    binding.service.markGap('t', 'first-update'); await binding.service.flush()
    await expect(client.listFiles({ ref: detail.ref })).rejects.toMatchObject({ failure: { code: 'STALE' } })
    await expect(client.readDetail(detail.ref, file.fileId)).rejects.toMatchObject({ failure: { code: 'STALE' } })
    expect(await control.handle(wire(value))).toMatchObject({ ok: true })
    for (const ref of [{ ...detail.ref, revision: detail.ref.revision + 1 }, { ...detail.ref, scopeKey: 'other' }, { ...detail.ref, snapshotId: 'other' }]) expect(await control.handle(wire({ ...value, ref }))).toMatchObject({ ok: false, error: { code: 'DENIED' } })
    expect(await control.handle(wire({ ...value, contentId: other.after.contentId }))).toMatchObject({ ok: false, error: { code: 'DENIED' } })
    expect(await control.handle({ ...wire(value), bindingId: 'old' })).toMatchObject({ ok: false, error: { code: 'STALE' } })
    expect(await control.handle({ ...wire(value), owner: { kind: 'session', sessionId: 'other' } })).toMatchObject({ ok: false, error: { code: 'DENIED' } })
    expect(await control.handle(wire({ ...value, leaseId: 'unknown' }))).toMatchObject({ ok: false, error: { code: 'EXPIRED' } })
    expect(await control.handle({ ...wire({ ref: { ...detail.ref, revision: detail.ref.revision + 1 }, leaseId: detail.leaseId }), subtype: 'review_release_lease' })).toMatchObject({ ok: false, error: { code: 'STALE' } })
    duringRead = async () => { binding.service.markGap('t', 'mid-chunks'); await binding.service.flush() }
    await expect(client.readContent(detail, 'before', undefined, { lease: 'borrow' })).resolves.toEqual(before)
    await expect(client.readContent(detail, 'after', undefined, { lease: 'borrow' })).resolves.toEqual(after)
    const abort = new AbortController(); abort.abort()
    await expect(client.readContent(detail, 'after', abort.signal, { lease: 'borrow' })).rejects.toThrow('cancelled')
    expect(await control.handle(wire(value))).toMatchObject({ ok: true })
    await client.releaseLease(detail)
    expect(await control.handle(wire(value))).toMatchObject({ ok: false, error: { code: 'EXPIRED' } })
    const now = Date.now(), clock = spyOn(Date, 'now').mockReturnValue(now + SessionChangesBudget.LEASE_TIMEOUT_MS + 1)
    try { expect(await control.handle(wire({ ...value, leaseId: other.leaseId, contentId: other.after.contentId }))).toMatchObject({ ok: false, error: { code: 'EXPIRED' } }) }
    finally { clock.mockRestore() }
    await client.releaseLease(other)
    await control.dispose()
    expect(await control.handle(wire(value))).toMatchObject({ ok: false, error: { code: 'UNSUPPORTED' } })
  } finally { client.close(); await control.dispose(); rmSync(cwd, { recursive: true, force: true }) }
})
