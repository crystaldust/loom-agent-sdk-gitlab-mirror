import { createInterface } from 'node:readline'
import { watch, type FSWatcher } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import { AUTH_STORE_COMMANDS, AUTH_STORE_PROTOCOL_VERSION, AUTH_STORE_WRITER_VERSION, type AuthStoreCommand, type PublicAuthSnapshot } from '@loom/host-protocol/auth-store/v1'
import { AuthStoreRequestFrameSchema, type AuthStoreOutputFrame, type AuthStoreResponseFrame } from '@loom/host-protocol/auth-store/v1/wire'
import { AuthStore } from './store'

const MAX_FRAME_BYTES = 1024 * 1024

// Dedicated authentication pipe only. This deliberately has no logger hook.
export function startAuthStoreStdio(options: { store: AuthStore; input: Readable; output: Writable; pollIntervalMs?: number }) {
  const { store, input, output } = options
  const pollIntervalMs = options.pollIntervalMs ?? 1000
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0 || pollIntervalMs > 1000) throw new Error('Authentication polling interval must be between 1 and 1000 ms')
  const reader = createInterface({ input, crlfDelay: Infinity })
  let disposed = false
  let subscribed = false
  let watchQueued = false
  let fingerprint: string | undefined
  let lastError: string | undefined
  let chain = Promise.resolve()
  let directoryWatcher: FSWatcher | undefined
  let resolveClosed!: () => void
  const closed = new Promise<void>(resolve => { resolveClosed = resolve })

  function finish() {
    if (disposed) return
    disposed = true
    clearInterval(timer)
    directoryWatcher?.close()
    directoryWatcher = undefined
    reader.close()
    input.off('error', finish)
    output.off('error', finish)
    output.end()
    resolveClosed()
  }

  async function send(frame: AuthStoreOutputFrame) {
    if (disposed) return
    await new Promise<void>((resolve, reject) => {
      output.write(JSON.stringify(frame) + '\n', error => { if (error) reject(new Error('Authentication pipe unavailable')); else resolve() })
    })
  }

  function enqueue(task: () => Promise<void>) {
    chain = chain.then(async () => { if (!disposed) await task() }).catch(finish)
  }

  function watchDirectory() {
    if (directoryWatcher || disposed || !subscribed) return
    try {
      const watcher = watch(store.directory, { persistent: false }, (_event, filename) => {
        if (filename === null || String(filename) === 'session-v1.json') queuePublish()
      })
      directoryWatcher = watcher
      watcher.on('error', () => {
        watcher.close()
        if (directoryWatcher === watcher) directoryWatcher = undefined
        // Polling is the recovery path when the OS loses a directory watch.
        queuePublish()
      })
    } catch { /* A missing directory or unavailable watcher is retried by polling. */ }
  }

  function queuePublish() {
    if (!subscribed || watchQueued || disposed) return
    watchQueued = true
    enqueue(async () => { try { watchDirectory(); await publish() } finally { watchQueued = false } })
  }

  function markSnapshot(snapshot: PublicAuthSnapshot) {
    fingerprint = `${snapshot.storeId}:${snapshot.revision}`
    lastError = undefined
  }

  async function publish() {
    const response = await store.readSnapshot()
    if (response.kind === 'snapshot') {
      const next = `${response.snapshot.storeId}:${response.snapshot.revision}`
      if (next !== fingerprint || lastError !== undefined) {
        markSnapshot(response.snapshot)
        await send({ type: 'changed', snapshot: response.snapshot })
      }
    } else if (response.kind === 'error' && response.error.code !== lastError) {
      lastError = response.error.code
      await send({ type: 'storeError', error: response.error })
    }
  }

  async function execute(command: AuthStoreCommand): Promise<AuthStoreResponseFrame['response']> {
    switch (command.command) {
      case 'capabilities': return { kind: 'capabilities', capabilities: { protocolVersion: AUTH_STORE_PROTOCOL_VERSION, readerVersion: AUTH_STORE_PROTOCOL_VERSION, writerVersion: AUTH_STORE_WRITER_VERSION, commands: [...AUTH_STORE_COMMANDS] } }
      case 'initializeOrRead': return store.initializeOrRead()
      case 'readSnapshot': {
        const response = await store.readSnapshot()
        // A direct read can close admission without a polling error. Invalidate
        // the broadcast watermark so an unchanged successful poll restores it.
        if (response.kind === 'error') fingerprint = undefined
        return response
      }
      case 'acquireContext': return store.acquireContext(command.expectedVersion)
      case 'commitLogin': return store.commitLogin(command)
      case 'logout': return store.logout(command)
      case 'switchService': return store.switchService(command)
      case 'invalidate': return store.invalidate(command)
      case 'queryOperation': return store.queryOperation(command.operationId)
      case 'inspectRecovery': return store.inspectRecovery()
      case 'recoverStore': return store.recoverStore(command)
      case 'subscribe': {
        const alreadySubscribed = subscribed
        subscribed = true
        watchDirectory()
        const snapshot = await store.readSnapshot()
        // Later responses initialize only the new observer. Keep the broadcast
        // watermark until polling delivers any pending change to every observer.
        if (!alreadySubscribed && snapshot.kind === 'snapshot') markSnapshot(snapshot.snapshot)
        return snapshot
      }
      default: { const exhaustive: never = command; return exhaustive }
    }
  }

  reader.on('line', line => enqueue(async () => {
    let value: unknown
    try { if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw new Error('Frame too large'); value = JSON.parse(line) }
    catch { await send({ type: 'storeError', error: { code: 'invalid_request' } }); finish(); return }
    const parsed = AuthStoreRequestFrameSchema.safeParse(value)
    if (!parsed.success) { await send({ type: 'storeError', error: { code: 'invalid_request' } }); finish(); return }
    const response = await execute(parsed.data.command)
    await send({ type: 'response', id: parsed.data.id, response })
    if (subscribed && response.kind === 'commit') await publish()
  }))
  const timer = setInterval(queuePublish, pollIntervalMs)
  timer.unref()
  reader.on('close', () => { clearInterval(timer); void chain.finally(finish) })
  input.on('error', finish)
  output.on('error', finish)
  return { closed, async dispose() { finish(); await closed } }
}
