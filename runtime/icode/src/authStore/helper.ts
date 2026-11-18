import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod/v3'
import { AuthStoreFailure, errorCode } from './disk'
import { createNativeAuthPlatform, loadNativeAuthBindings } from './nativePlatform'
import { AuthStore } from './store'
import { startAuthStoreStdio } from './stdio'

declare const __LOOM_AUTH_SCOPE__: unknown
declare const __LOOM_AUTH_E2E_KEYCHAIN__: unknown
declare const __LOOM_AUTH_E2E_DIRECTORY__: unknown
const ScopeSchema = z.enum(['production', 'development', 'e2e'])
export type AuthBuildScope = z.infer<typeof ScopeSchema>
const ManifestSchema = z.object({
  schemaVersion: z.literal(1),
  platform: z.enum(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64']),
  scope: ScopeSchema,
  sourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  testOnly: z.literal(true).optional(),
}).strict()

// Compiled products always define this constant. Source execution is isolated
// even when a shell inherits production HOME, NODE_ENV or a project .env file.
export function getAuthBuildScope(): AuthBuildScope {
  return typeof __LOOM_AUTH_SCOPE__ === 'undefined' ? 'development' : ScopeSchema.parse(__LOOM_AUTH_SCOPE__)
}

export function resolveAuthStoreDirectory(input: { homeDirectory: string; scope: AuthBuildScope }): string {
  return resolveAuthStorePaths(input).directory
}

export function resolveAuthStorePaths(input: { homeDirectory: string; scope: AuthBuildScope }): { directory: string; initializationWitnessPath: string } {
  if (!isAbsolute(input.homeDirectory)) throw new AuthStoreFailure('storage_unavailable')
  const directories = { production: '.loom', development: '.loom-dev', e2e: '.loom-e2e' }
  const profile = join(input.homeDirectory, directories[input.scope])
  return { directory: join(profile, 'auth'), initializationWitnessPath: join(profile, 'auth-store-metadata-v1', 'initialized-v1.json') }
}

export function parseAuthFixtureOptions(input: { scope: AuthBuildScope; platform: string; keychain: unknown; directory: unknown }): { keychain: string; directory: string } | undefined {
  if (input.keychain === undefined && input.directory === undefined) return undefined
  if (input.scope !== 'e2e' || input.platform !== 'darwin' || typeof input.keychain !== 'string' || typeof input.directory !== 'string' || !isAbsolute(input.keychain) || !isAbsolute(input.directory)) throw new AuthStoreFailure('invalid_request')
  return { keychain: input.keychain, directory: input.directory }
}

function compiledFixtureOptions(scope: AuthBuildScope) {
  return parseAuthFixtureOptions({ scope, platform: process.platform,
    keychain: typeof __LOOM_AUTH_E2E_KEYCHAIN__ === 'undefined' ? undefined : __LOOM_AUTH_E2E_KEYCHAIN__,
    directory: typeof __LOOM_AUTH_E2E_DIRECTORY__ === 'undefined' ? undefined : __LOOM_AUTH_E2E_DIRECTORY__,
  })
}

export async function resolveBundledAuthNative(input: {
  executablePath: string; platform: string; arch: string; scope: AuthBuildScope; testOnly?: boolean
}): Promise<string> {
  try {
    if (!isAbsolute(input.executablePath)) throw new AuthStoreFailure('storage_unavailable')
    const executablePath = await realpath(input.executablePath)
    const directory = dirname(executablePath)
    const modulePath = join(directory, 'loom-auth-store.node')
    const manifestPath = join(directory, 'auth-store-native.json')
    for (const path of [executablePath, modulePath, manifestPath]) {
      const info = await lstat(path)
      if (!info.isFile() || info.isSymbolicLink() || dirname(await realpath(path)) !== directory) throw new AuthStoreFailure('storage_unavailable')
    }
    if ((await lstat(manifestPath)).size > 4096 || (await lstat(modulePath)).size > 16 * 1024 * 1024) throw new AuthStoreFailure('storage_unavailable')
    const manifest = ManifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')))
    if (manifest.scope !== input.scope) throw new AuthStoreFailure('storage_unavailable')
    if (Boolean(manifest.testOnly) !== Boolean(input.testOnly) || (manifest.testOnly && input.scope !== 'e2e')) throw new AuthStoreFailure('storage_unavailable')
    if (manifest.platform !== `${input.platform}-${input.arch}`) throw new AuthStoreFailure('storage_unavailable')
    const bytes = await readFile(modulePath)
    if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) throw new AuthStoreFailure('storage_unavailable')
    return modulePath
  } catch { throw new AuthStoreFailure('storage_unavailable') }
}

// No flags, environment variables or project paths can override production
// storage or executable selection. AuthSessionClient passes this single flag.
export async function runAuthStoreHelper(args: string[]): Promise<void> {
  try {
    if (args.length !== 1 || args[0] !== '--internal-auth-store-stdio') throw new AuthStoreFailure('invalid_request')
    const store = await createCurrentUserAuthStore()
    const connection = startAuthStoreStdio({ store, input: process.stdin, output: process.stdout })
    await connection.closed
  } catch (error) {
    process.exitCode = 1
    await new Promise<void>(resolve => process.stdout.write(JSON.stringify({ type: 'storeError', error: { code: errorCode(error) } }) + '\n', () => resolve()))
  }
}

export async function createCurrentUserAuthStore(): Promise<AuthStore> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') throw new AuthStoreFailure('storage_unavailable')
  const scope = getAuthBuildScope()
  const fixture = compiledFixtureOptions(scope)
  const compiled = typeof __LOOM_AUTH_SCOPE__ !== 'undefined'
  const executablePath = compiled ? process.execPath : fileURLToPath(new URL(`../../../native-binary/${process.platform}-${process.arch}/${process.platform === 'win32' ? 'loom.exe' : 'loom'}`, import.meta.url))
  const modulePath = await resolveBundledAuthNative({ executablePath, platform: process.platform, arch: process.arch, scope, testOnly: fixture !== undefined })
  const platform = createNativeAuthPlatform({ bindings: loadNativeAuthBindings(modulePath, fixture?.keychain), scope })
  const paths = fixture
    ? { directory: fixture.directory, initializationWitnessPath: join(dirname(fixture.directory), 'auth-store-metadata-v1', 'initialized-v1.json') }
    : resolveAuthStorePaths({ homeDirectory: userInfo().homedir, scope })
  return new AuthStore(paths.directory, platform, 'loom-cli', { initializationWitnessPath: paths.initializationWitnessPath })
}
