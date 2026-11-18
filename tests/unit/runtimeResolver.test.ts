import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentSdkError } from '../../src/errors.js'
import { resolveAsarUnpackedPath, resolveRuntimePath } from '../../src/runtimeResolver.js'

const tempDirs: string[] = []

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loom-runtime-resolver-'))
  tempDirs.push(dir)
  return dir
}

function createExecutable(filePath: string): void {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, '#!/bin/sh\nexit 0\n')
  chmodSync(filePath, 0o755)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('runtimeResolver', () => {
  it('rejects an explicitly empty runtimePath instead of selecting another executable', () => {
    expect(() => resolveRuntimePath('')).toThrow('must be a non-empty path')
    expect(() => resolveRuntimePath('   ')).toThrow('must be a non-empty path')
  })

  it('maps asar paths independently of the host path separator', () => {
    expect(resolveAsarUnpackedPath('C:\\app\\resources\\app.asar\\node_modules\\sdk\\bin\\loom-runtime.exe'))
      .toBe('C:\\app\\resources\\app.asar.unpacked\\node_modules\\sdk\\bin\\loom-runtime.exe')
    expect(resolveAsarUnpackedPath('/opt/app/resources/app.asar/node_modules/sdk/bin/loom-runtime'))
      .toBe('/opt/app/resources/app.asar.unpacked/node_modules/sdk/bin/loom-runtime')
    expect(resolveAsarUnpackedPath('/opt/app/resources/app.asar.unpacked/bin/loom-runtime'))
      .toBe('/opt/app/resources/app.asar.unpacked/bin/loom-runtime')
  })

  it('resolves explicit runtimePath when executable', () => {
    const dir = createTempDir()
    const explicitPath = join(dir, 'custom-runtime')
    createExecutable(explicitPath)

    expect(resolveRuntimePath(explicitPath)).toBe(explicitPath)
  })

  it('throws runtime_unavailable when explicit runtimePath is missing or not executable', () => {
    const dir = createTempDir()
    const nonExec = join(dir, 'non-exec')
    writeFileSync(nonExec, 'plain')
    chmodSync(nonExec, 0o644)

    expect(() => resolveRuntimePath(join(dir, 'missing'))).toThrow(AgentSdkError)
    expect(() => resolveRuntimePath(dir)).toThrow(AgentSdkError)
    if (process.platform !== 'win32') {
      expect(() => resolveRuntimePath(nonExec)).toThrow(AgentSdkError)
    }
  })

  it.each([
    ['linux', 'x64', 'loom-runtime'],
    ['darwin', 'arm64', 'loom-runtime'],
    ['win32', 'x64', 'loom-runtime.exe'],
  ] as const)('resolves the bundled %s %s Runtime from packageRoot', (platform, arch, binary) => {
    const pkgRoot = createTempDir()
    const bundled = join(pkgRoot, 'bin', `${platform}-${arch}`, binary)
    createExecutable(bundled)

    expect(
      resolveRuntimePath(undefined, {
        packageRoot: pkgRoot,
        platform,
        arch,
      }),
    ).toBe(bundled)
  })

  it.each([
    ['linux', 'loom-runtime'],
    ['win32', 'loom-runtime.exe'],
  ] as const)('maps %s SDK app.asar paths to app.asar.unpacked', (platform, binary) => {
    const root = createTempDir()
    const asarPkgRoot = join(root, 'resources', 'app.asar', 'node_modules', '@loom', 'agent-sdk')
    const unpackedRuntime = join(
      root,
      'resources',
      'app.asar.unpacked',
      'node_modules',
      '@loom',
      'agent-sdk',
      'bin',
      `${platform}-x64`,
      binary,
    )
    createExecutable(unpackedRuntime)

    expect(resolveAsarUnpackedPath(join(asarPkgRoot, 'bin', `${platform}-x64`, binary))).toBe(unpackedRuntime)
    expect(
      resolveRuntimePath(undefined, {
        packageRoot: asarPkgRoot,
        platform,
        arch: 'x64',
      }),
    ).toBe(unpackedRuntime)
  })

  it('throws actionable asarUnpack error when binary stays inside app.asar', () => {
    const root = createTempDir()
    const asarPkgRoot = join(root, 'resources', 'app.asar', 'node_modules', '@loom', 'agent-sdk')

    let caught: unknown
    try {
      resolveRuntimePath(undefined, {
        packageRoot: asarPkgRoot,
        platform: 'linux',
        arch: 'x64',
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(AgentSdkError)
    expect((caught as AgentSdkError).code).toBe('runtime_unavailable')
    expect((caught as AgentSdkError).message).toContain('asarUnpack')
  })

  it('falls back to dist/runtime/<platform>-<arch>/loom-runtime in dev workspace', () => {
    const pkgRoot = createTempDir()
    const devBinary = join(pkgRoot, 'dist', 'runtime', 'darwin-arm64', 'loom-runtime')
    createExecutable(devBinary)

    expect(
      resolveRuntimePath(undefined, {
        packageRoot: pkgRoot,
        platform: 'darwin',
        arch: 'arm64',
      }),
    ).toBe(devBinary)
  })
})
