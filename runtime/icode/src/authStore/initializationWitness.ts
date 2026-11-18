import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod/v3'
import { AuthStoreFailure } from './disk'
import type { AuthStorePlatform } from './platform'

const WitnessSchema = z.object({ schemaVersion: z.literal(1), initialized: z.literal(true) })
const WITNESS_BYTES = Buffer.from(JSON.stringify({ schemaVersion: 1, initialized: true }))

/** The helper supplies an independent, scope-specific metadata path. AuthStore
 * must not infer a profile directory from arbitrary fixture or project paths. */
export class AuthInitializationWitness {
  private observed = false
  private readonly lockPath: string

  constructor(private readonly path: string, private readonly platform: AuthStorePlatform) {
    if (!isAbsolute(path)) throw new AuthStoreFailure('invalid_request')
    this.lockPath = join(dirname(path), 'initialized-v1.lock')
  }

  private async locked<T>(action: () => Promise<T>): Promise<T> {
    // The native platform creates/validates this separate directory using the
    // current user's private permissions, including a protected Windows DACL.
    return this.platform.withExclusiveLock(this.lockPath, async () => {
      const directory = await lstat(dirname(this.path))
      if (!directory.isDirectory() || directory.isSymbolicLink()) throw new AuthStoreFailure('permission_denied')
      if (process.platform !== 'win32' && ((directory.mode & 0o077) !== 0 || directory.uid !== process.getuid?.())) throw new AuthStoreFailure('permission_denied')
      return action()
    })
  }

  private async read(): Promise<boolean> {
    let info: Awaited<ReturnType<typeof lstat>>
    try { info = await lstat(this.path) } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
      throw error
    }
    if (!info.isFile() || info.isSymbolicLink()) throw new AuthStoreFailure('permission_denied')
    if (info.size > 1024) throw new AuthStoreFailure('storage_unavailable')
    if (process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())) throw new AuthStoreFailure('permission_denied')
    const file = await open(this.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = await file.stat()
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.size > 1024) throw new AuthStoreFailure('permission_denied')
      if (process.platform !== 'win32' && ((opened.mode & 0o077) !== 0 || opened.uid !== process.getuid?.())) throw new AuthStoreFailure('permission_denied')
      const content = await file.readFile('utf8')
      let value: unknown
      try { value = JSON.parse(content) } catch { throw new AuthStoreFailure('storage_unavailable') }
      if (!WitnessSchema.safeParse(value).success) throw new AuthStoreFailure('storage_unavailable')
      this.observed = true
      return true
    } finally { await file.close() }
  }

  private async readFastPath(): Promise<boolean> {
    if (process.platform === 'win32' || !this.platform.ensurePrivateDirectory) return false
    let directory: Awaited<ReturnType<typeof lstat>>
    try { directory = await lstat(dirname(this.path)) } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
      throw error
    }
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new AuthStoreFailure('permission_denied')
    if ((directory.mode & 0o077) !== 0 || directory.uid !== process.getuid?.()) throw new AuthStoreFailure('permission_denied')
    // POSIX mode bits do not expose macOS extended ACL grants. Reuse the
    // platform's full private-directory policy before bypassing its lock.
    await this.platform.ensurePrivateDirectory(dirname(this.path))
    return this.read()
  }

  async exists(): Promise<boolean> {
    return this.observed || await this.readFastPath() || this.locked(() => this.read())
  }

  async ensure(): Promise<void> {
    if (this.observed || await this.readFastPath()) return
    await this.locked(async () => {
      if (!await this.read()) await this.platform.commitAtomically(this.path, WITNESS_BYTES, true)
      this.observed = true
    })
  }
}
