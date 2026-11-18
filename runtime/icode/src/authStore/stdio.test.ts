import { afterEach, expect, test } from 'bun:test'
import { PassThrough } from 'node:stream'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { startAuthStoreStdio } from './stdio'
import { AuthStore } from './store'
import type { AuthStorePlatform, SealedAuthPayload } from './platform'
import { commitNodeAuthFile } from './nodePersistence'
import { AuthSessionClient } from '../../../../packages/loom-config/src/authSessionClient'
import { AuthStoreResponseFrameSchema } from '@loom/host-protocol/auth-store/v1/wire'

const cleanup: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })

test('two private peers observe changes and stop polling after EOF', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'loom-auth-peer-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  let queue = Promise.resolve()
  const sealed = new Map<string, SealedAuthPayload>()
  const platform: AuthStorePlatform = {
    commitAtomically: commitNodeAuthFile,
    async withExclusiveLock(_path, action) { const prior = queue; let done!: () => void; queue = new Promise(resolve => { done = resolve }); await prior; try { return await action() } finally { done() } },
    async seal(value) { const id = crypto.randomUUID(); sealed.set(id, value); return id },
    async unseal(value) { return sealed.get(value) },
  }
  function peer() {
    const input = new PassThrough(); const output = new PassThrough()
    const frames: unknown[] = []
    const reader = createInterface({ input: output })
    reader.on('line', line => frames.push(JSON.parse(line)))
    const connection = startAuthStoreStdio({ store: new AuthStore(directory, platform), input, output, pollIntervalMs: 20 })
    cleanup.push(async () => { await connection.dispose(); reader.close() })
    return { input, output, frames, connection }
  }
  const first = peer(); const second = peer()
  first.input.write(JSON.stringify({ type: 'request', id: crypto.randomUUID(), command: { command: 'initializeOrRead' } }) + '\n')
  await waitFor(() => first.frames.length > 0)
  const initialized = AuthStoreResponseFrameSchema.parse(first.frames[0]).response
  if (initialized.kind !== 'snapshot') throw new Error('Expected initial snapshot')
  second.input.write(JSON.stringify({ type: 'request', id: crypto.randomUUID(), command: { command: 'subscribe' } }) + '\n')
  await waitFor(() => second.frames.length > 0)
  first.input.write(JSON.stringify({ type: 'request', id: crypto.randomUUID(), command: { command: 'logout', expectedStoreId: initialized.snapshot.storeId, attempt: 'initial', operationId: crypto.randomUUID(), sourceClient: 'loom-cli' } }) + '\n')
  await waitFor(() => second.frames.some(value => JSON.stringify(value).includes('"type":"changed"')))
  expect(JSON.stringify(second.frames)).toContain('signedOut')
  second.input.end()
  await second.connection.closed
  expect(second.output.writableEnded).toBe(true)
})

test('malformed frames produce only a fixed error and close the private peer', async () => {
  const input = new PassThrough(); const output = new PassThrough()
  let received = ''
  output.on('data', chunk => { received += String(chunk) })
  const platform: AuthStorePlatform = { commitAtomically: commitNodeAuthFile, async withExclusiveLock(_path, action) { return action() }, async seal() { throw new Error('unused') }, async unseal() { throw new Error('unused') } }
  const peer = startAuthStoreStdio({ store: new AuthStore('/tmp/unused-auth-wire-test', platform), input, output })
  input.write('{synthetic-secret-not-valid-json}\n')
  await peer.closed
  expect(received).toBe('{"type":"storeError","error":{"code":"invalid_request"}}\n')
  expect(received).not.toContain('synthetic-secret')
})

test('real TS clients share login and logout across multiple listeners without exposing private context', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'loom-auth-clients-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const sealed = new Map<string, SealedAuthPayload>()
  let chain = Promise.resolve()
  const platform: AuthStorePlatform = {
    commitAtomically: commitNodeAuthFile,
    async withExclusiveLock(_path, action) { const previous = chain; let release!: () => void; chain = new Promise(resolve => { release = resolve }); await previous; try { return await action() } finally { release() } },
    async seal(value) { const id = crypto.randomUUID(); sealed.set(id, value); return id },
    async unseal(id) { return sealed.get(id) },
  }
  function client(pollIntervalMs = 10) {
    const input = new PassThrough(); const output = new PassThrough()
    const server = startAuthStoreStdio({ store: new AuthStore(directory, platform), input, output, pollIntervalMs })
    const result = new AuthSessionClient({ input: output, output: input, dispose() { input.end() } })
    cleanup.push(async () => { result.dispose(); await server.dispose() })
    return result
  }
  const first = client(1000); const second = client()
  const initial = await first.request({ command: 'initializeOrRead' })
  if (initial.kind !== 'snapshot') throw new Error('Expected initial snapshot')
  const events: unknown[] = []
  await second.subscribe(event => events.push(event))
  const firstEvents: unknown[] = []
  const secondEvents: unknown[] = []
  await first.subscribe(event => firstEvents.push(event))
  const external = new AuthStore(directory, platform)
  const changedAt = performance.now()
  await external.logout({ expectedStoreId: initial.snapshot.storeId, attempt: 'initial', operationId: crypto.randomUUID() })
  await first.subscribe(event => secondEvents.push(event))
  await waitFor(() => secondEvents.some(value => JSON.stringify(value).includes('"state":"signedOut"')))
  await waitFor(() => firstEvents.some(value => JSON.stringify(value).includes('"state":"signedOut"')))
  // The first client polls at 1000 ms. This proves directory notifications
  // deliver the change rather than relying on the next polling interval.
  expect(performance.now() - changedAt).toBeLessThan(800)
  const current = await first.request({ command: 'readSnapshot' })
  if (current.kind !== 'snapshot') throw new Error('Expected current snapshot')
  const login = await first.request({ command: 'commitLogin', attempt: 'initial', expectedVersion: { storeId: current.snapshot.storeId, revision: current.snapshot.revision }, candidate: { service: 'https://example.com', identity: { userId: 'alice' }, token: 'synthetic-private-token' }, operationId: crypto.randomUUID(), sourceClient: 'loomx' })
  if (login.kind !== 'commit') throw new Error('Expected login')
  await waitFor(() => events.some(value => JSON.stringify(value).includes('"state":"active"')))
  const context = await second.request({ command: 'acquireContext', expectedVersion: { storeId: login.result.snapshot.storeId, revision: login.result.snapshot.revision } })
  expect(context).toMatchObject({ kind: 'context', context: { token: 'synthetic-private-token' } })
  expect(login.result.snapshot.change.sourceClient).toBe('loomx')
  expect(JSON.stringify(events)).not.toContain('synthetic-private-token')
  await second.request({ command: 'logout', expectedStoreId: login.result.snapshot.storeId, attempt: 'initial', operationId: crypto.randomUUID(), sourceClient: 'vscode' })
  expect(await first.request({ command: 'acquireContext', expectedVersion: { storeId: login.result.snapshot.storeId, revision: login.result.snapshot.revision } })).toMatchObject({ kind: 'error', error: { code: 'version_conflict' } })
})

async function recoveryPeer() {
  const directory = await mkdtemp(join(tmpdir(), 'loom-auth-read-recovery-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const platform: AuthStorePlatform = {
    commitAtomically: commitNodeAuthFile,
    async withExclusiveLock(_path, action) { return action() },
    async seal() { throw new Error('Unused') }, async unseal() { throw new Error('Unused') },
  }
  class FaultStore extends AuthStore {
    failNextRead = false
    async readSnapshot() {
      if (this.failNextRead) { this.failNextRead = false; return { kind: 'error', error: { code: 'storage_unavailable' } } as const }
      return super.readSnapshot()
    }
  }
  const store = new FaultStore(directory, platform)
  const input = new PassThrough(); const output = new PassThrough()
  const helper = startAuthStoreStdio({ store, input, output, pollIntervalMs: 20 })
  const client = new AuthSessionClient({ input: output, output: input, dispose() { input.end() } })
  cleanup.push(async () => { client.dispose(); await helper.dispose() })
  const initialized = await client.request({ command: 'initializeOrRead' })
  if (initialized.kind !== 'snapshot') throw new Error('Expected snapshot')
  return { store, client, initial: initialized.snapshot }
}

test('a direct snapshot error is followed by a recovery event even without a revision change', async () => {
  const { store, client, initial } = await recoveryPeer()
  const revisions: string[] = []
  await client.subscribe(event => { if (event.type === 'changed') revisions.push(event.snapshot.revision) })
  store.failNextRead = true
  expect(await client.request({ command: 'readSnapshot' })).toEqual({ kind: 'error', error: { code: 'storage_unavailable' } })
  await waitFor(() => revisions.length === 2)
  expect(revisions).toEqual([initial.revision, initial.revision])
})

test('successful direct reads do not consume a snapshot change waiting for subscribers', async () => {
  const { store, client, initial } = await recoveryPeer()
  const revisions: string[] = []
  await client.subscribe(event => { if (event.type === 'changed') revisions.push(event.snapshot.revision) })
  const logout = await store.logout({ attempt: 'initial', expectedStoreId: initial.storeId, operationId: crypto.randomUUID() })
  if (logout.kind !== 'commit') throw new Error('Expected logout')
  expect(await client.request({ command: 'readSnapshot' })).toMatchObject({ kind: 'snapshot', snapshot: { revision: logout.result.snapshot.revision } })
  await waitFor(() => revisions.includes(logout.result.snapshot.revision))
})

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 2000
  while (!predicate()) { if (Date.now() > deadline) throw new Error('Private pipe did not progress'); await Bun.sleep(5) }
}
