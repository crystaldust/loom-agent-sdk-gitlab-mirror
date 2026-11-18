import { expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as debug from '../../utils/debug.js'
import { openTurnReview } from './service.js'
import { TurnReviewStore } from './store.js'

test.each(['publication', 'retention', 'subscriber'] as const)('diagnostic failure during %s preserves the queue and its next turn', async failure => {
  const root = mkdtempSync(join(tmpdir(), 'review-diagnostics-'))
  const opened = openTurnReview({ sessionId: 's', cwd: root, configDir: root })
  if (opened.available === false) throw new Error(opened.reason)
  const service = opened.service
  const faults: Array<{ mockRestore(): void }> = []
  let unsubscribe = () => {}
  try {
    service.beginTurn('first'); await service.flush()
    faults.push(spyOn(debug, 'logForDebugging').mockImplementation(() => { throw new Error('debug disk full') }))
    if (failure === 'publication') faults.push(spyOn(TurnReviewStore.prototype, 'commit').mockImplementationOnce(() => { throw new Error('manifest disk full') }))
    if (failure === 'retention') faults.push(spyOn(TurnReviewStore.prototype, 'freeze').mockImplementationOnce(() => { throw new Error('history disk full') }))
    if (failure === 'subscriber') unsubscribe = service.subscribe(() => { throw new Error('observer failed') })
    const firstError = await service.finishTurn('first', 'completed').then(() => undefined, error => String(error))
    for (const fault of faults.splice(0)) fault.mockRestore()
    unsubscribe()
    service.beginTurn('next')
    const nextError = await service.finishTurn('next', 'completed').then(() => undefined, error => String(error))
    expect({ firstError, nextError }).toEqual({ firstError: undefined, nextError: undefined })
    expect(service.readTurn('next')!.snapshot.status).toBe('ready')
    expect(service.readTurn('first')!.snapshot.status).toBe(failure === 'publication' ? 'error' : 'ready')
  } finally {
    for (const fault of faults) fault.mockRestore()
    unsubscribe(); await service.dispose().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
})
