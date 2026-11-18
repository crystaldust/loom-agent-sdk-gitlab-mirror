import { describe, it, expect } from 'bun:test'
import {
  collectGitBashCandidatesWithDeps,
  findGitBashPathWithDeps,
  getStandardGitBashPaths,
  isWslBash,
  isInCwd,
  type GitBashCandidateDeps,
  type GitBashProbeDeps,
} from './windowsPaths.js'

function makeDeps(over: Partial<GitBashProbeDeps>): GitBashProbeDeps {
  return {
    getEnv: () => undefined,
    pathExists: () => false,
    findGit: () => null,
    whichBash: () => null,
    ...over,
  }
}

describe('findGitBashPathWithDeps', () => {
  it('explicit LOOM_GIT_BASH_PATH wins when it exists', () => {
    const deps = makeDeps({
      getEnv: k =>
        k === 'LOOM_GIT_BASH_PATH' ? 'C:\\custom\\bash.exe' : undefined,
      pathExists: p => p === 'C:\\custom\\bash.exe',
    })
    expect(findGitBashPathWithDeps(deps)).toBe('C:\\custom\\bash.exe')
  })

  it('invalid explicit path falls through to auto-detection (no exit)', () => {
    const deps = makeDeps({
      getEnv: k =>
        k === 'LOOM_GIT_BASH_PATH' ? 'C:\\bad\\bash.exe' : undefined,
      findGit: () => 'C:\\Program Files\\Git\\cmd\\git.exe',
      pathExists: p => p === 'C:\\Program Files\\Git\\bin\\bash.exe',
    })
    expect(findGitBashPathWithDeps(deps)).toBe(
      'C:\\Program Files\\Git\\bin\\bash.exe',
    )
  })

  it('standard install: derives bash.exe from git.exe', () => {
    const deps = makeDeps({
      findGit: () => 'C:\\Program Files\\Git\\cmd\\git.exe',
      pathExists: p => p === 'C:\\Program Files\\Git\\bin\\bash.exe',
    })
    expect(findGitBashPathWithDeps(deps)).toBe(
      'C:\\Program Files\\Git\\bin\\bash.exe',
    )
  })

  it('scoop: which(bash) fallback when standard derivation misses', () => {
    // scoop git.exe 在 shims，反推 D:\Scoop\bin\bash.exe 不存在；which 命中 shim bash
    const deps = makeDeps({
      findGit: () => 'D:\\Scoop\\shims\\git.exe',
      whichBash: () => 'D:\\Scoop\\shims\\bash.exe',
      pathExists: p => p === 'D:\\Scoop\\shims\\bash.exe',
    })
    expect(findGitBashPathWithDeps(deps)).toBe('D:\\Scoop\\shims\\bash.exe')
  })

  it('WSL bash in System32 is filtered out (returns null)', () => {
    const deps = makeDeps({
      whichBash: () => 'C:\\Windows\\System32\\bash.exe',
      pathExists: () => true, // 即便存在也不该选
    })
    expect(findGitBashPathWithDeps(deps)).toBeNull()
  })

  it('nothing found returns null instead of process.exit', () => {
    expect(findGitBashPathWithDeps(makeDeps({}))).toBeNull()
  })

  it('explicit valid path takes priority over standard install', () => {
    // explicit 与标准反推都存在时，explicit（优先级 1）应胜出
    const deps = makeDeps({
      getEnv: k =>
        k === 'LOOM_GIT_BASH_PATH' ? 'C:\\custom\\bash.exe' : undefined,
      findGit: () => 'C:\\Program Files\\Git\\cmd\\git.exe',
      pathExists: () => true,
    })
    expect(findGitBashPathWithDeps(deps)).toBe('C:\\custom\\bash.exe')
  })

  it('standard install takes priority over which(bash) fallback', () => {
    // 标准反推与 which 都存在时，标准（优先级 2）应胜出，不走 which 兜底
    const deps = makeDeps({
      findGit: () => 'C:\\Program Files\\Git\\cmd\\git.exe',
      whichBash: () => 'D:\\Other\\bash.exe',
      pathExists: () => true,
    })
    expect(findGitBashPathWithDeps(deps)).toBe(
      'C:\\Program Files\\Git\\bin\\bash.exe',
    )
  })

  it('full fall-through: invalid explicit + no git + which hits', () => {
    // 三级穿透：explicit 无效 → 标准反推无 git → which 兜底命中
    const deps = makeDeps({
      getEnv: k =>
        k === 'LOOM_GIT_BASH_PATH' ? 'C:\\bad\\bash.exe' : undefined,
      findGit: () => null,
      whichBash: () => 'D:\\Scoop\\shims\\bash.exe',
      pathExists: p => p === 'D:\\Scoop\\shims\\bash.exe',
    })
    expect(findGitBashPathWithDeps(deps)).toBe('D:\\Scoop\\shims\\bash.exe')
  })
})

describe('isInCwd', () => {
  it('detects bash.exe directly in cwd', () => {
    expect(isInCwd('C:\\proj\\bash.exe', 'C:\\proj')).toBe(true)
  })
  it('detects bash.exe nested under cwd', () => {
    expect(isInCwd('C:\\proj\\sub\\bash.exe', 'C:\\proj')).toBe(true)
  })
  it('allows bash.exe outside cwd', () => {
    expect(isInCwd('C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\proj')).toBe(
      false,
    )
  })

  it('uses Windows containment rather than a string prefix', () => {
    expect(isInCwd('C:\\project-evil\\bash.exe', 'C:\\project\\')).toBe(false)
    expect(isInCwd('C:\\Users\\张\\workspace\\bash.exe', 'C:\\Users\\张\\workspace\\')).toBe(true)
    expect(isInCwd('\\\\server\\share\\project\\bash.exe', '\\\\server\\share\\project\\')).toBe(true)
  })
})

describe('isWslBash', () => {
  it('matches System32 path case-insensitively, both slash styles', () => {
    expect(isWslBash('C:\\Windows\\System32\\bash.exe')).toBe(true)
    expect(isWslBash('C:/Windows/system32/bash.exe')).toBe(true)
    expect(isWslBash('D:\\Scoop\\shims\\bash.exe')).toBe(false)
  })
})

function makeCandidateDeps(
  over: Partial<GitBashCandidateDeps>,
): GitBashCandidateDeps {
  return {
    getEnv: () => undefined,
    pathExists: () => false,
    findGit: () => null,
    whichBash: () => null,
    cwd: 'C:\\workspace',
    standardBashPaths: [],
    ...over,
  }
}

describe('collectGitBashCandidatesWithDeps', () => {
  it('keeps valid candidates in explicit, standard, derived, then PATH order', () => {
    const existing = new Set([
      'C:\\Custom\\bash.exe',
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'D:\\PortableGit\\bin\\bash.exe',
      'D:\\Scoop\\shims\\bash.exe',
    ])
    const result = collectGitBashCandidatesWithDeps(
      makeCandidateDeps({
        getEnv: () => 'C:\\Custom\\bash.exe',
        standardBashPaths: ['C:\\Program Files\\Git\\bin\\bash.exe'],
        findGit: () => 'D:\\PortableGit\\cmd\\git.exe',
        whichBash: () => 'D:\\Scoop\\shims\\bash.exe',
        pathExists: candidate => existing.has(candidate),
      }),
    )

    expect(result.overrideStatus).toBe('set')
    expect(result.candidates.map(candidate => [candidate.source, candidate.path])).toEqual([
      ['explicit', 'C:\\Custom\\bash.exe'],
      ['standard-git', 'C:\\Program Files\\Git\\bin\\bash.exe'],
      ['derived-git', 'D:\\PortableGit\\bin\\bash.exe'],
      ['path', 'D:\\Scoop\\shims\\bash.exe'],
    ])
  })

  it('reports unset, valid, and invalid overrides without blocking fallbacks', () => {
    expect(collectGitBashCandidatesWithDeps(makeCandidateDeps({})).overrideStatus).toBe('unset')
    expect(
      collectGitBashCandidatesWithDeps(
        makeCandidateDeps({
          getEnv: () => 'C:\\Custom\\bash.exe',
          pathExists: candidate => candidate === 'C:\\Custom\\bash.exe',
        }),
      ).overrideStatus,
    ).toBe('set')

    const invalidOverride = collectGitBashCandidatesWithDeps(
      makeCandidateDeps({
        getEnv: () => 'C:\\missing\\bash.exe',
        whichBash: () => 'D:\\Scoop\\shims\\bash.exe',
        pathExists: candidate => candidate === 'D:\\Scoop\\shims\\bash.exe',
      }),
    )
    expect(invalidOverride.overrideStatus).toBe('invalid')
    expect(invalidOverride.candidates.map(candidate => candidate.path)).toEqual([
      'D:\\Scoop\\shims\\bash.exe',
    ])
  })

  it('keeps an explicit CWD path but filters PATH CWD paths, WSL, and case-insensitive duplicates', () => {
    const result = collectGitBashCandidatesWithDeps(
      makeCandidateDeps({
        getEnv: () => 'C:\\workspace\\bash.exe',
        standardBashPaths: ['c:\\WORKSPACE\\BASH.EXE'],
        whichBash: () => 'C:\\Windows\\System32\\bash.exe',
        pathExists: () => true,
      }),
    )
    expect(result.candidates.map(candidate => [candidate.source, candidate.path])).toEqual([
      ['explicit', 'C:\\workspace\\bash.exe'],
    ])

    expect(
      collectGitBashCandidatesWithDeps(
        makeCandidateDeps({
          whichBash: () => 'C:\\workspace\\bash.exe',
          pathExists: () => true,
        }),
      ).candidates,
    ).toEqual([])
  })
})

describe('getStandardGitBashPaths', () => {
  it('derives standard candidates from Windows Program Files environment roots', () => {
    expect(
      getStandardGitBashPaths({
        ProgramFiles: 'D:\\Apps',
        'ProgramFiles(x86)': 'E:\\Legacy Apps',
      }),
    ).toEqual([
      'D:\\Apps\\Git\\bin\\bash.exe',
      'E:\\Legacy Apps\\Git\\bin\\bash.exe',
    ])
  })
})
