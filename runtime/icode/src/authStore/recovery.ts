import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import type { AuthRecovery } from '@loom/host-protocol/auth-store/v1'
import { AuthStoreFailure, parseEnvelope } from './disk'

/** Inspection never writes. Its byte fingerprint is rechecked under the stable
 * transaction lock before a user-requested recovery can replace corruption. */
export async function readRecoverableRecord(path: string): Promise<{ recovery: AuthRecovery; bytes?: Buffer }> {
  let bytes: Buffer
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.isSymbolicLink() || info.size > 1024 * 1024) throw new AuthStoreFailure('storage_unavailable')
    bytes = await readFile(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { recovery: { reason: 'store_missing', fingerprint: 'missing' } }
    throw error
  }
  if (bytes.length > 1024 * 1024) throw new AuthStoreFailure('storage_unavailable')
  try {
    parseEnvelope(bytes.toString('utf8'), { requireWritable: true })
    throw new AuthStoreFailure('version_conflict')
  } catch (error) {
    if (!(error instanceof AuthStoreFailure)) throw error
    if (error.code !== 'store_corrupt') throw error
  }
  return { recovery: { reason: 'store_corrupt', fingerprint: createHash('sha256').update(bytes).digest('hex') }, bytes }
}
