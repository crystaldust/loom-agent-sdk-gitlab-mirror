import { describe, expect, it } from 'bun:test'
import { AppServerV1 } from '@loom/host-protocol'
import type { RunnerDaemonAdapter } from '../daemonSupervisor.js'
import { requireIntegrationDelegationPolicy, startDelegationThread } from '../delegationPolicy.js'

function fixture(start: () => Promise<unknown>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const daemon: RunnerDaemonAdapter = {
    ensureStarted: async () => {},
    getCapabilities: async () => ['integration-delegation-policy-v1'],
    request: async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
      calls.push({ method, params })
      return (method === AppServerV1.APP_SERVER_METHODS.threadStart ? await start() : { ok: true }) as T
    },
    onEvent: () => () => {}, onExit: () => () => {}, close: async () => {},
  }
  return { daemon, calls }
}

const params = { cwd: '/fixture', threadId: 'requested-thread', integrationSubsessionDelegation: false }
const invalidPolicy = { policyVersion: 1, requested: false, effective: true, source: 'session_policy' }

describe('shared daemon thread-start cleanup ownership', () => {
  it.each([false, true])('requires a new daemon for explicit policy %s before sending thread/start', async requested => {
    const f = fixture(async () => ({ threadId: params.threadId }))
    f.daemon.getCapabilities = async () => []
    await expect(startDelegationThread(f.daemon, { ...params, integrationSubsessionDelegation: requested })).rejects.toThrow('upgrade')
    expect(f.calls).toEqual([])
  })
  it('keeps missing policy compatible with an old daemon', async () => {
    await expect(requireIntegrationDelegationPolicy(undefined, async () => false)).resolves.toBeUndefined()
    const f = fixture(async () => ({ threadId: params.threadId }))
    f.daemon.getCapabilities = async () => []
    expect(await startDelegationThread(f.daemon, { cwd: params.cwd, threadId: params.threadId })).toEqual({ threadId: params.threadId })
    expect(f.calls).toHaveLength(1)
  })
  it('requires ACK for explicit true and only cleans its matching creation', async () => {
    const f = fixture(async () => ({ threadId: params.threadId }))
    await expect(startDelegationThread(f.daemon, { ...params, integrationSubsessionDelegation: true })).rejects.toThrow('upgrade')
    expect(f.calls.map(call => call.method)).toEqual([AppServerV1.APP_SERVER_METHODS.threadStart, AppServerV1.APP_SERVER_METHODS.threadStop])
  })
  it('accepts true being tightened by the execution kernel', async () => {
    const response = { threadId: params.threadId, integrationDelegationPolicy: { policyVersion: 1, requested: true, effective: false, source: 'kernel_setting' } }
    const f = fixture(async () => response)
    expect(await startDelegationThread(f.daemon, { ...params, integrationSubsessionDelegation: true })).toEqual(response)
    expect(f.calls).toHaveLength(1)
  })
  it.each(['thread_exists: thread already exists', 'RPC thread/start timed out', 'transport disconnected'])('never stops a guessed ID after thread/start rejects: %s', async message => {
    const error = new Error(message)
    const f = fixture(async () => { throw error })
    await expect(startDelegationThread(f.daemon, params)).rejects.toBe(error)
    expect(f.calls.map(call => call.method)).toEqual([AppServerV1.APP_SERVER_METHODS.threadStart])
  })

  it('cleans only its confirmed matching thread when the successful ACK has a contradictory policy', async () => {
    const f = fixture(async () => ({ threadId: params.threadId, integrationDelegationPolicy: invalidPolicy }))
    await expect(startDelegationThread(f.daemon, params)).rejects.toThrow('policy')
    expect(f.calls).toEqual([
      { method: AppServerV1.APP_SERVER_METHODS.threadStart, params },
      { method: AppServerV1.APP_SERVER_METHODS.threadStop, params: { threadId: params.threadId } },
    ])
  })

  it.each([
    { threadId: 'other-thread', integrationDelegationPolicy: invalidPolicy },
    { threadId: 'other-thread', integrationDelegationPolicy: { ...invalidPolicy, effective: false } },
    { integrationDelegationPolicy: invalidPolicy },
    null,
  ])('never stops another thread or an unconfirmed thread for ACK %j', async response => {
    const f = fixture(async () => response)
    await expect(startDelegationThread(f.daemon, params)).rejects.toThrow()
    expect(f.calls.map(call => call.method)).toEqual([AppServerV1.APP_SERVER_METHODS.threadStart])
  })

  it('returns a valid matching ACK without sending cleanup', async () => {
    const response = { threadId: params.threadId, integrationDelegationPolicy: { ...invalidPolicy, effective: false } }
    const f = fixture(async () => response)
    expect(await startDelegationThread(f.daemon, params)).toEqual(response)
    expect(f.calls).toHaveLength(1)
  })
})
