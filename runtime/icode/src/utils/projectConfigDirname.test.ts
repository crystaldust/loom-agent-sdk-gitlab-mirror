import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { getProjectConfigDirname } from './projectConfigDirname.js'

describe('getProjectConfigDirname', () => {
  let originalEnv: string | undefined
  beforeEach(() => {
    originalEnv = process.env.LOOM_PROJECT_CONFIG_DIRNAME
    delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  })
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
    else process.env.LOOM_PROJECT_CONFIG_DIRNAME = originalEnv
  })

  it('returns .claude by default', () => {
    expect(getProjectConfigDirname()).toBe('.loom')
  })

  it('returns env value when set', () => {
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
    expect(getProjectConfigDirname()).toBe('.loom')
  })

  it('falls back to .claude when env is empty string', () => {
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = ''
    expect(getProjectConfigDirname()).toBe('.loom')
  })
})
