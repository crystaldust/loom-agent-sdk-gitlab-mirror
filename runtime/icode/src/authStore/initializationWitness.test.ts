import { afterEach, expect, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { AuthStore } from './store'
import { commitNodeAuthFile } from './nodePersistence'
import type { AuthStorePlatform } from './platform'
import { startAuthStoreStdio } from './stdio'
import { AuthSessionClient } from '../../../../packages/loom-config/src/authSessionClient'
import { SharedAuthSession } from '../../../../packages/loom-config/src/sharedAuthSession'
import { AuthMigration } from '../../../../packages/loom-config/src/authMigration'
import { AuthStoreFailure } from './disk'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'loom-auth-witness-'))
  roots.push(root)
  const directory = join(root, 'auth')
  const witnessPath = join(root, 'auth-store-metadata-v1', 'initialized-v1.json')
  const queues = new Map<string, Promise<void>>()
  const platform: AuthStorePlatform = {
    commitAtomically: commitNodeAuthFile,
    async ensurePrivateDirectory(path) { await mkdir(path, { recursive: true, mode: 0o700 }) },
    async withExclusiveLock(path, action) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const previous = queues.get(path) ?? Promise.resolve()
      let release!: () => void
      queues.set(path, new Promise<void>(resolve => { release = resolve }))
      await previous
      try { return await action() } finally { release() }
    },
    async seal() { throw new Error('Witness must not use credentials') },
    async unseal() { throw new Error('Witness must not use credentials') },
  }
  const create = () => new AuthStore(directory, platform, 'vscode', { initializationWitnessPath: witnessPath })
  return { root, directory, witnessPath, platform, create }
}

test('the independent witness prevents silent reinitialization after the complete auth directory disappears', async () => {
  const f = await fixture()
  const initial = await f.create().initializeOrRead()
  expect(initial.kind).toBe('snapshot')
  expect(JSON.parse(await readFile(f.witnessPath, 'utf8'))).toEqual({ schemaVersion: 1, initialized: true })
  if (process.platform !== 'win32') expect((await stat(f.witnessPath)).mode & 0o077).toBe(0)
  await rm(f.directory, { recursive: true })
  expect(await f.create().initializeOrRead()).toEqual({ kind: 'error', error: { code: 'store_missing' } })
})

test('a crash after the witness commit cannot reopen the first-install path', async () => {
  const f = await fixture()
  const commit = f.platform.commitAtomically
  f.platform.commitAtomically = async (path, bytes, create) => {
    if (path === join(f.directory, 'session-v1.json')) throw new Error('Synthetic interruption before initial record')
    await commit(path, bytes, create)
  }
  expect(await f.create().initializeOrRead()).toEqual({ kind: 'error', error: { code: 'storage_unavailable' } })
  expect(JSON.parse(await readFile(f.witnessPath, 'utf8')).initialized).toBe(true)
  f.platform.commitAtomically = commit
  expect(await f.create().initializeOrRead()).toEqual({ kind: 'error', error: { code: 'store_missing' } })
})

test('reading a valid older store backfills the witness without changing authentication bytes', async () => {
  const f = await fixture()
  const legacyStore = new AuthStore(f.directory, f.platform)
  expect((await legacyStore.initializeOrRead()).kind).toBe('snapshot')
  const original = await readFile(legacyStore.statePath)
  expect((await f.create().readSnapshot()).kind).toBe('snapshot')
  expect(await readFile(legacyStore.statePath)).toEqual(original)
  expect(JSON.parse(await readFile(f.witnessPath, 'utf8')).initialized).toBe(true)
  await rm(f.directory, { recursive: true })
  expect(await f.create().initializeOrRead()).toMatchObject({ kind: 'error', error: { code: 'store_missing' } })
})

test('concurrent initializers share one identity and explicit missing-store recovery remains signed out', async () => {
  const f = await fixture()
  const [first, second] = await Promise.all([f.create().initializeOrRead(), f.create().initializeOrRead()])
  expect(first).toEqual(second)
  expect(first.kind).toBe('snapshot')
  await rm(f.directory, { recursive: true })
  const recovering = f.create()
  const inspected = await recovering.inspectRecovery()
  if (inspected.kind !== 'recovery') throw new Error('Expected missing-store descriptor')
  expect(await recovering.recoverStore({ expectedRecovery: inspected.recovery, attempt: 'initial', operationId: crypto.randomUUID() })).toMatchObject({ kind: 'commit', result: { snapshot: { state: 'signedOut' } } })
  expect((await f.create().initializeOrRead()).kind).toBe('snapshot')
})

test('an unreadable, non-private or symlink witness is never treated as absent', async () => {
  const f = await fixture()
  await mkdir(dirname(f.witnessPath), { recursive: true, mode: 0o700 })
  await writeFile(f.witnessPath, '{broken', { mode: 0o600 })
  expect(await f.create().initializeOrRead()).toMatchObject({ kind: 'error' })
  await writeFile(f.witnessPath, JSON.stringify({ schemaVersion: 1, initialized: true }))
  if (process.platform !== 'win32') {
    await chmod(f.witnessPath, 0o644)
    expect(await f.create().initializeOrRead()).toMatchObject({ kind: 'error', error: { code: 'permission_denied' } })
  }
  await rm(f.witnessPath)
  const other = join(f.root, 'other.json')
  await writeFile(other, JSON.stringify({ schemaVersion: 1, initialized: true }), { mode: 0o600 })
  await symlink(other, f.witnessPath)
  expect(await f.create().initializeOrRead()).toMatchObject({ kind: 'error', error: { code: 'permission_denied' } })
  expect(await readFile(other, 'utf8')).toBe(JSON.stringify({ schemaVersion: 1, initialized: true }))
})

test('witness write failure stops initialization before a state file can be committed', async () => {
  const f = await fixture()
  const commit = f.platform.commitAtomically
  f.platform.commitAtomically = async (path, bytes, create) => {
    if (path === f.witnessPath) throw Object.assign(new Error('Synthetic permission denied'), { code: 'EACCES' })
    await commit(path, bytes, create)
  }
  expect(await f.create().initializeOrRead()).toMatchObject({ kind: 'error', error: { code: 'permission_denied' } })
  await expect(readFile(join(f.directory, 'session-v1.json'))).rejects.toHaveProperty('code', 'ENOENT')
})

test('a retained legacy token cannot restore a shared logout after auth-directory loss and helper restart', async () => {
  const f = await fixture()
  const retained = { source: 'loom-cli' as const, service: 'https://synthetic.test', token: 'SYNTHETIC_LEGACY_ONLY', async clearIfUnchanged() { throw new Error('Synthetic cleanup denied') } }
  let identityRequests = 0
  const fetchFn: typeof fetch = Object.assign(async () => { identityRequests++; return new Response(JSON.stringify({ code: 200, data: { userId: 7 } })) }, fetch)
  const store = f.create()
  const initial = await store.initializeOrRead()
  if (initial.kind !== 'snapshot') throw new Error('Expected store')
  await store.logout({ attempt: 'initial', operationId: crypto.randomUUID(), expectedStoreId: initial.snapshot.storeId })
  function peer() {
    const input = new PassThrough(); const output = new PassThrough()
    const helper = startAuthStoreStdio({ store: f.create(), input, output, pollIntervalMs: 20 })
    const session = new SharedAuthSession(new AuthSessionClient({ input: output, output: input, dispose() { input.end() } }), 'loom-cli')
    return { session, async dispose() { session.dispose(); await helper.dispose() } }
  }
  const first = peer()
  try {
    expect(await new AuthMigration(first.session, fetchFn).initialize([retained])).toMatchObject({ snapshot: { state: 'signedOut' }, cleanupPending: true })
  } finally { await first.dispose() }
  await rm(f.directory, { recursive: true })
  const restarted = peer()
  try {
    await expect(new AuthMigration(restarted.session, fetchFn).initialize([retained])).rejects.toMatchObject({ code: 'store_missing' })
    expect(identityRequests).toBe(0)
  } finally { await restarted.dispose() }
})

test('POSIX readSnapshot skips the metadata lock once the witness already exists while still rejecting unsafe directory permissions', async () => {
  if (process.platform === 'win32') return
  const f = await fixture()
  expect((await f.create().initializeOrRead()).kind).toBe('snapshot')
  const lockedPaths: string[] = []
  const originalLock = f.platform.withExclusiveLock.bind(f.platform)
  f.platform.withExclusiveLock = async (path, action) => {
    lockedPaths.push(path)
    return originalLock(path, action)
  }
  expect((await f.create().readSnapshot()).kind).toBe('snapshot')
  expect(lockedPaths).toEqual([])
  await chmod(dirname(f.witnessPath), 0o755)
  try {
    expect(await f.create().readSnapshot()).toEqual({ kind: 'error', error: { code: 'permission_denied' } })
  } finally {
    await chmod(dirname(f.witnessPath), 0o700)
  }
})

test('macOS witness fast path must enforce native directory ACL policy before trusting the witness', async () => {
  if (process.platform !== 'darwin') return
  const f = await fixture()
  expect((await f.create().initializeOrRead()).kind).toBe('snapshot')
  const checkedPaths: string[] = []
  Object.assign(f.platform, { async ensurePrivateDirectory(path: string) {
    checkedPaths.push(path)
    throw new AuthStoreFailure('permission_denied')
  } })
  expect(await f.create().readSnapshot()).toEqual({ kind: 'error', error: { code: 'permission_denied' } })
  expect(checkedPaths).toEqual([dirname(f.witnessPath)])
})

test('a platform without lock-free directory validation retains the locked witness path', async () => {
  const f = await fixture()
  expect((await f.create().initializeOrRead()).kind).toBe('snapshot')
  delete f.platform.ensurePrivateDirectory
  const lockedPaths: string[] = []
  const originalLock = f.platform.withExclusiveLock.bind(f.platform)
  f.platform.withExclusiveLock = async (path, action) => {
    lockedPaths.push(path)
    return originalLock(path, action)
  }
  expect((await f.create().readSnapshot()).kind).toBe('snapshot')
  expect(lockedPaths).toEqual([join(dirname(f.witnessPath), 'initialized-v1.lock')])
})
