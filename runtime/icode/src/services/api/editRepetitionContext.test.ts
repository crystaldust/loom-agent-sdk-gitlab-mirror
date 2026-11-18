import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { FileStateCache } from '../../utils/fileStateCache.js'
import { getFsImplementation } from '../../utils/fsOperations.js'
import { createEditFileContentResolver } from './editRepetitionContext.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'edit-context-'))
  directories.push(directory)
  const path = join(directory, 'fixture.ts')
  writeFileSync(path, 'const value = 1;')
  const cache = new FileStateCache(10, 1024 * 1024)
  const state = { content: 'const value = 1;', timestamp: Math.floor(statSync(path).mtimeMs), offset: undefined, limit: undefined }
  cache.set(path, state)
  return { path, cache, state, resolve: createEditFileContentResolver(cache) }
}

describe('authorized complete Edit file snapshots', () => {
  it('resolves normalized paths only from a current full cached read', () => {
    const { path, cache, state, resolve } = fixture()
    for (const offset of [undefined, 0, 1]) {
      cache.set(path, { ...state, offset })
      expect(resolve(path.replace('fixture.ts', './fixture.ts'))).toBe('const value = 1;')
    }
  })

  it('does not stat or read unknown/partial file content', () => {
    const { path, cache, state, resolve } = fixture()
    const fs = getFsImplementation()
    const stat = spyOn(fs, 'statSync')
    const read = spyOn(fs, 'readFileSync')
    try {
      expect(resolve(path + '.unknown')).toBeUndefined()
      for (const incomplete of [{ offset: 2 }, { limit: 10 }, { isPartialView: true }]) {
        cache.set(path, { ...state, ...incomplete })
        expect(resolve(path)).toBeUndefined()
      }
      expect(stat).not.toHaveBeenCalled()
      expect(read).not.toHaveBeenCalled()
    } finally {
      stat.mockRestore()
      read.mockRestore()
    }
  })

  it('skips stale, future-timestamped, deleted and invalid paths without rereading content', () => {
    const { path, cache, state, resolve } = fixture()
    for (const delta of [-1000, 1000]) {
      cache.set(path, { ...state, timestamp: state.timestamp + delta })
      expect(resolve(path)).toBeUndefined()
    }
    cache.set(path, state)
    rmSync(path)
    expect(resolve(path)).toBeUndefined()
    expect(resolve('invalid\0.ts')).toBeUndefined()
  })
})
