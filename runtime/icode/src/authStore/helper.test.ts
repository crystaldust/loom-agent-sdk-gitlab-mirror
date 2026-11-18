import { afterEach, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseAuthFixtureOptions, resolveAuthStoreDirectory, resolveAuthStorePaths, resolveBundledAuthNative } from './helper'

const cleanup: string[] = []
afterEach(async () => { for (const path of cleanup.splice(0)) await rm(path, { recursive: true, force: true }) })

test('the OS user and build scope determine the directory, independent of project environment', () => {
  expect(resolveAuthStoreDirectory({ homeDirectory: '/users/alice', scope: 'production' })).toBe('/users/alice/.loom/auth')
  expect(resolveAuthStoreDirectory({ homeDirectory: '/users/alice', scope: 'development' })).toBe('/users/alice/.loom-dev/auth')
  expect(resolveAuthStoreDirectory({ homeDirectory: '/users/alice', scope: 'e2e' })).toBe('/users/alice/.loom-e2e/auth')
  expect(() => resolveAuthStoreDirectory({ homeDirectory: './project', scope: 'production' })).toThrow()
  for (const [scope, profile] of [['production', '.loom'], ['development', '.loom-dev'], ['e2e', '.loom-e2e']] as const) {
    expect(resolveAuthStorePaths({ homeDirectory: '/users/alice', scope })).toEqual({
      directory: `/users/alice/${profile}/auth`,
      initializationWitnessPath: `/users/alice/${profile}/auth-store-metadata-v1/initialized-v1.json`,
    })
  }
})

test('only an explicitly compiled macOS E2E build can select a paired fixture directory and keychain', () => {
  expect(parseAuthFixtureOptions({ scope: 'production', platform: 'darwin', keychain: undefined, directory: undefined })).toBeUndefined()
  expect(parseAuthFixtureOptions({ scope: 'e2e', platform: 'darwin', keychain: '/tmp/owned/keychain', directory: '/tmp/owned/auth' })).toEqual({ keychain: '/tmp/owned/keychain', directory: '/tmp/owned/auth' })
  for (const input of [
    { scope: 'production', platform: 'darwin', keychain: '/tmp/keychain', directory: '/tmp/auth' },
    { scope: 'development', platform: 'darwin', keychain: '/tmp/keychain', directory: '/tmp/auth' },
    { scope: 'e2e', platform: 'win32', keychain: '/tmp/keychain', directory: '/tmp/auth' },
    { scope: 'e2e', platform: 'darwin', keychain: '/tmp/keychain', directory: undefined },
    { scope: 'e2e', platform: 'darwin', keychain: '/tmp/keychain', directory: './project' },
  ] as const) expect(() => parseAuthFixtureOptions(input)).toThrow('invalid_request')
})

test('bundled module resolution checks the platform and actual bytes and refuses symlinks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'loom-auth-resolver-'))
  cleanup.push(directory)
  const executablePath = join(directory, 'loom')
  const modulePath = join(directory, 'loom-auth-store.node')
  const contents = 'synthetic-native-content'
  await writeFile(executablePath, 'synthetic-executable')
  await writeFile(modulePath, contents)
  const manifest = { schemaVersion: 1, platform: 'darwin-arm64', scope: 'development', sourceHash: 'a'.repeat(64), sha256: createHash('sha256').update(contents).digest('hex') }
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify(manifest))
  const options = { executablePath, platform: 'darwin', arch: 'arm64', scope: 'development' } as const
  expect(await resolveBundledAuthNative(options)).toBe(await realpath(modulePath))
  await writeFile(modulePath, contents + 'tampered')
  await expect(resolveBundledAuthNative(options)).rejects.toThrow('storage_unavailable')
  await writeFile(modulePath, contents)
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify({ ...manifest, platform: 'win32-x64' }))
  await expect(resolveBundledAuthNative(options)).rejects.toThrow('storage_unavailable')
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify(manifest))
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify({ ...manifest, testOnly: true }))
  await expect(resolveBundledAuthNative(options)).rejects.toThrow('storage_unavailable')
  await expect(resolveBundledAuthNative({ ...options, testOnly: true })).rejects.toThrow('storage_unavailable')
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify({ ...manifest, scope: 'e2e', testOnly: true }))
  expect(await resolveBundledAuthNative({ ...options, scope: 'e2e', testOnly: true })).toBe(await realpath(modulePath))
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify(manifest))
  await rm(modulePath)
  const elsewhere = join(directory, 'other.node')
  await writeFile(elsewhere, contents)
  await symlink(elsewhere, modulePath)
  await expect(resolveBundledAuthNative(options)).rejects.toThrow('storage_unavailable')
})

test('the actual bootstrap rejects mixed internal arguments without entering the normal CLI', async () => {
  const child = Bun.spawn([process.execPath, 'src/bootstrap-entry.ts', '--internal-auth-store-stdio', '--help'], {
    cwd: join(import.meta.dir, '../..'), stdout: 'pipe', stderr: 'pipe', stdin: 'ignore',
  })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect(exitCode).toBe(1)
  expect(stdout).toBe('{"type":"storeError","error":{"code":"invalid_request"}}\n')
  expect(stderr).toBe('')
})

test('production native resource resolution needs no runtime signature process', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'loom-auth-production-resources-'))
  cleanup.push(directory)
  const executablePath = join(directory, 'loom')
  const modulePath = join(directory, 'loom-auth-store.node')
  const contents = 'SYNTHETIC_PRODUCTION_MODULE'
  await writeFile(executablePath, 'SYNTHETIC_EXECUTABLE_NOT_RUN')
  await writeFile(modulePath, contents)
  const manifest = { schemaVersion: 1, platform: 'darwin-arm64', scope: 'production', sourceHash: 'a'.repeat(64), sha256: createHash('sha256').update(contents).digest('hex') }
  await writeFile(join(directory, 'auth-store-native.json'), JSON.stringify(manifest))
  const options = { executablePath, platform: 'darwin', arch: 'arm64', scope: 'production' } as const
  expect(await resolveBundledAuthNative(options)).toBe(await realpath(modulePath))
  await writeFile(modulePath, 'TAMPERED_MODULE')
  await expect(resolveBundledAuthNative(options)).rejects.toThrow('storage_unavailable')
})
