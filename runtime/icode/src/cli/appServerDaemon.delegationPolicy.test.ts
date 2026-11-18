import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { AppServerV1 } from '@loom/host-protocol'
import { getSessionSettingsCache, resetSettingsCache, setSessionSettingsCache } from '../utils/settings/settingsCache.js'
import { harness, noopRunner, until } from './appServerDaemonTestHarness.js'

let saved: ReturnType<typeof getSessionSettingsCache>
beforeEach(() => {
  saved = getSessionSettingsCache()
  setSessionSettingsCache({ settings: {}, errors: [] })
})
afterEach(() => {
  if (saved) setSessionSettingsCache(saved)
  else resetSettingsCache()
})

describe('daemon integration delegation policy', () => {
  it('confirms effective policy per thread before integration bootstrap, without changing settings or env', async () => {
    const policies = new Map<string, AppServerV1.IntegrationDelegationPolicy>()
    const seeded: string[] = []
    const envBefore = { ...process.env }
    const h = harness(noopRunner, {
      onSetIntegrationDelegationPolicy: (threadId, policy) => { policies.set(threadId, policy) },
      onSeedHistory: (threadId) => {
        expect(policies.has(threadId)).toBe(true)
        seeded.push(threadId)
      },
    })
    try {
      h.ch.push({ id: 1, method: 'initialize', params: {} })
      h.ch.push({ id: 2, method: 'thread/start', params: { threadId: 'off', cwd: '/repo', integrationSubsessionDelegation: false } })
      h.ch.push({ id: 3, method: 'thread/start', params: { threadId: 'default', cwd: '/repo' } })
      await until(() => !!h.resultFor(3))
      expect(h.resultFor(1)?.result.capabilities).toContain('integration-delegation-policy-v1')
      expect(h.resultFor(2)?.result.integrationDelegationPolicy).toEqual({ policyVersion: 1, requested: false, effective: false, source: 'session_policy' })
      expect(h.resultFor(3)?.result.integrationDelegationPolicy).toEqual({ policyVersion: 1, effective: true, source: 'default' })
      expect(seeded).toEqual(['off', 'default'])
      expect(getSessionSettingsCache()?.settings).toEqual({})
      expect(process.env).toEqual(envBefore)
    } finally { h.ch.close(); await h.done }
  })

  it('returns the kernel restriction instead of echoing requested=true', async () => {
    setSessionSettingsCache({ settings: { integrationSubsessionDelegation: false }, errors: [] })
    const h = harness(noopRunner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/repo', integrationSubsessionDelegation: true } })
      await until(() => !!h.resultFor(1))
      expect(h.resultFor(1)?.result.integrationDelegationPolicy).toEqual({ policyVersion: 1, requested: true, effective: false, source: 'kernel_setting' })
    } finally { h.ch.close(); await h.done }
  })

  it.each(['false', 0, null])('rejects malformed requested policy %s before creating a thread', async requested => {
    const h = harness(noopRunner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/repo', integrationSubsessionDelegation: requested } })
      await until(() => !!h.errorFor(1) || !!h.resultFor(1))
      expect(h.errorFor(1)?.error.code).toBe('invalid_params')
      h.ch.push({ id: 2, method: 'thread/list', params: {} })
      await until(() => !!h.resultFor(2))
      expect(h.resultFor(2)?.result.threads).toEqual([])
    } finally { h.ch.close(); await h.done }
  })
})
