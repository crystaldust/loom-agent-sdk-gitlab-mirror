import { describe, expect, it } from 'bun:test'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'

ensureBootstrapMacro()

let remoteTitle: string | undefined
let firstPatchStartedResolve: (() => void) | undefined
let releaseFirstPatch: (() => void) | undefined

const firstPatchStarted = new Promise<void>(resolve => {
  firstPatchStartedResolve = resolve
})
const firstPatchGate = new Promise<void>(resolve => {
  releaseFirstPatch = resolve
})

const axios = (await import('axios')).default
const { getGlobalConfig, saveGlobalConfig } = await import('../utils/config.js')
const { updateBridgeSessionTitle } = await import('./createSession.js')

describe('bridge session title update', () => {
  it('同一 session 的连续标题更新按调用顺序提交，最新标题最终胜出', async () => {
    remoteTitle = undefined
    const previousOauthAccount = getGlobalConfig().oauthAccount
    saveGlobalConfig(current => ({
      ...current,
      oauthAccount: {
        accountUuid: 'test-account',
        emailAddress: 'test@example.com',
        organizationUuid: 'test-org',
      },
    }))
    const originalPatch = axios.patch
    axios.patch = (async (_url: string, body: { title: string }) => {
      if (body.title === '旧标题') {
        firstPatchStartedResolve?.()
        await firstPatchGate
      }
      remoteTitle = body.title
      return {
        status: 200,
        data: {},
        statusText: 'OK',
        headers: {},
        config: {},
      }
    }) as typeof axios.patch

    try {
      const options = {
        baseUrl: 'https://bridge.test',
        getAccessToken: () => 'test-access-token',
      }
      const first = updateBridgeSessionTitle(
        'cse_ordered_title',
        '旧标题',
        options,
      )
      await firstPatchStarted

      const second = updateBridgeSessionTitle(
        'cse_ordered_title',
        '新标题',
        options,
      )
      setTimeout(() => releaseFirstPatch?.(), 0)

      await Promise.all([first, second])

      expect(remoteTitle).toBe('新标题')
    } finally {
      axios.patch = originalPatch
      saveGlobalConfig(current => ({
        ...current,
        oauthAccount: previousOauthAccount,
      }))
    }
  })
})
