import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AttachmentStore } from '../../src/attachmentStore.js'
import { computeAccountKey } from '../../src/internalDeps.js'

const sample = (name: string) => new URL(`../../examples/electron/tests/fixtures/${name}`, import.meta.url)

describe('SDK host attachment snapshots', () => {
  let homeDir: string
  const sessionId = 'same-session'
  const logId = 'example-log-1'
  const accountKey = computeAccountKey('first-owner')
  const scope = { sessionId, logId, accountKey, workspaceBindingKey: 'fixture-workspace' }

  beforeEach(async () => { homeDir = await realpath(await mkdtemp(join(tmpdir(), 'loom-attachment-unit-'))) })
  afterEach(async () => { await rm(homeDir, { recursive: true, force: true }) })

  it('copies selected files and bytes before exposure, and resumes only the same completed scope', async () => {
    const store = new AttachmentStore({ homeDir, ...scope })
    const source = join(homeDir, 'Quarterly Report.txt')
    const pdf = await readFile(sample('文字 样本.pdf'))
    const jpeg = await readFile(new URL('../fixtures/embedded-image.jpg', import.meta.url))
    const originalJpeg = Buffer.from(jpeg)
    await writeFile(source, pdf)
    const staging = store.prepare('first-run', [
      { kind: 'file', path: source },
      { kind: 'bytes', bytes: jpeg, name: 'photo' },
    ])
    jpeg.fill(0)
    const [report, photo] = await staging
    await writeFile(source, Buffer.from('changed'))

    expect(report).toMatchObject({ name: 'Quarterly Report.txt', mediaType: 'application/pdf', size: pdf.length })
    expect(photo).toMatchObject({ name: 'photo', mediaType: 'image/jpeg', size: originalJpeg.length })
    expect(await store.resolve(report!.id, 'another-run')).toBeUndefined()
    expect(await store.listPendingRunIds()).toEqual(['first-run'])
    const owned = await store.resolve(report!.id, 'first-run')
    expect(await readFile(owned!.path)).toEqual(pdf)
    expect(await readFile((await store.resolve(photo!.id, 'first-run'))!.path)).toEqual(originalJpeg)

    await store.complete('first-run')
    const reopened = new AttachmentStore({ homeDir, ...scope })
    expect(await reopened.listPendingRunIds()).toEqual([])
    expect(await reopened.resolve(report!.id, 'another-run')).toEqual(owned)
    for (const another of [
      { ...scope, accountKey: computeAccountKey('second-owner') },
      { ...scope, logId: 'example-log-2' },
      { ...scope, workspaceBindingKey: 'another-workspace' },
    ]) {
      expect(await new AttachmentStore({ homeDir, ...another }).resolve(report!.id, 'first-run')).toBeUndefined()
    }
    await reopened.discardAll()
    expect(await store.resolve(report!.id, 'first-run')).toBeUndefined()
    expect(await readFile(source, 'utf8')).toBe('changed')
  })

  it('distinguishes OOXML Word documents from ordinary ZIPs and never publishes part of a batch', async () => {
    const store = new AttachmentStore({ homeDir, ...scope })
    const docx = await readFile(sample('到货 验收.docx'))
    const zip = zipSync({ 'example.txt': Buffer.from('Not a Word document') })
    await expect(store.prepare('failed-run', [
      { kind: 'bytes', name: 'valid.docx', bytes: docx },
      { kind: 'bytes', name: 'archive.docx', bytes: zip },
    ])).rejects.toMatchObject({ code: 'invalid_config', message: expect.stringMatching(/attachments\[1\]/) })
    expect(await store.listPendingRunIds()).toEqual([])
    expect((await readdir(store.vaultRoot, { recursive: true })).some(name => /(?:\.pending-|manifest\.json)/.test(name))).toBe(false)

    const [attachment] = await store.prepare('selected-docx', [{ kind: 'bytes', name: 'renamed.bin', bytes: docx }])
    expect(attachment?.mediaType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(await readFile((await store.resolve(attachment!.id, 'selected-docx'))!.path)).toEqual(docx)
    await store.discard('selected-docx')
    expect(await store.resolve(attachment!.id, 'selected-docx')).toBeUndefined()
  })

  it('rolls back cancellation and preserves unrelated completed runs', async () => {
    const store = new AttachmentStore({ homeDir, sessionId, accountKey, sessionInstanceId: 'first-instance' })
    const other = new AttachmentStore({ homeDir, sessionId, accountKey, sessionInstanceId: 'second-instance' })
    const pdf = await readFile(sample('文字 样本.pdf'))
    const [previous] = await store.prepare('previous', [{ kind: 'bytes', name: 'previous.pdf', bytes: pdf }])
    await store.complete('previous')
    const controller = new AbortController()
    const pending = store.prepare('in-flight', [{ kind: 'bytes', name: 'new.pdf', bytes: pdf }], controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(await store.listPendingRunIds()).toEqual([])
    expect(await store.resolve(previous!.id)).toBeDefined()
    expect(await other.resolve(previous!.id, 'previous')).toBeUndefined()
  })

  it('cleans unpublished preparation after reopening but keeps an admitted-status-unknown batch for reconciliation', async () => {
    const store = new AttachmentStore({ homeDir, ...scope })
    const bytes = await readFile(sample('文字 样本.pdf'))
    const [previous] = await store.prepare('awaiting-ack', [{ kind: 'bytes', name: 'previous.pdf', bytes }])
    const previousPath = (await store.resolve(previous!.id, 'awaiting-ack'))!.path
    const recoveredScope = dirname(dirname(previousPath))
    const unpublished = join(recoveredScope, '.pending-Ab12cd')
    await mkdir(unpublished)
    await writeFile(join(unpublished, 'incomplete.pdf'), bytes)

    const reopened = new AttachmentStore({ homeDir, ...scope })
    await reopened.prepare('new', [{ kind: 'bytes', name: 'new.pdf', bytes }])
    expect(await readdir(recoveredScope)).not.toContain('.pending-Ab12cd')
    expect((await reopened.listPendingRunIds()).sort()).toEqual(['awaiting-ack', 'new'])
    expect(await readFile(previousPath)).toEqual(bytes)
  })

  it('reclaims only the temporary snapshots of an expired local instance', async () => {
    const store = new AttachmentStore({ homeDir, sessionId, sessionInstanceId: 'live-instance' })
    const bytes = await readFile(sample('文字 样本.pdf'))
    const [previous] = await store.prepare('first', [{ kind: 'bytes', name: 'previous.pdf', bytes }])
    const live = dirname(dirname((await store.resolve(previous!.id, 'first'))!.path))
    const exited = spawn(process.execPath, ['-e', 'process.exit(0)'])
    await once(exited, 'exit')
    const abandoned = live.replace(`-${process.pid}-`, `-${exited.pid}-`)
    expect(abandoned).not.toBe(live)
    await cp(live, abandoned, { recursive: true, errorOnExist: true })

    await store.prepare('second', [{ kind: 'bytes', name: 'second.pdf', bytes }])
    expect(await readdir(dirname(live))).toEqual([live.split(/[/\\]/).at(-1)])
    expect(await store.resolve(previous!.id, 'first')).toBeDefined()
  })

  it('replays persisted attachment deletion by exact log identity without touching a recreated session', async () => {
    const options = { homeDir, ...scope }
    const old = new AttachmentStore(options)
    const bytes = await readFile(sample('文字 样本.pdf'))
    const [older] = await old.prepare('old-run', [{ kind: 'bytes', name: 'older.pdf', bytes }])
    await old.complete('old-run')
    await old.markDeletion()
    await old.markDeletion()

    expect(await AttachmentStore.pendingDeletions(options)).toEqual([logId])
    expect(await AttachmentStore.pendingDeletions({ ...options, accountKey: computeAccountKey('other-user') })).toEqual([])
    expect(await AttachmentStore.pendingDeletions({ ...options, workspaceBindingKey: 'other-workspace' })).toEqual([])
    expect(await old.resolve(older!.id)).toBeDefined()

    const replacement = new AttachmentStore({ ...options, logId: 'new-log' })
    const [newer] = await replacement.prepare('new-run', [{ kind: 'bytes', name: 'newer.pdf', bytes }])
    await replacement.complete('new-run')
    const resumedCleanup = new AttachmentStore(options)
    await resumedCleanup.discardAll()
    await resumedCleanup.discardAll()
    expect(await old.resolve(older!.id)).toBeUndefined()
    expect(await AttachmentStore.pendingDeletions(options)).toEqual([])
    expect(await replacement.resolve(newer!.id)).toBeDefined()
  })

  it('keeps the omitted account distinct from an account named default during deletion retry', async () => {
    const options = { homeDir, sessionId, logId }
    const unstatedAccount = new AttachmentStore(options)
    const namedDefault = new AttachmentStore({ ...options, accountKey: computeAccountKey('default') })
    const bytes = await readFile(sample('文字 样本.pdf'))
    const input = { kind: 'bytes' as const, name: 'report.pdf', bytes }
    await unstatedAccount.prepare('run', [input])
    const [retained] = await namedDefault.prepare('run', [input])
    await unstatedAccount.markDeletion()
    expect(await AttachmentStore.pendingDeletions(options)).toEqual([logId])
    expect(await AttachmentStore.pendingDeletions({ ...options, accountKey: computeAccountKey('default') })).toEqual([])

    await new AttachmentStore(options).discardAll()
    await unstatedAccount.markDeletion()
    expect(await AttachmentStore.pendingDeletions(options)).toEqual([])
    expect(await namedDefault.resolve(retained!.id, 'run')).toBeDefined()
  })

  it('isolates pending deletions by journal storage root while keeping the snapshot address stable', async () => {
    const options = { homeDir, ...scope }
    const firstRoot = { ...options, deletionNamespace: 'docker-state-a' }
    const secondRoot = { ...options, logId: 'other-log', deletionNamespace: 'docker-state-b' }
    const first = new AttachmentStore(firstRoot)
    const second = new AttachmentStore(secondRoot)
    const bytes = await readFile(sample('文字 样本.pdf'))
    const input = { kind: 'bytes' as const, name: 'report.pdf', bytes }
    const [attachment] = await first.prepare('run', [input])
    await first.complete('run')
    await second.prepare('run', [input])
    await first.markDeletion()
    await second.markDeletion()

    expect(await AttachmentStore.pendingDeletions(firstRoot)).toEqual([firstRoot.logId])
    expect(await AttachmentStore.pendingDeletions(secondRoot)).toEqual([secondRoot.logId])
    expect(await AttachmentStore.pendingDeletions(options)).toEqual([])
    const reopened = new AttachmentStore({ ...firstRoot, deletionNamespace: secondRoot.deletionNamespace })
    expect(await reopened.resolve(attachment!.id)).toEqual(await first.resolve(attachment!.id))

    await second.discardAll()
    expect(await AttachmentStore.pendingDeletions(secondRoot)).toEqual([])
    expect(await AttachmentStore.pendingDeletions(firstRoot)).toEqual([firstRoot.logId])
    expect(await first.resolve(attachment!.id)).toBeDefined()
  })

  it('rejects files over the byte budget and refuses a source in protected storage', async () => {
    const store = new AttachmentStore({ homeDir, ...scope })
    const source = join(homeDir, 'large.pdf')
    await writeFile(source, '%PDF-1.4\n')
    await truncate(source, 100 * 1024 * 1024 + 1)
    await expect(store.prepare('large', [{ kind: 'file', path: source }])).rejects.toThrow(/input budget/)
    const pdf = await readFile(sample('文字 样本.pdf'))
    const [previous] = await store.prepare('previous', [{ kind: 'bytes', name: 'previous.pdf', bytes: pdf }])
    const owned = await store.resolve(previous!.id, 'previous')
    await expect(store.prepare('copy-of-protected-file', [{ kind: 'file', path: owned!.path }]))
      .rejects.toThrow(/protected SDK storage/)
    expect(await store.listPendingRunIds()).toEqual(['previous'])
  })

  it('rejects real Docker mount ancestors and descendants of the host vault', () => {
    const store = new AttachmentStore({ homeDir, ...scope })
    expect(() => store.assertNotMounted([homeDir])).toThrow(/overlaps/)
    expect(() => store.assertNotMounted([dirname(store.vaultRoot)])).toThrow(/overlaps/)
    expect(() => store.assertNotMounted([join(store.vaultRoot, 'other-account', 'run')])).toThrow(/overlaps/)
    expect(() => store.assertNotMounted([join(homeDir, 'workspace'), `${store.vaultRoot}-unrelated`])).not.toThrow()
  })

  it.skipIf(process.platform === 'win32')('refuses symlink inputs and detects bind aliases of a vault ancestor', async () => {
    const store = new AttachmentStore({ homeDir, ...scope })
    const file = join(homeDir, 'source.pdf')
    await writeFile(file, await readFile(sample('文字 样本.pdf')))
    const link = join(homeDir, 'source-link.pdf')
    await symlink(file, link)
    await expect(store.prepare('symlink', [{ kind: 'file', path: link }])).rejects.toThrow(/regular local file/)
    const mount = join(homeDir, 'mount-alias')
    await symlink(homeDir, mount, 'dir')
    expect(() => store.assertNotMounted([mount])).toThrow(/overlaps/)
  })
})
