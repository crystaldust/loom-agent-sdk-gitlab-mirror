import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import type { AuthStorePlatform } from './platform'
import { z } from 'zod/v3'
import { AUTH_STORE_PROTOCOL_VERSION, AUTH_STORE_WRITER_VERSION, AuthCommitResultSchema, AuthStoreRecordSchema, AuthStoreVersionHeaderSchema, getAuthStoreCompatibility, type AuthCommitResult, type AuthStoreRecord, type AuthStoreError } from '@loom/host-protocol/auth-store/v1'

export class AuthStoreFailure extends Error {
  constructor(readonly code: AuthStoreError['code']) { super(code) }
}

// The kernel has Zod 4 with a v3 compatibility entry, while host-protocol owns
// Zod 3. Parse those schemas individually rather than nesting their type graphs.
const EnvelopeSchema = z.object({
  envelopeVersion: z.literal(1),
  state: z.unknown(),
  receipts: z.array(z.unknown()).max(128),
}).passthrough()
export type AuthStoreEnvelope = {
  envelopeVersion: 1
  state: AuthStoreRecord
  receipts: AuthCommitResult[]
  [metadata: string]: unknown
}

export function errorCode(error: unknown): AuthStoreError['code'] {
  if (error instanceof AuthStoreFailure) return error.code
  if (error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM')) return 'permission_denied'
  return 'storage_unavailable'
}

export async function readEnvelope(path: string): Promise<AuthStoreEnvelope> {
  let content: string
  try { content = await readFile(path, 'utf8') } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new AuthStoreFailure('store_missing')
    throw error
  }
  return parseEnvelope(content)
}

export function readEnvelopeSync(path: string): AuthStoreEnvelope {
  let content: string
  try { content = readFileSync(path, 'utf8') } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new AuthStoreFailure('store_missing')
    throw error
  }
  return parseEnvelope(content)
}

export function parseEnvelope(content: string, options: { requireWritable?: boolean } = {}): AuthStoreEnvelope {
  let json: unknown
  try { json = JSON.parse(content) } catch { throw new AuthStoreFailure('store_corrupt') }
  const envelopeHeader = z.object({ envelopeVersion: z.number(), state: z.unknown().optional() }).passthrough().safeParse(json)
  if (!envelopeHeader.success) throw new AuthStoreFailure('store_corrupt')
  if (envelopeHeader.data.envelopeVersion !== 1) throw new AuthStoreFailure('unsupported_version')
  // Read the compatibility watermarks before parsing any body/receipt shape.
  // A newer writer may add fields this reader cannot understand; that must
  // never grant permission to reset its record as apparent corruption.
  const rawHeader = envelopeHeader.data.state
  if (rawHeader && typeof rawHeader === 'object') {
    if ('schemaVersion' in rawHeader && typeof rawHeader.schemaVersion === 'number' && rawHeader.schemaVersion !== AUTH_STORE_PROTOCOL_VERSION) throw new AuthStoreFailure('unsupported_version')
    if (options.requireWritable && 'minimumWriterVersion' in rawHeader && typeof rawHeader.minimumWriterVersion === 'number' && rawHeader.minimumWriterVersion > AUTH_STORE_WRITER_VERSION) throw new AuthStoreFailure('unsupported_version')
    if ('minimumReaderVersion' in rawHeader && typeof rawHeader.minimumReaderVersion === 'number' && rawHeader.minimumReaderVersion > AUTH_STORE_PROTOCOL_VERSION) throw new AuthStoreFailure('unsupported_version')
  }
  const header = AuthStoreVersionHeaderSchema.safeParse(envelopeHeader.data.state)
  if (!header.success) throw new AuthStoreFailure('store_corrupt')
  const compatibility = getAuthStoreCompatibility(header.data)
  if (!compatibility.readable || options.requireWritable && !compatibility.writable) throw new AuthStoreFailure('unsupported_version')
  const parsed = EnvelopeSchema.safeParse(json)
  if (!parsed.success) throw new AuthStoreFailure('store_corrupt')
  const state = AuthStoreRecordSchema.safeParse(parsed.data.state)
  if (!state.success) throw new AuthStoreFailure('store_corrupt')
  const receipts: AuthCommitResult[] = []
  for (const value of parsed.data.receipts) {
    const receipt = AuthCommitResultSchema.safeParse(value)
    if (!receipt.success) throw new AuthStoreFailure('store_corrupt')
    receipts.push(receipt.data)
  }
  const ids = receipts.map(receipt => receipt.operationId)
  if (new Set(ids).size !== ids.length || receipts.some(receipt => receipt.snapshot.storeId !== state.data.storeId)) throw new AuthStoreFailure('store_corrupt')
  return { ...parsed.data, state: state.data, receipts }
}

// A platform commit error may have an unknown result. Operation receipts allow
// recovery without replay; serialization does not choose OS persistence APIs.
export async function writeEnvelope(path: string, value: AuthStoreEnvelope, create: boolean, platform: AuthStorePlatform): Promise<void> {
  const serialized = Buffer.from(JSON.stringify(value))
  try {
    await platform.commitAtomically(path, serialized, create)
  } finally { serialized.fill(0) }
}
