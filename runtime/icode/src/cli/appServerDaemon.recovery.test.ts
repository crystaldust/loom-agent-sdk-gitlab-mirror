import { describe, expect, it } from 'bun:test'
import { harness, noopRunner, until } from './appServerDaemonTestHarness.js'

describe('app-server native thread recovery dispatch', () => {
  it('restores before applying explicit limits and does not seed history twice', async () => {
    const calls: unknown[] = []
    const h = harness(noopRunner, {
      onSetRecoveryFile: (id, file) => { calls.push(['restore', id, file]); return true },
      onSetMaxTurns: (id, max) => { calls.push(['limit', id, max]) },
      onSeedHistory: (id, messages) => { calls.push(['seed', id, messages]) },
    })
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: {
        cwd: '/tmp', threadId: 'restored', recoveryFile: '/tmp/context.json', maxTurns: 0,
        initialMessages: [{ role: 'user', text: 'already in the checkpoint' }],
      } })
      await until(() => !!h.resultFor(1))
      expect(calls).toEqual([
        ['restore', 'restored', '/tmp/context.json'], ['limit', 'restored', 0], ['seed', 'restored', []],
      ])
    } finally { h.ch.close(); await h.done }
  })

  it('rejects an invalid checkpoint and rolls back the thread so restoration can be retried', async () => {
    let corrupt = true
    const h = harness(noopRunner, {
      onSetRecoveryFile: () => { if (corrupt) throw new Error('Invalid thread recovery field messages'); return true },
    })
    try {
      const params = { cwd: '/tmp', threadId: 'retry-restore', recoveryFile: '/tmp/context.json' }
      h.ch.push({ id: 1, method: 'thread/start', params })
      await until(() => !!h.errorFor(1))
      expect(h.errorFor(1)?.error.message).toContain('Invalid thread recovery field messages')
      h.ch.push({ id: 2, method: 'thread/list', params: {} })
      await until(() => !!h.resultFor(2))
      expect(h.resultFor(2)?.result.threads).toEqual([])
      corrupt = false
      h.ch.push({ id: 3, method: 'thread/start', params })
      await until(() => !!h.resultFor(3))
      expect(h.resultFor(3)?.result.threadId).toBe('retry-restore')
    } finally { h.ch.close(); await h.done }
  })

  it('propagates restored metadata and session_recovery_failed error code cleanly', async () => {
    const h = harness(noopRunner, {
      onSetRecoveryFile: (_id, file) => {
        if (file.includes('corrupt')) {
          throw Object.assign(new Error('Invalid recovery archive'), { code: 'session_recovery_failed' })
        }
        return { restored: true, restoredMessageCount: 0 }
      },
    })
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/tmp', threadId: 'ok-empty', recoveryFile: '/tmp/empty.json' } })
      await until(() => !!h.resultFor(1))
      expect(h.resultFor(1)?.result).toMatchObject({ threadId: 'ok-empty', restored: true, restoredMessageCount: 0 })

      h.ch.push({ id: 2, method: 'thread/start', params: { cwd: '/tmp', threadId: 'bad', recoveryFile: '/tmp/corrupt.json' } })
      await until(() => !!h.errorFor(2))
      expect(h.errorFor(2)?.error.code).toBe('session_recovery_failed')
    } finally { h.ch.close(); await h.done }
  })

  it('rejects an empty recoveryFile at the protocol boundary', async () => {
    const h = harness(noopRunner)
    try {
      h.ch.push({ id: 1, method: 'thread/start', params: { cwd: '/tmp', recoveryFile: '' } })
      await until(() => !!h.errorFor(1))
      expect(h.errorFor(1)?.error.code).toBe('invalid_params')
    } finally { h.ch.close(); await h.done }
  })
})
