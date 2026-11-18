import { randomUUID } from 'node:crypto'
import type { AuthContext } from '@loom/host-protocol/auth-store/v1'
import { verifyAuthIdentity, type AuthIdentityFetch } from '@loom/config/dist/authIdentity'
import type { AuthStore } from './store'

/** A model/upstream 401 is only a prompt to check the original Loom identity.
 * At most one verification runs per runtime. Never adopt a newer credential. */
export class RuntimeIdentityRevalidation {
  private pending: Promise<void> | undefined
  constructor(private readonly options: {
    context: AuthContext
    store: Pick<AuthStore, 'invalidate'>
    fetchFn: AuthIdentityFetch
    assertCurrent(): Promise<void>
  }) {}

  verify(): Promise<void> {
    this.pending ??= this.perform().finally(() => { this.pending = undefined })
    return this.pending
  }

  private async perform(): Promise<void> {
    await this.options.assertCurrent()
    const context = this.options.context
    const result = await verifyAuthIdentity(context.service, context.token, this.options.fetchFn)
    if (result.kind !== 'invalid') return
    // The store applies the original binding even if login/logout changed while
    // auth/info was in flight. A late rejection cannot clear the new account.
    await this.options.store.invalidate({
      operationId: randomUUID(), attempt: 'initial', sourceClient: 'loom-cli',
      expectedBinding: { storeId: context.version.storeId, authEpoch: context.authEpoch, credentialId: context.credentialId },
      evidence: { domain: context.service, source: 'identityEndpoint', reason: 'unauthenticated' },
    })
  }
}
