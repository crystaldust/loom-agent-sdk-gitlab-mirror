import { describe, expect, it } from 'bun:test'
import { SettingsSchema } from './types.js'

describe('integrationSubsessionDelegation settings', () => {
  it('兼容旧配置，并保留显式开启和关闭', () => {
    expect(SettingsSchema().parse({})).not.toHaveProperty('integrationSubsessionDelegation')
    for (const value of [true, false]) {
      expect(SettingsSchema().parse({ integrationSubsessionDelegation: value, futureSetting: 1 }))
        .toMatchObject({ integrationSubsessionDelegation: value, futureSetting: 1 })
    }
  })

  it('拒绝非 boolean，避免字符串 false 被当成开启', () => {
    for (const value of ['false', 0, null, {}]) {
      expect(SettingsSchema().safeParse({ integrationSubsessionDelegation: value }).success).toBe(false)
    }
  })
})
