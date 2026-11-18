import { normalizeAuthService, type AuthIdentity } from '@loom/host-protocol/auth-store/v1'

export type IdentityVerification =
  | { kind: 'verified'; identity: AuthIdentity }
  | { kind: 'invalid' }
  | { kind: 'unavailable' }
export type AuthIdentityFetch = (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>

/** Identity endpoint is separate from model/API errors. Unknown response fields
 * are discarded; redirects cannot forward a credential to another service. */
export async function verifyAuthIdentity(service: string, token: string, fetchFn: AuthIdentityFetch = globalThis.fetch, signal?: AbortSignal): Promise<IdentityVerification> {
  if (signal?.aborted) return { kind: 'unavailable' }
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(), 10000)
  try {
    const response = await fetchFn(`${normalizeAuthService(service)}/loom/lbs/api/auth/info`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      signal: controller.signal, redirect: 'error',
    })
    if (response.status === 401) return { kind: 'invalid' }
    if (!response.ok) return { kind: 'unavailable' }
    const raw: unknown = await response.json()
    if (!raw || typeof raw !== 'object' || !('code' in raw)) return { kind: 'unavailable' }
    if (raw.code === 401) return { kind: 'invalid' }
    if (raw.code !== 200 || !('data' in raw)) return { kind: 'unavailable' }
    const data = raw.data
    if (!data || typeof data !== 'object' || !('userId' in data)) return { kind: 'unavailable' }
    const userId = data.userId
    if (!(typeof userId === 'string' && userId.length > 0) && !(typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0)) return { kind: 'unavailable' }
    return { kind: 'verified', identity: {
      userId: String(userId),
      ...('username' in data && typeof data.username === 'string' ? { username: data.username } : {}),
      ...('nickname' in data && typeof data.nickname === 'string' ? { displayName: data.nickname } : {}),
    } }
  } catch { return { kind: 'unavailable' } }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
}
