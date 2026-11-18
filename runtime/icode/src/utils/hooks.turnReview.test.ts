import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearRegisteredHooks, registerHookCallbacks } from '../bootstrap/state.js'
import { openTurnReview } from '../services/turnReview/service.js'
import type { ToolUseContext } from '../Tool.js'
import { executePostToolUseFailureHooks, executePostToolHooks, executeStopFailureHooks } from './hooks.js'
import { createAssistantAPIErrorMessage } from './messages.js'

const roots: string[] = []
afterEach(() => {
  clearRegisteredHooks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

for (const hookEvent of ['PostToolUse', 'PostToolUseFailure'] as const) {
  test(`${hookEvent} external callback leaves read-only tool coverage partial`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'review-hook-'))
    roots.push(root)
    const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
    if (!opened.available) throw new Error(opened.reason)
    const service = opened.service
    try {
      service.beginTurn('t')
      await service.prepareExecution('t', 'read', 'readOnly')
      let called = false
      registerHookCallbacks({
        [hookEvent]: [{ matcher: 'FileRead', hooks: [{ type: 'callback', callback: async () => { called = true; return {} } }] }],
      })
      const context = {
        getAppState: () => ({ sessionHooks: new Map() }),
        updateAttributionState: () => {},
        turnReview: { service, turnId: 't' },
      } as unknown as ToolUseContext
      const results = hookEvent === 'PostToolUse'
        ? executePostToolHooks('FileRead', 'read', {}, 'ok', context)
        : executePostToolUseFailureHooks('FileRead', 'read', {}, 'failure', context)
      for await (const _ of results) { /* consume hook */ }
      await service.finishExecution('t', 'read', hookEvent === 'PostToolUse' ? 'completed' : 'failed')
      await service.finishTurn('t', hookEvent === 'PostToolUse' ? 'completed' : 'failed')
      expect(called).toBe(true)
      expect(service.readTurn('t')!.snapshot.trackingCoverage).toBe('partial')
      expect(service.readTurn('t')!.snapshot.reasons).toContain('untracked_hook')
    } finally {
      await service.dispose()
    }
  })
}

test('unrelated and internal failure hooks do not add a workspace coverage gap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-hook-'))
  roots.push(root)
  const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (!opened.available) throw new Error(opened.reason)
  const service = opened.service
  try {
    service.beginTurn('t')
    await service.prepareExecution('t', 'read', 'readOnly')
    let unrelatedCalled = false
    let internalCalled = false
    registerHookCallbacks({
      PostToolUseFailure: [
        { matcher: 'Bash', hooks: [{ type: 'callback', callback: async () => { unrelatedCalled = true; return {} } }] },
        { matcher: 'FileRead', hooks: [{ type: 'callback', internal: true, callback: async () => { internalCalled = true; return {} } }] },
      ],
    })
    const context = {
      getAppState: () => ({ sessionHooks: new Map() }),
      updateAttributionState: () => {},
      turnReview: { service, turnId: 't' },
    } as unknown as ToolUseContext
    for await (const _ of executePostToolUseFailureHooks('FileRead', 'read', {}, 'failure', context)) { /* consume hook */ }
    await service.finishExecution('t', 'read', 'failed')
    await service.finishTurn('t', 'failed')
    expect(unrelatedCalled).toBe(false)
    expect(internalCalled).toBe(true)
    expect(service.readTurn('t')!.snapshot.trackingCoverage).toBe('complete')
  } finally {
    await service.dispose()
  }
})

test.each([false, true])('StopFailure writes keep the originating empty turn partial, delayed: %s', async delayed => {
  const root = mkdtempSync(join(tmpdir(), 'review-stop-failure-'))
  roots.push(root)
  const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (!opened.available) throw new Error(opened.reason)
  const service = opened.service
  let resume!: () => void
  const readyToWrite = new Promise<void>(resolve => { resume = resolve })
  let pending: Promise<void> | undefined
  try {
    service.beginTurn('t')
    registerHookCallbacks({
      StopFailure: [{ matcher: 'authentication_failed', hooks: [{ type: 'callback', callback: async () => {
        if (delayed) await readyToWrite
        writeFileSync(join(root, 'hook-output.txt'), 'external hook write')
        return {}
      } }] }],
    })
    const context = {
      getAppState: () => ({ sessionHooks: new Map() }),
      turnReview: { service, turnId: 't' },
    } as unknown as ToolUseContext
    pending = executeStopFailureHooks(createAssistantAPIErrorMessage({ content: 'Authentication failed', error: 'authentication_failed' }), context)
    if (!delayed) await pending
    await service.finishTurn('t', 'failed')
    service.beginTurn('next')
    resume()
    await pending
    await service.flush()
    expect(readFileSync(join(root, 'hook-output.txt'), 'utf8')).toBe('external hook write')
    expect(service.readTurn('t')!.snapshot).toMatchObject({ status: 'ready', trackingCoverage: 'partial', confirmedFileCount: 0 })
    expect(service.readTurn('t')!.snapshot.reasons).toContain('untracked_hook')
    expect(service.readTurn('next')!.snapshot).toMatchObject({ trackingCoverage: 'complete', confirmedFileCount: 0, reasons: [] })
  } finally {
    resume()
    await pending
    await service.dispose()
  }
})

test('unmatched and internal StopFailure hooks preserve complete empty coverage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-stop-failure-noop-'))
  roots.push(root)
  const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (!opened.available) throw new Error(opened.reason)
  const service = opened.service
  try {
    service.beginTurn('t')
    let unrelatedCalled = false
    let internalCalled = false
    registerHookCallbacks({
      StopFailure: [
        { matcher: 'rate_limit', hooks: [{ type: 'callback', callback: async () => { unrelatedCalled = true; return {} } }] },
        { matcher: 'authentication_failed', hooks: [{ type: 'callback', internal: true, callback: async () => { internalCalled = true; return {} } }] },
      ],
    })
    const context = {
      getAppState: () => ({ sessionHooks: new Map() }),
      turnReview: { service, turnId: 't' },
    } as unknown as ToolUseContext
    await executeStopFailureHooks(createAssistantAPIErrorMessage({ content: 'Authentication failed', error: 'authentication_failed' }), context)
    await service.finishTurn('t', 'failed')
    expect(unrelatedCalled).toBe(false)
    expect(internalCalled).toBe(true)
    expect(service.readTurn('t')!.snapshot).toMatchObject({ status: 'ready', trackingCoverage: 'complete', confirmedFileCount: 0, reasons: [] })
  } finally {
    await service.dispose()
  }
})
