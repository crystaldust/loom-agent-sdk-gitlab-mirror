import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AuthStore } from './store'
import { BoundAuthRuntimeGuard } from './runtimeGuard'
import { commitNodeAuthFile } from './nodePersistence'
import type { AuthStorePlatform } from './platform'

const cleanup: Array<() => Promise<unknown> | void> = []
afterEach(async () => { for (const run of cleanup.splice(0).reverse()) await run() })

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'loom-bound-runtime-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const platform: AuthStorePlatform = {
    commitAtomically: commitNodeAuthFile, async withExclusiveLock(_path, action) { return action() },
    async seal() { return 'synthetic-sealed' }, async unseal() { throw new Error('Runtime snapshots do not decrypt credentials') },
  }
  const store = new AuthStore(directory, platform)
  const initial = await store.initializeOrRead()
  if (initial.kind !== 'snapshot') throw new Error('Expected initial store')
  const login = await store.commitLogin({ expectedVersion: initial.snapshot, attempt: 'initial', operationId: crypto.randomUUID(), candidate: { service: 'https://example.com', identity: { userId: 'alice' }, token: 'synthetic-only' } })
  if (login.kind !== 'commit' || login.result.snapshot.state !== 'active') throw new Error('Expected active store')
  const snapshot = login.result.snapshot
  let revoked = 0
  const guard = new BoundAuthRuntimeGuard({ store, binding: { storeId: snapshot.storeId, authEpoch: snapshot.authEpoch, credentialId: snapshot.credentialId }, service: snapshot.service, userId: snapshot.identity.userId, onRevoked() { revoked++ } })
  cleanup.push(() => guard.dispose())
  await guard.assertCurrent()
  return { store, snapshot, guard, revoked: () => revoked }
}

test('the next synchronous socket send refuses a logout even before watcher delivery', async () => {
  const { store, snapshot, guard } = await fixture()
  guard.assertCurrentSync()
  await store.logout({ expectedStoreId: snapshot.storeId, attempt: 'initial', operationId: crypto.randomUUID() })
  expect(() => guard.assertCurrentSync()).toThrow('Shared authentication changed or became unavailable')
  expect(guard.signal.aborted).toBe(true)
  await expect(guard.assertCurrent()).rejects.toThrow()
})

test('same-account replacement credentials revoke the old runtime once within two seconds', async () => {
  const { store, snapshot, guard, revoked } = await fixture()
  guard.startMonitoring()
  const changedAt = performance.now()
  await store.commitLogin({ expectedVersion: snapshot, attempt: 'initial', operationId: crypto.randomUUID(), candidate: { service: snapshot.service, identity: snapshot.identity, token: 'replacement-synthetic-only' } })
  while (!guard.signal.aborted && performance.now() - changedAt < 2000) await Bun.sleep(5)
  expect(guard.signal.aborted).toBe(true)
  expect(performance.now() - changedAt).toBeLessThan(2000)
  expect(revoked()).toBe(1)
  expect(() => guard.assertCurrentSync()).toThrow()
  expect(revoked()).toBe(1)
})

test('missing or corrupt storage aborts requests and does not adopt a new state', async () => {
  const { store, guard } = await fixture()
  guard.startMonitoring()
  await writeFile(store.statePath, '{synthetic-corruption')
  await expect(guard.assertCurrent()).rejects.toThrow('Shared authentication changed or became unavailable')
  expect(guard.signal.aborted).toBe(true)
})
