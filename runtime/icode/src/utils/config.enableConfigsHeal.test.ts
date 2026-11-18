import { afterAll, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { _resetConfigReadingAllowedForTesting, enableConfigs } from './config.js'
import { getGlobalClaudeFile } from './env.js'
import { ConfigParseError } from './errors.js'

/**
 * 守护 2026-07-03 spec C（docs/specs/2026-07-03-daemon-init-robustness-design.md）：
 * 启动期全局配置损坏时，非交互宿主（daemon / print / SDK）经 enableConfigs({ healOnInvalid: true })
 * 走"备份 + 缺省"自愈而不是 exit 1；不传开关维持抛 ConfigParseError（交互 TUI 对话框语义不变）。
 */

const savedConfigDir = process.env.LOOM_CONFIG_DIR
const dir = mkdtempSync(join(tmpdir(), 'loom-config-heal-'))

const clearGlobalFileMemo = (): void => {
  getGlobalClaudeFile.cache?.clear?.()
}

beforeEach(() => {
  process.env.LOOM_CONFIG_DIR = dir
  clearGlobalFileMemo()
  _resetConfigReadingAllowedForTesting()
  writeFileSync(join(dir, '.loom.json'), '{ definitely not json', 'utf8')
})

afterAll(() => {
  if (savedConfigDir === undefined) {
    delete process.env.LOOM_CONFIG_DIR
  } else {
    process.env.LOOM_CONFIG_DIR = savedConfigDir
  }
  clearGlobalFileMemo()
  _resetConfigReadingAllowedForTesting()
  rmSync(dir, { recursive: true, force: true })
})

describe('enableConfigs 启动期损坏配置', () => {
  it('默认（交互路径）维持抛 ConfigParseError', () => {
    expect(() => enableConfigs()).toThrow(ConfigParseError)
  })

  it('healOnInvalid: true 时不抛，备份损坏文件后以缺省继续', () => {
    expect(() => enableConfigs({ healOnInvalid: true })).not.toThrow()

    const backupDir = join(dir, 'backups')
    expect(existsSync(backupDir)).toBe(true)
    const backups = readdirSync(backupDir).filter((f) => f.includes('.corrupted.'))
    expect(backups.length).toBeGreaterThan(0)
  })
})
