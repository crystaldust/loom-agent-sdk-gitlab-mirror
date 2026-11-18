import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  LEGACY_LOCAL_MEMORY_FILE,
  LEGACY_MEMORY_FILE,
  LOOM_LOCAL_MEMORY_FILE,
  LOOM_MEMORY_FILE,
  resolveLocalMemoryFilePath,
  resolveMemoryFilePath,
} from '../memoryFileNames.js'

describe('resolveMemoryFilePath (spec 3.2: existing first, new files use LOOM.md)', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'loom-md-test-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns LOOM.md when neither file exists (new-file default)', () => {
    expect(resolveMemoryFilePath(dir)).toBe(join(dir, LOOM_MEMORY_FILE))
  })

  it('returns legacy CLAUDE.md when only it exists', () => {
    writeFileSync(join(dir, LEGACY_MEMORY_FILE), '# legacy')
    expect(resolveMemoryFilePath(dir)).toBe(join(dir, LEGACY_MEMORY_FILE))
  })

  it('returns LOOM.md when only it exists', () => {
    writeFileSync(join(dir, LOOM_MEMORY_FILE), '# loom')
    expect(resolveMemoryFilePath(dir)).toBe(join(dir, LOOM_MEMORY_FILE))
  })

  it('prefers LOOM.md when both exist', () => {
    writeFileSync(join(dir, LOOM_MEMORY_FILE), '# loom')
    writeFileSync(join(dir, LEGACY_MEMORY_FILE), '# legacy')
    expect(resolveMemoryFilePath(dir)).toBe(join(dir, LOOM_MEMORY_FILE))
  })

  it('a directory named LOOM.md never wins resolution (regular-file semantics)', () => {
    mkdirSync(join(dir, LOOM_MEMORY_FILE))
    writeFileSync(join(dir, LEGACY_MEMORY_FILE), '# legacy')
    expect(resolveMemoryFilePath(dir)).toBe(join(dir, LEGACY_MEMORY_FILE))
  })

  it('local variant follows the same semantics', () => {
    expect(resolveLocalMemoryFilePath(dir)).toBe(
      join(dir, LOOM_LOCAL_MEMORY_FILE),
    )
    writeFileSync(join(dir, LEGACY_LOCAL_MEMORY_FILE), '# legacy local')
    expect(resolveLocalMemoryFilePath(dir)).toBe(
      join(dir, LEGACY_LOCAL_MEMORY_FILE),
    )
    writeFileSync(join(dir, LOOM_LOCAL_MEMORY_FILE), '# loom local')
    expect(resolveLocalMemoryFilePath(dir)).toBe(
      join(dir, LOOM_LOCAL_MEMORY_FILE),
    )
  })
})
