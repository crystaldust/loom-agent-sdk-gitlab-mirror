import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, sep } from 'path'
import {
  isMemoryFilePath,
  processMemoryFileWithLegacyFallback,
} from '../claudemd.js'

describe('isMemoryFilePath', () => {
  it('accepts LOOM.md and LOOM.local.md', () => {
    expect(isMemoryFilePath(`/repo${sep}LOOM.md`)).toBe(true)
    expect(isMemoryFilePath(`/repo${sep}LOOM.local.md`)).toBe(true)
  })

  it('still accepts legacy CLAUDE.md and CLAUDE.local.md', () => {
    expect(isMemoryFilePath(`/repo${sep}CLAUDE.md`)).toBe(true)
    expect(isMemoryFilePath(`/repo${sep}CLAUDE.local.md`)).toBe(true)
  })

  it('rejects unrelated markdown files', () => {
    expect(isMemoryFilePath(`/repo${sep}README.md`)).toBe(false)
    expect(isMemoryFilePath(`/repo${sep}AGENTS.md`)).toBe(false)
  })
})

describe('processMemoryFileWithLegacyFallback (spec 3.1: per-dir LOOM.md wins)', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'loom-md-discovery-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  async function load(): Promise<string[]> {
    const files = await processMemoryFileWithLegacyFallback(
      dir,
      'LOOM.md',
      'CLAUDE.md',
      'Project',
      new Set<string>(),
      false,
    )
    return files.map(f => f.path)
  }

  it('loads nothing when neither file exists', async () => {
    expect(await load()).toEqual([])
  })

  it('loads legacy CLAUDE.md when only it exists', async () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# legacy content')
    expect(await load()).toEqual([join(dir, 'CLAUDE.md')])
  })

  it('loads LOOM.md when only it exists', async () => {
    writeFileSync(join(dir, 'LOOM.md'), '# loom content')
    expect(await load()).toEqual([join(dir, 'LOOM.md')])
  })

  it('falls back to populated CLAUDE.md when LOOM.md exists but is empty', async () => {
    writeFileSync(join(dir, 'LOOM.md'), '')
    writeFileSync(join(dir, 'CLAUDE.md'), '# legacy content')
    expect(await load()).toEqual([join(dir, 'CLAUDE.md')])
  })

  it('loads ONLY LOOM.md when both exist (never double-injected)', async () => {
    writeFileSync(join(dir, 'LOOM.md'), '# loom content')
    writeFileSync(join(dir, 'CLAUDE.md'), '# legacy content')
    expect(await load()).toEqual([join(dir, 'LOOM.md')])
  })

  it('does NOT fall back to legacy when LOOM.md was already processed by an earlier pass', async () => {
    writeFileSync(join(dir, 'LOOM.md'), '# loom content')
    writeFileSync(join(dir, 'CLAUDE.md'), '# legacy content')
    const processedPaths = new Set<string>()
    const first = await processMemoryFileWithLegacyFallback(
      dir,
      'LOOM.md',
      'CLAUDE.md',
      'Project',
      processedPaths,
      false,
    )
    expect(first.map(f => f.path)).toEqual([join(dir, 'LOOM.md')])
    // 嵌套目录二次扫描复用同一 processedPaths：primary 已注入返回 []，
    // 不得把"已处理"误判为"无内容"而降级注入 legacy（双载回归守护）
    const second = await processMemoryFileWithLegacyFallback(
      dir,
      'LOOM.md',
      'CLAUDE.md',
      'Project',
      processedPaths,
      false,
    )
    expect(second).toEqual([])
  })
})
