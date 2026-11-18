import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { join } from 'path'
import { getRelativeSettingsFilePathForSource } from './settings.js'

describe('getRelativeSettingsFilePathForSource with LOOM_PROJECT_CONFIG_DIRNAME', () => {
  let originalEnv: string | undefined
  beforeEach(() => {
    originalEnv = process.env.LOOM_PROJECT_CONFIG_DIRNAME
    delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  })
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
    else process.env.LOOM_PROJECT_CONFIG_DIRNAME = originalEnv
  })

  it('returns .claude paths by default', () => {
    expect(getRelativeSettingsFilePathForSource('projectSettings')).toBe(
      join('.loom', 'settings.json'),
    )
    expect(getRelativeSettingsFilePathForSource('localSettings')).toBe(
      join('.loom', 'settings.local.json'),
    )
  })

  it('returns .loom paths when env set', () => {
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
    expect(getRelativeSettingsFilePathForSource('projectSettings')).toBe(
      join('.loom', 'settings.json'),
    )
    expect(getRelativeSettingsFilePathForSource('localSettings')).toBe(
      join('.loom', 'settings.local.json'),
    )
  })
})
