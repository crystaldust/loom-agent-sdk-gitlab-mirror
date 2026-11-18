import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getGlobalConfig } from '../utils/config.js'
import { getGlobalClaudeFile } from '../utils/env.js'
import { resetProToOpusDefault } from './resetProToOpusDefault.js'

/**
 * LOOM PATCH 守护（2026-07-11，pipeline 4260 根因）：
 * auth.ts 的 CI / NODE_ENV=test 分支在无 LOOM_API_API_KEY / OAuth token 时，
 * getAnthropicApiKeyWithSource 直接 throw；resetProToOpusDefault 经 isProSubscriber
 * 踩中它。该迁移跑在启动关键路径（main.tsx runMigrations），异常会被顶层
 * unhandledRejection 兜底吞掉 → 进程静默僵死（CI 里 spawnSync 只能等 job timeout）。
 * 修复：订阅状态判定不了按非 Pro 保守处理，迁移不得抛错。
 */

const savedEnv: Record<string, string | undefined> = {}
const AUTH_ENV_KEYS = [
  'LOOM_API_API_KEY',
  'LOOM_API_AUTH_TOKEN',
  'LOOM_OAUTH_TOKEN',
  'LOOM_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'LOOM_API_KEY_FILE_DESCRIPTOR',
  'LOOM_CONFIG_DIR',
] as const

const dir = mkdtempSync(join(tmpdir(), 'loom-reset-pro-opus-'))

beforeEach(() => {
  for (const key of AUTH_ENV_KEYS) {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  process.env.LOOM_CONFIG_DIR = dir
  getGlobalClaudeFile.cache?.clear?.()
})

afterAll(() => {
  for (const key of AUTH_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  getGlobalClaudeFile.cache?.clear?.()
  rmSync(dir, { recursive: true, force: true })
})

describe('resetProToOpusDefault（无 auth env 的 CI/test 环境）', () => {
  it('不抛错，并按非 Pro 路径标记迁移完成', () => {
    // NODE_ENV=test 与 CI=true 走 auth.ts 同一强制 env 认证分支——bun test 天然命中前提
    expect(process.env.NODE_ENV).toBe('test')

    expect(() => resetProToOpusDefault()).not.toThrow()
    expect(getGlobalConfig().opusProMigrationComplete).toBe(true)
  })

  it('已完成标记时幂等直接返回，不再触碰 auth', () => {
    expect(() => resetProToOpusDefault()).not.toThrow()
    expect(() => resetProToOpusDefault()).not.toThrow()
  })
})
