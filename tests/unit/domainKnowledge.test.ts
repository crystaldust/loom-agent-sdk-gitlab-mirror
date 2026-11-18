import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MAX_ENTRY_BYTES,
  scanAndPrepareDomainKnowledge,
} from '../../runtime/icode/src/cli/domainKnowledge.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('scanAndPrepareDomainKnowledge', () => {
  it('returns error when directory does not exist', () => {
    const res = scanAndPrepareDomainKnowledge('/tmp/non-existent-domain-knowledge-dir-xyz')
    expect(res.status).toBe('error')
    expect(res.errorMessage).toContain('domain_knowledge_unavailable')
  })

  it('returns empty status when directory contains no markdown files', () => {
    const dir = makeTempDir('dk-empty-')
    writeFileSync(join(dir, 'notes.txt'), 'ignored')
    const res = scanAndPrepareDomainKnowledge(dir)
    expect(res.status).toBe('empty')
    expect(res.totalMarkdownFiles).toBe(0)
    expect(res.entryFiles).toEqual([])
  })

  it('prioritizes README.md, truncates entry at 8KiB, and skips symlinks escaping root', () => {
    const dir = makeTempDir('dk-valid-')
    const outsideDir = makeTempDir('dk-outside-')
    const secretFile = join(outsideDir, 'secret.md')
    writeFileSync(secretFile, '# SECRET OUTSIDE')

    const largeReadme = '# Domain Spec\n' + 'A'.repeat(MAX_ENTRY_BYTES + 1024)
    writeFileSync(join(dir, 'README.md'), largeReadme)
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'sub', 'protocol.md'), '# Protocol\nDetails')
    symlinkSync(secretFile, join(dir, 'escape.md'))

    const res = scanAndPrepareDomainKnowledge(dir)
    expect(res.status).toBe('loaded')
    expect(res.totalMarkdownFiles).toBe(2)
    expect(res.truncated).toBe(true)
    expect(res.entryFiles.length).toBe(1)
    expect(res.entryFiles[0]).toMatch(/README\.md$/)
    expect(res.contextBlock).toContain('sub/protocol.md')
    expect(res.contextBlock).not.toContain('escape.md')
    expect(res.contextBlock).not.toContain('SECRET OUTSIDE')
  })

  it('fails closed if the configured directory symlink changes after session creation', () => {
    const container = makeTempDir('dk-root-swap-')
    const first = join(container, 'first')
    const second = join(container, 'second')
    mkdirSync(first)
    mkdirSync(second)
    writeFileSync(join(first, 'README.md'), 'INITIAL_REFERENCE')
    writeFileSync(join(second, 'README.md'), 'PRIVATE_REPLACEMENT')
    const link = join(container, 'docs')
    symlinkSync(first, link)
    const expectedRoot = realpathSync(link)
    unlinkSync(link)
    symlinkSync(second, link)
    const result = scanAndPrepareDomainKnowledge(link, expectedRoot)
    expect(result.status).toBe('error')
    expect(result.errorMessage).toContain('changed its real path')
    expect(result.contextBlock).toBeUndefined()
  })

  it.skipIf(process.getuid?.() === 0)('reports an unreadable entry as an error instead of claiming it loaded', () => {
    const dir = makeTempDir('dk-unreadable-entry-')
    const entry = join(dir, 'README.md')
    writeFileSync(entry, '# Unavailable entry')
    chmodSync(entry, 0)
    try {
      const result = scanAndPrepareDomainKnowledge(dir)
      expect(result.status).toBe('error')
      expect(result.entryFiles).toEqual([])
      expect(result.errorMessage).toContain('Cannot read entry document')
    } finally {
      chmodSync(entry, 0o600)
    }
  })
})
