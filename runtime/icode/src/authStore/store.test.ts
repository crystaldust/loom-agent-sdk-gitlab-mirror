import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AuthStore } from './store'
import type { AuthStorePlatform, SealedAuthPayload } from './platform'
import { commitNodeAuthFile } from './nodePersistence'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
const service = 'https://loom.example.com'
const candidate = { service, identity: { userId: 'alice' }, token: 'synthetic-token-only' }

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'loom-auth-store-test-'))
  directories.push(directory)
  // In-process queue only. This validates store interleavings, not OS locking.
  let tail = Promise.resolve()
  const sealed = new Map<string, SealedAuthPayload>()
  const platform: AuthStorePlatform = {
    commitAtomically: commitNodeAuthFile,
    async withExclusiveLock(path, action) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const previous = tail
      const done = deferred()
      tail = done.promise
      await previous
      try { return await action() } finally { done.resolve() }
    },
    async seal(payload) { const key = crypto.randomUUID(); sealed.set(key, payload); return key },
    async unseal(value) { return sealed.get(value) },
  }
  const store = new AuthStore(directory, platform)
  return { directory, platform, store, sealed }
}

async function snapshot(store: AuthStore) {
  const response = await store.initializeOrRead()
  if (response.kind !== 'snapshot') throw new Error('Expected snapshot')
  return response.snapshot
}

describe('auth transaction store with isolated real files', () => {
  test('explicit corruption recovery keeps the original bytes and stable lock, and changes store identity', async () => {
    const { store, platform } = await fixture()
    const initial = await snapshot(store)
    await writeFile(store.lockPath, 'stable lock identity')
    const lock = await stat(store.lockPath)
    await writeFile(store.statePath, '{synthetic-corruption')
    const inspected = await store.inspectRecovery()
    if (inspected.kind !== 'recovery') throw new Error('Expected recovery descriptor')
    platform.seal = platform.unseal = async () => { throw new Error('Recovery must not access the vault') }
    const operationId = crypto.randomUUID()
    const recovered = await store.recoverStore({ attempt: 'initial', operationId, expectedRecovery: inspected.recovery })
    expect(recovered).toMatchObject({ kind: 'commit', result: { snapshot: { state: 'signedOut', revision: '0', change: { reason: 'logout' } } } })
    if (recovered.kind !== 'commit') throw new Error('Recovery failed')
    expect(recovered.result.snapshot.storeId).not.toBe(initial.storeId)
    expect(await snapshot(new AuthStore(store.directory, platform))).toMatchObject({ state: 'signedOut', storeId: recovered.result.snapshot.storeId })
    expect((await stat(store.lockPath)).ino).toBe(lock.ino)
    expect(await readFile(join(store.directory, `session-v1.corrupt-${operationId}.json`), 'utf8')).toBe('{synthetic-corruption')
    expect(await store.recoverStore({ attempt: 'retry', operationId, expectedRecovery: inspected.recovery })).toEqual(recovered)
    expect(await store.logout({ attempt: 'initial', operationId: crypto.randomUUID(), expectedStoreId: initial.storeId })).toMatchObject({ kind: 'error', error: { code: 'version_conflict' } })
  })

  test('recovery rejects changed corruption and a concurrent completed repair', async () => {
    const { store } = await fixture()
    await snapshot(store)
    await writeFile(store.statePath, '{first corruption')
    const inspected = await store.inspectRecovery()
    if (inspected.kind !== 'recovery') throw new Error('Expected recovery descriptor')
    await writeFile(store.statePath, '{second corruption')
    expect(await store.recoverStore({ attempt: 'initial', operationId: crypto.randomUUID(), expectedRecovery: inspected.recovery })).toMatchObject({ kind: 'error', error: { code: 'version_conflict' } })
    const current = await store.inspectRecovery()
    if (current.kind !== 'recovery') throw new Error('Expected current recovery descriptor')
    const recovered = await store.recoverStore({ attempt: 'initial', operationId: crypto.randomUUID(), expectedRecovery: current.recovery })
    expect(recovered.kind).toBe('commit')
    const before = await readFile(store.statePath)
    expect(await store.recoverStore({ attempt: 'initial', operationId: crypto.randomUUID(), expectedRecovery: current.recovery })).toMatchObject({ kind: 'error', error: { code: 'version_conflict' } })
    expect(await readFile(store.statePath)).toEqual(before)
  })

  test('does not recover valid or unsupported stores and does not mutate on inspection', async () => {
    const { store } = await fixture()
    await snapshot(store)
    const valid = await readFile(store.statePath)
    expect(await store.inspectRecovery()).toMatchObject({ kind: 'error', error: { code: 'version_conflict' } })
    expect(await readFile(store.statePath)).toEqual(valid)
    await writeFile(store.statePath, JSON.stringify({ envelopeVersion: 2 }))
    expect(await store.inspectRecovery()).toMatchObject({ kind: 'error', error: { code: 'unsupported_version' } })
    expect((await readdir(store.directory)).filter(file => file.includes('.corrupt-'))).toEqual([])
  })

  test('never recovers an unwritable future store whose receipt shape is unknown to this reader', async () => {
    const { store } = await fixture()
    const initial = await snapshot(store)
    await store.logout({ attempt: 'initial', operationId: crypto.randomUUID(), expectedStoreId: initial.storeId })
    const raw = JSON.parse(await readFile(store.statePath, 'utf8'))
    raw.state.minimumWriterVersion = 3
    raw.receipts[0].futureReceiptMetadata = true
    const bytes = JSON.stringify(raw)
    await writeFile(store.statePath, bytes)
    expect(await store.inspectRecovery()).toEqual({ kind: 'error', error: { code: 'unsupported_version' } })
    expect(await readFile(store.statePath, 'utf8')).toBe(bytes)
  })

  test('does not replace corruption if its private backup cannot be committed', async () => {
    const { store, platform } = await fixture()
    await snapshot(store)
    await writeFile(store.statePath, '{preserve-this-corruption')
    const inspected = await store.inspectRecovery()
    if (inspected.kind !== 'recovery') throw new Error('Expected corruption')
    const original = platform.commitAtomically
    platform.commitAtomically = async (path, bytes, create) => {
      if (path.includes('.corrupt-')) throw new Error('Synthetic backup write failure')
      return original(path, bytes, create)
    }
    expect(await store.recoverStore({ attempt: 'initial', operationId: crypto.randomUUID(), expectedRecovery: inspected.recovery })).toMatchObject({ kind: 'error', error: { code: 'storage_unavailable' } })
    expect(await readFile(store.statePath, 'utf8')).toBe('{preserve-this-corruption')
  })

  test('explicitly recovers a missing observed record but rejects a stale missing descriptor', async () => {
    const { store } = await fixture()
    await snapshot(store)
    await unlink(store.statePath)
    const inspected = await store.inspectRecovery()
    expect(inspected).toEqual({ kind: 'recovery', recovery: { reason: 'store_missing', fingerprint: 'missing' } })
    if (inspected.kind !== 'recovery') throw new Error('Expected missing descriptor')
    expect((await store.recoverStore({ attempt: 'initial', operationId: crypto.randomUUID(), expectedRecovery: inspected.recovery })).kind).toBe('commit')
    expect(await store.recoverStore({ attempt: 'initial', operationId: crypto.randomUUID(), expectedRecovery: inspected.recovery })).toMatchObject({ kind: 'error', error: { code: 'version_conflict' } })
  })

  test('lets the platform create the final private directory before locking', async () => {
    const { directory, platform } = await fixture()
    const target = join(directory, 'nested', 'auth')
    const original = platform.withExclusiveLock
    let existedBeforePlatform = false
    platform.withExclusiveLock = async (path, action) => {
      existedBeforePlatform = await stat(dirname(path)).then(() => true, () => false)
      return original(path, action)
    }
    expect((await new AuthStore(target, platform).initializeOrRead()).kind).toBe('snapshot')
    expect(existedBeforePlatform).toBe(false)
  })
  test('concurrent initialization returns the same persistent identity', async () => {
    const { store, directory, platform } = await fixture()
    const responses = await Promise.all([snapshot(store), snapshot(new AuthStore(directory, platform))])
    expect(responses[0]).toEqual(responses[1])
    expect(responses[0].state).toBe('uninitialized')
  })

  test('distinguishes missing, corrupt and unsupported records without overwriting', async () => {
    const { store, directory } = await fixture()
    expect(await store.readSnapshot()).toEqual({ kind: 'error', error: { code: 'store_missing' } })
    const path = join(directory, 'session-v1.json')
    await writeFile(path, '{corrupt')
    expect(await store.initializeOrRead()).toEqual({ kind: 'error', error: { code: 'store_corrupt' } })
    expect(await readFile(path, 'utf8')).toBe('{corrupt')
    await writeFile(path, JSON.stringify({ envelopeVersion: 2 }))
    expect(await store.initializeOrRead()).toEqual({ kind: 'error', error: { code: 'unsupported_version' } })
  })

  test('two sealed logins based on one version produce one winner', async () => {
    const { store, directory } = await fixture()
    const initial = await snapshot(store)
    const results = await Promise.all([1, 2].map(() => store.commitLogin({ attempt: 'initial', expectedVersion: initial, candidate, operationId: crypto.randomUUID() })))
    expect(results.filter(result => result.kind === 'commit')).toHaveLength(1)
    expect(results.filter(result => result.kind === 'error')).toEqual([{ kind: 'error', error: { code: 'version_conflict' } }])
    expect(await readFile(join(directory, 'session-v1.json'), 'utf8')).not.toContain(candidate.token)
  })

  test('rejects an old-store logout after recovery while it waits for the lock', async () => {
    const { store, directory, platform } = await fixture()
    const initial = await snapshot(store)
    const entered = deferred(); const release = deferred()
    const original = platform.withExclusiveLock
    let delayNext = true
    platform.withExclusiveLock = async (path, action) => {
      if (delayNext) { delayNext = false; entered.resolve(); await release.promise }
      return original(path, action)
    }
    const pending = store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })
    await entered.promise
    try {
      // Exercise the production recovery command before releasing the queued
      // logout. Its captured old store identity must remain ineffective.
      await original(store.lockPath, () => writeFile(store.statePath, '{synthetic-recovery'))
      const recovered = new AuthStore(directory, platform)
      const inspected = await recovered.inspectRecovery()
      if (inspected.kind !== 'recovery') throw new Error('Expected recovery')
      expect((await recovered.recoverStore({ expectedRecovery: inspected.recovery, attempt: 'initial', operationId: crypto.randomUUID() })).kind).toBe('commit')
      const fresh = await snapshot(recovered)
      expect(fresh.storeId).not.toBe(initial.storeId)
      expect((await recovered.commitLogin({ attempt: 'initial', expectedVersion: fresh,
        candidate: { ...candidate, identity: { userId: 'bob' } }, operationId: crypto.randomUUID() })).kind).toBe('commit')
      const before = await readFile(store.statePath, 'utf8')
      release.resolve()
      expect(await pending).toEqual({ kind: 'error', error: { code: 'version_conflict' } })
      expect(await readFile(store.statePath, 'utf8')).toBe(before)
      expect(await snapshot(recovered)).toMatchObject({ state: 'active', identity: { userId: 'bob' } })
    } finally { release.resolve(); await pending }
  })

  test('logs out the newest login in the same store without comparing revision', async () => {
    const { store } = await fixture()
    const initial = await snapshot(store)
    expect((await store.commitLogin({ attempt: 'initial', expectedVersion: initial, candidate, operationId: crypto.randomUUID() })).kind).toBe('commit')
    expect(await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })).toMatchObject({
      kind: 'commit', result: { snapshot: { state: 'signedOut', storeId: initial.storeId, revision: '2' } },
    })
  })

  test('logout during sealing prevents delayed login and does not need the vault', async () => {
    const { store, platform } = await fixture()
    const initial = await snapshot(store)
    const entered = deferred(); const release = deferred()
    const original = platform.seal
    platform.seal = async payload => { entered.resolve(); await release.promise; return original(payload) }
    const pending = store.commitLogin({ attempt: 'initial', expectedVersion: initial, candidate, operationId: crypto.randomUUID() })
    await entered.promise
    expect((await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })).kind).toBe('commit')
    release.resolve()
    expect(await pending).toEqual({ kind: 'error', error: { code: 'version_conflict' } })
  })

  test('discards a decrypted context if logout committed during the vault operation', async () => {
    const { store, platform } = await fixture()
    const initial = await snapshot(store)
    const login = await store.commitLogin({ attempt: 'initial', expectedVersion: initial, candidate, operationId: crypto.randomUUID() })
    if (login.kind !== 'commit') throw new Error('Login failed')
    const entered = deferred(); const release = deferred()
    const original = platform.unseal
    platform.unseal = async value => { entered.resolve(); await release.promise; return original(value) }
    const acquiring = store.acquireContext(login.result.snapshot)
    await entered.promise
    await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })
    release.resolve()
    expect(await acquiring).toEqual({ kind: 'error', error: { code: 'version_conflict' } })
  })

  test('queries durable receipts after response loss without replaying logout over later login', async () => {
    const { store, directory, platform } = await fixture()
    const initial = await snapshot(store)
    const operationId = crypto.randomUUID()
    const logout = await store.logout({ expectedStoreId: initial.storeId, operationId, attempt: 'initial' })
    const current = await snapshot(store)
    const login = await store.commitLogin({ attempt: 'initial', expectedVersion: current, candidate, operationId: crypto.randomUUID() })
    expect(login.kind).toBe('commit')
    const restarted = new AuthStore(directory, platform)
    expect(await restarted.queryOperation(operationId)).toEqual(logout)
    expect(await restarted.logout({ expectedStoreId: initial.storeId, operationId, attempt: 'retry' })).toEqual(logout)
    expect((await snapshot(restarted)).state).toBe('active')
    expect(await restarted.queryOperation(crypto.randomUUID())).toEqual({ kind: 'error', error: { code: 'operation_result_unknown' } })
  })

  test('rejects a higher writer watermark and leaves the file intact', async () => {
    const { store, directory } = await fixture()
    const initial = await snapshot(store)
    const path = join(directory, 'session-v1.json')
    const record = JSON.parse(await readFile(path, 'utf8'))
    record.state.minimumWriterVersion = 3
    const content = JSON.stringify(record)
    await writeFile(path, content)
    expect(await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })).toEqual({ kind: 'error', error: { code: 'unsupported_version' } })
    expect(await readFile(path, 'utf8')).toBe(content)
  })

  test('does not reinitialize a state file removed after the client observed it', async () => {
    const { store, directory } = await fixture()
    await snapshot(store)
    await unlink(join(directory, 'session-v1.json'))
    expect(await store.initializeOrRead()).toEqual({ kind: 'error', error: { code: 'store_missing' } })
  })

  test('does not return decrypted fields bound to a different service or credential', async () => {
    const { store, platform } = await fixture()
    const initial = await snapshot(store)
    const login = await store.commitLogin({ attempt: 'initial', expectedVersion: initial, candidate, operationId: crypto.randomUUID() })
    if (login.kind !== 'commit') throw new Error('Login failed')
    platform.unseal = async () => ({ service: 'https://other.example.com', userId: 'alice', credentialId: crypto.randomUUID(), token: 'synthetic-other-token' })
    expect(await store.acquireContext(login.result.snapshot)).toEqual({ kind: 'error', error: { code: 'credential_unavailable' } })
    platform.seal = async () => { throw new Error('synthetic-vault-locked') }
    platform.unseal = async () => { throw new Error('synthetic-vault-locked') }
    expect((await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })).kind).toBe('commit')
  })

  test('bounds durable receipts and reports expired results as unknown', async () => {
    const { store, directory } = await fixture()
    const initial = await snapshot(store)
    const first = crypto.randomUUID()
    await store.logout({ expectedStoreId: initial.storeId, operationId: first, attempt: 'initial' })
    for (let i = 0; i < 128; i++) await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })
    const envelope = JSON.parse(await readFile(join(directory, 'session-v1.json'), 'utf8'))
    expect(envelope.receipts).toHaveLength(128)
    expect(await store.queryOperation(first)).toEqual({ kind: 'error', error: { code: 'operation_result_unknown' } })
  })

  test('does not replay an expired logout after another account has logged in', async () => {
    const { store, directory } = await fixture()
    const initial = await snapshot(store)
    const oldLogout = crypto.randomUUID()
    await store.logout({ expectedStoreId: initial.storeId, operationId: oldLogout, attempt: 'initial' })
    for (let i = 0; i < 128; i++) await store.logout({ expectedStoreId: initial.storeId, operationId: crypto.randomUUID(), attempt: 'initial' })
    const current = await snapshot(store)
    const loginB = await store.commitLogin({ attempt: 'initial', expectedVersion: current, candidate: { ...candidate, identity: { userId: 'bob' } }, operationId: crypto.randomUUID() })
    expect(loginB.kind).toBe('commit')
    const before = await readFile(join(directory, 'session-v1.json'), 'utf8')
    expect(await store.logout({ expectedStoreId: initial.storeId, operationId: oldLogout, attempt: 'retry' })).toEqual({ kind: 'error', error: { code: 'operation_result_unknown' } })
    expect(await readFile(join(directory, 'session-v1.json'), 'utf8')).toBe(before)
    expect(await snapshot(store)).toMatchObject({ state: 'active', identity: { userId: 'bob' } })
  })

  test('unknown retries never invoke the vault, lock, transition or write for any mutation', async () => {
    const { store, directory, platform } = await fixture()
    const current = await snapshot(store)
    const before = await readFile(join(directory, 'session-v1.json'), 'utf8')
    platform.withExclusiveLock = async () => { throw new Error('Retry must not lock') }
    platform.seal = platform.unseal = async () => { throw new Error('Retry must not access vault') }
    const operationId = crypto.randomUUID()
    const retry = { operationId, attempt: 'retry' as const }
    const unknown = { kind: 'error', error: { code: 'operation_result_unknown' } } as const
    expect(await store.commitLogin({ ...retry, expectedVersion: current, candidate })).toEqual(unknown)
    expect(await store.logout({ ...retry, expectedStoreId: current.storeId })).toEqual(unknown)
    expect(await store.switchService({ ...retry, expectedVersion: current, service: 'https://other.example.com' })).toEqual(unknown)
    expect(await store.invalidate({ ...retry, expectedBinding: { storeId: current.storeId, authEpoch: current.authEpoch, credentialId: crypto.randomUUID() }, evidence: { domain: service, source: 'identityEndpoint', reason: 'unauthenticated' } })).toEqual(unknown)
    const withoutAttempt: unknown = await Reflect.apply(store.logout, store, [{ operationId, expectedStoreId: current.storeId }])
    expect(withoutAttempt).toEqual({ kind: 'error', error: { code: 'invalid_request' } })
    expect(await readFile(join(directory, 'session-v1.json'), 'utf8')).toBe(before)
  })

  test('persists matching invalidation without a vault and ignores stale binding', async () => {
    const { store, platform } = await fixture()
    const initial = await snapshot(store)
    const login = await store.commitLogin({ attempt: 'initial', expectedVersion: initial, candidate, operationId: crypto.randomUUID() })
    if (login.kind !== 'commit' || login.result.snapshot.state !== 'active') throw new Error('Login failed')
    const current = login.result.snapshot
    const expectedBinding = { storeId: current.storeId, authEpoch: current.authEpoch, credentialId: current.credentialId }
    const evidence = { domain: service, source: 'identityEndpoint' as const, reason: 'unauthenticated' as const }
    platform.seal = platform.unseal = async () => { throw new Error('synthetic-vault-locked') }
    const stale = await store.invalidate({ attempt: 'initial', expectedBinding: { ...expectedBinding, credentialId: crypto.randomUUID() }, evidence, operationId: crypto.randomUUID() })
    expect(stale).toMatchObject({ kind: 'commit', result: { outcome: 'unchanged', snapshot: { state: 'active' } } })
    expect(await store.invalidate({ attempt: 'initial', expectedBinding, evidence, operationId: crypto.randomUUID() })).toMatchObject({ kind: 'commit', result: { snapshot: { state: 'invalidated' } } })
  })
})
