import { describe, expect, it, mock } from 'bun:test'
import { randomUUID } from 'crypto'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  resetStateForTests,
  switchSession,
} from '../../bootstrap/state.js'
import type { SessionId } from '../../bootstrap/state.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import type { ToolUseContext } from '../../Tool.js'
import {
  getCurrentSessionTitle,
  resetProjectForTesting,
} from '../../utils/sessionStorage.js'

ensureBootstrapMacro()

const bridgeUpdates: Array<{ sessionId: string; title: string }> = []

mock.module('../../bridge/createSession.js', () => ({
  updateBridgeSessionTitle: async (sessionId: string, title: string) => {
    bridgeUpdates.push({ sessionId, title })
    throw new Error('bridge unavailable')
  },
}))

const { call } = await import('./rename.js')

describe('/rename bridge sync', () => {
  it('同步活动 bridge 标题且远端失败不影响本地重命名', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'loom-rename-bridge-'))
    const sessionId = randomUUID() as SessionId

    resetStateForTests()
    resetProjectForTesting()
    switchSession(sessionId, projectDir)
    bridgeUpdates.length = 0

    try {
      let completion: string | undefined
      await call(
        result => {
          completion = result
        },
        {
          getAppState: () => ({ replBridgeSessionId: 'cse_bridge_1' }),
        } as unknown as ToolUseContext & LocalJSXCommandContext,
        '远端排查',
      )
      await new Promise(resolve => setTimeout(resolve, 0))

      expect(bridgeUpdates).toEqual([
        { sessionId: 'cse_bridge_1', title: '远端排查' },
      ])
      expect(getCurrentSessionTitle(sessionId)).toBe('远端排查')
      expect(completion).toBe('Session renamed to: 远端排查')
    } finally {
      resetProjectForTesting()
      resetStateForTests()
      rmSync(projectDir, { recursive: true, force: true })
    }
  })
})
