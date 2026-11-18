import { expect, mock, test } from 'bun:test'
import type { AuthContext } from '@loom/host-protocol/auth-store/v1'
import { RuntimeIdentityRevalidation } from './identityRevalidation'
import type { AuthStore } from './store'
import type { AuthIdentityFetch } from '@loom/config/dist/authIdentity'

function context(): AuthContext {
  return { version: { storeId: crypto.randomUUID(), revision: '1' }, authEpoch: crypto.randomUUID(), credentialId: crypto.randomUUID(), service: 'https://original.test/Deployment', identity: { userId: '7' }, token: 'SYNTHETIC_PRIVATE' }
}
function verifier(fetchFn: AuthIdentityFetch) {
  const original = context()
  const invalidate = mock(async (_input: Parameters<AuthStore['invalidate']>[0]) => ({ kind: 'error' as const, error: { code: 'binding_mismatch' as const } }))
  const assertCurrent = mock(async () => undefined)
  const instance = new RuntimeIdentityRevalidation({ context: original, store: { invalidate }, fetchFn, assertCurrent })
  return { original, invalidate, assertCurrent, instance }
}

test('model authentication failure retains shared login when the original service identity is valid', async () => {
  const request = mock(async (_input: Parameters<AuthIdentityFetch>[0]) => new Response(JSON.stringify({ code: 200, data: { userId: 7, future: true } })))
  const f = verifier(request)
  await f.instance.verify()
  expect(f.invalidate).not.toHaveBeenCalled()
  expect(request.mock.calls[0]?.[0]).toBe('https://original.test/Deployment/loom/lbs/api/auth/info')
})

test('confirmed identity rejection invalidates the original binding without acquiring another credential', async () => {
  const f = verifier(async () => new Response('', { status: 401 }))
  await f.instance.verify()
  expect(f.invalidate).toHaveBeenCalledTimes(1)
  expect(f.invalidate.mock.calls[0]?.[0]).toMatchObject({
    expectedBinding: { storeId: f.original.version.storeId, authEpoch: f.original.authEpoch, credentialId: f.original.credentialId },
    evidence: { domain: f.original.service, source: 'identityEndpoint', reason: 'unauthenticated' }, attempt: 'initial',
  })
})

test('concurrent 401 notices share one in-flight verification and late results retain the original identity', async () => {
  let complete!: (response: Response) => void
  const f = verifier(mock(() => new Promise<Response>(resolve => { complete = resolve })))
  const first = f.instance.verify()
  const second = f.instance.verify()
  expect(first).toBe(second)
  await Bun.sleep(1)
  complete(new Response(JSON.stringify({ code: 401 })))
  await Promise.all([first, second])
  expect(f.invalidate).toHaveBeenCalledTimes(1)
})

test('normal 403, proxy HTML, malformed identity and network failures never invalidate shared login', async () => {
  for (const fetchFn of [
    async () => new Response('', { status: 403 }),
    async () => new Response('<html>proxy</html>'),
    async () => new Response(JSON.stringify({ code: 200, data: { userId: null } })),
    async () => { throw new Error('network unavailable') },
  ]) {
    const f = verifier(fetchFn)
    await f.instance.verify()
    expect(f.invalidate).not.toHaveBeenCalled()
  }
})

test('a revoked runtime cannot begin a new identity verification', async () => {
  const request = mock(async () => new Response('', { status: 401 }))
  const f = verifier(request)
  f.assertCurrent.mockRejectedValueOnce(new Error('binding changed'))
  await expect(f.instance.verify()).rejects.toThrow('binding changed')
  expect(request).not.toHaveBeenCalled()
  expect(f.invalidate).not.toHaveBeenCalled()
})
