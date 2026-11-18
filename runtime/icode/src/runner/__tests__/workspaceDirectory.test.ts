import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectDirectory, isWithinCanonicalDirectory } from '../workspaceDirectory.js'

describe('remote directory workspaces', () => {
  let root: string
  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-directory-'))) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  it('preserves distinct canonical case when excluding Windows managed directories', () => {
    expect(isWithinCanonicalDirectory('C:\\work\\Runner', 'C:\\work\\Runner\\tasks', 'win32')).toBe(true)
    expect(isWithinCanonicalDirectory('C:\\work\\Runner', 'C:\\work\\runner\\project', 'win32')).toBe(false)
    expect(isWithinCanonicalDirectory('C:\\work\\Runner', 'C:\\work\\Runner-other', 'win32')).toBe(false)
    expect(isWithinCanonicalDirectory('C:\\', 'C:\\work', 'win32')).toBe(true)
  })

  it('uses a non-Git directory in place without creating repository or task files', async () => {
    const cwd = join(root, '用户目录 with spaces')
    mkdirSync(cwd)
    writeFileSync(join(cwd, 'sentinel'), 'keep')
    const result = await inspectDirectory(cwd, { managedRoot: join(root, 'runner'), gitCommand: 'loom-missing-git-test' })
    expect(result.remoteCwd).toBe(cwd)
    expect(result.git.kind).toBe('executable-missing')
    expect(result.readable).toBe(true)
    if (process.platform === 'win32') {
      expect(result.platform).toBe('win32')
      expect(result).toHaveProperty('sid')
      expect(result).not.toHaveProperty('uid')
    } else {
      expect(result).toHaveProperty('uid', process.getuid?.())
    }
    expect(readFileSync(join(cwd, 'sentinel'), 'utf8')).toBe('keep')
  })

  it('rejects paths belonging to another operating system before interpreting them', async () => {
    const invalid = process.platform === 'win32'
      ? ['/tmp/project', '/C:/project', 'C:project', '\\\\server\\share', '\\\\?\\C:\\project']
      : ['C:\\project', 'C:/project', '\\\\server\\share']
    for (const path of invalid) {
      await expect(inspectDirectory(path, { managedRoot: join(root, 'runner') })).rejects.toThrow('absolute')
    }
  })

  it('resolves symlinks and rejects missing paths, files and Runner-managed directories', async () => {
    const cwd = join(root, 'project')
    mkdirSync(cwd)
    symlinkSync(cwd, join(root, 'alias'))
    expect((await inspectDirectory(join(root, 'alias'), { managedRoot: join(root, 'runner') })).remoteCwd).toBe(cwd)
    await expect(inspectDirectory(join(root, 'missing'), { managedRoot: join(root, 'runner') })).rejects.toThrow()
    writeFileSync(join(root, 'file'), 'original')
    await expect(inspectDirectory(join(root, 'file'), { managedRoot: join(root, 'runner') })).rejects.toThrow('directory')
    mkdirSync(join(root, 'runner', 'tasks'), { recursive: true })
    await expect(inspectDirectory(join(root, 'runner', 'tasks'), { managedRoot: join(root, 'runner') })).rejects.toThrow('managed')
    await expect(inspectDirectory('relative', { managedRoot: join(root, 'runner') })).rejects.toThrow('absolute')
  })
})
