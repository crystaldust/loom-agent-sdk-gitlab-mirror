import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdtemp, open, readdir, realpath, rename, rm, type FileHandle } from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { types } from 'node:util'
import { z } from 'zod'
import { identifyAttachment, readAt } from './attachmentFormat.js'
import { AttachmentIdSchema, AttachmentListSchema, MAX_RUN_ATTACHMENTS } from './attachmentProtocol.js'
import { buildHostMountSourceCandidates } from './container/mountUtils.js'
import { AgentSdkError } from './errors.js'
import {
  CONTROL_CHAR_PATTERN,
  LONE_SURROGATE_PATTERN,
  deriveSdkStoragePathsFromAccountKey,
  ensureSdkDirectoryChain,
  inspectHomeDirReadOnly,
  inspectRelativeChainReadOnly,
  normalizeAccountKeyInput,
  validateSessionIdInput,
} from './internalDeps.js'
import type { AttachmentDescriptor, AttachmentInput } from './types.js'
import { getWindowsLocalPathIssue } from './windowsLocalPath.js'

const MiB = 1024 * 1024
const MAX_DOCUMENT_BYTES = 100 * MiB
const MAX_IMAGE_BYTES = 20 * MiB
const MAX_BATCH_BYTES = 128 * MiB
const MAX_SESSION_BYTES = 512 * MiB
const MAX_SESSION_COUNT = 256
const MAX_MANIFEST_BYTES = 32 * 1024
const MAX_NAME_BYTES = 255
const IO_CHUNK_BYTES = 128 * 1024
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
const vaultSegments = ['.loom', 'agent-sdk', 'attachment-vault'] as const
const runDirectoryPattern = /^run-[a-f0-9]{64}$/
const deletionMarkerPattern = /^[a-f0-9]{64}\.json$/
const temporaryScopePrefix = `ephemeral-${createHash('sha256').update(hostname()).digest('hex').slice(0, 16)}-`
const pendingDirectoryPattern = /^\.pending-[A-Za-z0-9]{6}$/

const extensions = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
} as const

const displayName = (name: string) => name.trim().length > 0 && Buffer.byteLength(name) <= MAX_NAME_BYTES &&
  !CONTROL_CHAR_PATTERN.test(name) && !LONE_SURROGATE_PATTERN.test(name) && !/[\\/]/.test(name) && name !== '.' && name !== '..'
const manifestSchema = z.object({
  runId: z.string().min(1),
  attachments: AttachmentListSchema.refine(items => items.every(item => displayName(item.name))),
}).strict()
type Manifest = z.infer<typeof manifestSchema>
type StoredAttachment = Manifest['attachments'][number]
const deletionSchema = z.object({
  version: z.literal(1),
  logId: z.string().min(1).max(256).refine(value => !CONTROL_CHAR_PATTERN.test(value)),
  workspaceBindingKey: z.string().optional(),
}).strict()
type DeletionRecord = z.infer<typeof deletionSchema>

export interface AttachmentStoreOptions {
  homeDir?: string
  accountKey?: string
  sessionId: string
  logId?: string
  sessionInstanceId?: string
  workspaceBindingKey?: string
  /** Verified journal storage root for deletion recovery. Omit for native sessions. */
  deletionNamespace?: string
}

export interface ResolvedAttachment {
  descriptor: AttachmentDescriptor
  path: string
  runId: string
}

type AttachmentDeletionScope = Pick<AttachmentStoreOptions,
  'homeDir' | 'accountKey' | 'sessionId' | 'workspaceBindingKey' | 'deletionNamespace'>

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function deletionMarkerName(record: DeletionRecord): string {
  return `${hash(JSON.stringify([record.logId, record.workspaceBindingKey ?? null]))}.json`
}

function deletionSegments({ sessionId, accountKey, deletionNamespace }: AttachmentDeletionScope): string[] {
  if (deletionNamespace !== undefined && !deletionNamespace.trim()) {
    throw new AgentSdkError('invalid_config', 'Attachment deletion namespace must not be empty')
  }
  const namespace = deletionNamespace === undefined ? 'native' : `namespace-${hash(deletionNamespace)}`
  // Unscoped markers do not identify a journal storage root and are never discovered as retries.
  return [...vaultSegments, normalizeAccountKeyInput(accountKey) ?? 'default', 'deletions', validateSessionIdInput(sessionId), namespace]
}

function pathContains(root: string, path: string): boolean {
  const normalize = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  const parent = normalize(root)
  const child = normalize(path)
  return parent === '/' || parent === child || child.startsWith(parent + '/')
}

async function writeAll(file: FileHandle, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
  let total = 0
  while (total < bytes.byteLength) {
    signal?.throwIfAborted()
    const { bytesWritten } = await file.write(bytes, total, Math.min(IO_CHUNK_BYTES, bytes.byteLength - total))
    if (bytesWritten === 0) throw new Error('Could not write the attachment snapshot')
    total += bytesWritten
  }
}

async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const directory = await open(path, constants.O_RDONLY)
  try {
    await directory.sync()
  } catch (error) {
    if (!['EINVAL', 'ENOTSUP'].includes(errorCode(error) ?? '')) throw error
  } finally {
    await directory.close()
  }
}

async function readStorageJson(path: string): Promise<unknown> {
  const expected = await lstat(path)
  if (!expected.isFile()) throw new Error('Invalid attachment metadata file')
  const file = await open(path, READ_FLAGS)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES || stat.dev !== expected.dev || stat.ino !== expected.ino) {
      throw new Error('Invalid attachment metadata file')
    }
    return JSON.parse((await readAt(file, 0, stat.size)).toString('utf8'))
  } finally {
    await file.close()
  }
}

// Once the leaf is synced, persist directory links back to the existing home.
async function syncStorageChain(home: string, segments: readonly string[]): Promise<void> {
  for (let length = segments.length; length >= 0; length--) {
    await syncDirectory(join(home, ...segments.slice(0, length)))
  }
}

function validateInputs(inputs: readonly AttachmentInput[]): AttachmentInput[] {
  if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > MAX_RUN_ATTACHMENTS) {
    throw new AgentSdkError('invalid_config', `attachments must contain 1 to ${MAX_RUN_ATTACHMENTS} items`)
  }
  let byteTotal = 0
  return Array.from(inputs, (input, index) => {
    const badInput = (reason: string): never => { throw new AgentSdkError('invalid_config', `attachments[${index}]: ${reason}`) }
    if (!input || typeof input !== 'object') return badInput('expected a file or bytes attachment')
    if (input.kind === 'file') {
      if (typeof input.path !== 'string' || !isAbsolute(input.path) || CONTROL_CHAR_PATTERN.test(input.path)) {
        return badInput('expected a valid absolute host file path')
      }
      const issue = getWindowsLocalPathIssue(input.path, input.path)
      if (issue) return badInput('expected a local Windows file without links or special paths')
      const name = input.name ?? basename(input.path)
      if (typeof name !== 'string' || !displayName(name)) return badInput('invalid display name')
      return { kind: 'file', path: input.path, name }
    }
    if (input.kind === 'bytes' && types.isUint8Array(input.bytes)) {
      if (typeof input.name !== 'string' || !displayName(input.name)) return badInput('invalid display name')
      const size = input.bytes.byteLength
      if (size <= 0 || size > MAX_DOCUMENT_BYTES || byteTotal + size > MAX_BATCH_BYTES) {
        return badInput('attachment bytes are empty or exceed the input budget')
      }
      byteTotal += size
      // Copy before the first await so caller-owned views cannot mutate admitted bytes.
      return { kind: 'bytes', bytes: Buffer.from(input.bytes), name: input.name }
    }
    return badInput('expected a file or Uint8Array attachment')
  })
}

const writers = new Set<string>()

/** The session owner supplies the verified journal/instance identity and owns run admission. */
export class AttachmentStore {
  readonly vaultRoot: string
  private readonly home: string
  private readonly accountSegments: readonly string[]
  private readonly scopeSegments: readonly string[]
  private readonly scope: string
  private readonly protectedRoots: readonly string[]
  private readonly deletion?: DeletionRecord
  private readonly deletionDirectorySegments: readonly string[]

  constructor(options: AttachmentStoreOptions) {
    this.home = inspectHomeDirReadOnly(options.homeDir, false)!
    const accountKey = normalizeAccountKeyInput(options.accountKey)
    const sessionId = validateSessionIdInput(options.sessionId)
    const identity = options.logId ?? options.sessionInstanceId
    if (!identity || identity.length > 256 || CONTROL_CHAR_PATTERN.test(identity) ||
        Boolean(options.logId) === Boolean(options.sessionInstanceId)) {
      throw new AgentSdkError('invalid_config', 'Attachment storage requires one journal or session instance identity')
    }
    const paths = deriveSdkStoragePathsFromAccountKey(this.home, accountKey)
    this.protectedRoots = [paths.baseSdkStateDir, paths.baseSdkProjectsDir]
    this.vaultRoot = join(this.home, ...vaultSegments)
    this.accountSegments = [...vaultSegments, accountKey ?? 'default']
    this.deletionDirectorySegments = deletionSegments(options)
    if (options.logId) {
      this.deletion = { version: 1, logId: options.logId,
        ...(options.workspaceBindingKey !== undefined ? { workspaceBindingKey: options.workspaceBindingKey } : {}) }
    }
    const scopeHash = hash(JSON.stringify([
      sessionId, options.workspaceBindingKey ?? null, options.logId ? 'journal' : 'instance', identity,
    ]))
    const scopeName = options.logId ? `journal-${scopeHash}` : `${temporaryScopePrefix}${process.pid}-${scopeHash}`
    this.scopeSegments = [...this.accountSegments, scopeName]
    this.scope = join(this.home, ...this.scopeSegments)
  }

  assertNotMounted(sources: readonly string[]): void {
    const vault = buildHostMountSourceCandidates(this.vaultRoot, process.platform, true)
    for (const source of sources) {
      const desktopSource = source.replace(/^\/(?:host_mnt|run\/desktop\/mnt\/host)(?=\/Users\/)/, '')
      const candidates = buildHostMountSourceCandidates(source, process.platform, true)
      for (const candidate of buildHostMountSourceCandidates(desktopSource, process.platform, true)) candidates.add(candidate)
      for (const candidate of candidates) {
        if ([...vault].some(root => pathContains(candidate, root) || pathContains(root, candidate))) {
          throw new AgentSdkError('invalid_config', 'Docker bind mount overlaps the SDK attachment vault')
        }
      }
    }
  }

  async prepare(runId: string, inputs: readonly AttachmentInput[], signal?: AbortSignal): Promise<StoredAttachment[]> {
    signal?.throwIfAborted()
    if (typeof runId !== 'string' || !runId || runId.length > 128 || CONTROL_CHAR_PATTERN.test(runId)) {
      throw new AgentSdkError('invalid_config', 'Invalid attachment run identity')
    }
    if (writers.has(this.scope)) throw new AgentSdkError('session_busy', 'Attachment preparation is already running')
    const prepared = validateInputs(inputs)
    writers.add(this.scope)
    let staging: string | undefined
    try {
      await this.recoverUnpublished(signal)
      const existing = await this.manifests()
      let usedBytes = 0, usedCount = 0
      for (const manifest of existing) {
        if (manifest.runId === runId) throw new AgentSdkError('session_busy', 'Attachments already prepared for this run')
        usedCount += manifest.attachments.length
        usedBytes += manifest.attachments.reduce((sum, attachment) => sum + attachment.size, 0)
      }
      if (usedCount + prepared.length > MAX_SESSION_COUNT) {
        throw new AgentSdkError('invalid_config', 'Attachments exceed the session item budget')
      }
      const batchBudget = Math.min(MAX_BATCH_BYTES, MAX_SESSION_BYTES - usedBytes)
      const existingScope = inspectRelativeChainReadOnly(this.home, this.scopeSegments, 'dir').exists
      ensureSdkDirectoryChain(this.home, this.scopeSegments)
      if (!existingScope) await syncStorageChain(this.home, this.scopeSegments)
      staging = await mkdtemp(join(this.scope, '.pending-'))
      const attachments: Manifest['attachments'] = []
      let batchBytes = 0
      for (const [index, input] of prepared.entries()) {
        try {
          signal?.throwIfAborted()
          const attachment = await this.snapshot(staging, input, batchBudget - batchBytes, signal)
          batchBytes += attachment.size
          attachments.push(attachment)
        } catch (error) {
          signal?.throwIfAborted()
          const reason = error instanceof AgentSdkError ? error.message : 'source or snapshot could not be read or written'
          throw new AgentSdkError(error instanceof AgentSdkError ? error.code : 'session_persistence_failed',
            `attachments[${index}]: ${reason}`)
        }
      }
      const manifest = await open(join(staging, 'manifest.json'), 'wx', 0o600)
      try {
        await manifest.writeFile(JSON.stringify({ runId, attachments }))
        await manifest.sync()
      } finally {
        await manifest.close()
      }
      signal?.throwIfAborted()
      await syncDirectory(staging)
      signal?.throwIfAborted()
      const published = join(this.scope, this.runName(runId))
      await rename(staging, published)
      // A cancellation or sync failure before return must also roll back a renamed batch.
      staging = published
      await syncDirectory(this.scope)
      signal?.throwIfAborted()
      staging = undefined
      return attachments
    } catch (error) {
      try {
        if (staging) await rm(staging, { recursive: true, force: true })
      } catch (cleanupError) {
        throw new AgentSdkError('session_persistence_failed', 'Attachment preparation and rollback both failed',
          new AggregateError([error, cleanupError]))
      }
      throw error
    } finally {
      writers.delete(this.scope)
    }
  }

  async resolve(attachmentId: string, currentRunId?: string): Promise<ResolvedAttachment | undefined> {
    if (!AttachmentIdSchema.safeParse(attachmentId).success) return undefined
    for (const manifest of await this.manifests()) {
      const descriptor = manifest.attachments.find(({ id }) => id === attachmentId)
      if (!descriptor || (manifest.runId !== currentRunId && !this.completed(manifest.runId))) continue
      const file = inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, this.runName(manifest.runId),
        `${descriptor.id}.${extensions[descriptor.mediaType]}`], 'file')
      if (!file.exists || (await lstat(file.path)).size !== descriptor.size) {
        throw new AgentSdkError('session_recovery_failed', 'Attachment snapshot is missing or has changed')
      }
      return { path: file.path, descriptor, runId: manifest.runId }
    }
  }

  async complete(runId: string): Promise<void> {
    if (this.completed(runId)) return
    if (!await this.readManifest(this.runName(runId))) return
    const dir = join(this.scope, this.runName(runId))
    try {
      const marker = await open(join(dir, 'complete'), 'wx', 0o600)
      try { await marker.sync() } finally { await marker.close() }
    } catch (error) {
      if (errorCode(error) !== 'EEXIST' || !this.completed(runId)) throw error
    }
    await syncDirectory(dir)
  }

  async discard(runId: string): Promise<void> {
    const run = inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, this.runName(runId)], 'dir')
    if (run.exists) {
      await rm(run.path, { recursive: true, force: true })
      await syncDirectory(this.scope)
    }
  }

  async discardAll(): Promise<void> {
    if (writers.has(this.scope)) throw new AgentSdkError('session_busy', 'Attachment preparation is already running')
    const scope = inspectRelativeChainReadOnly(this.home, this.scopeSegments, 'dir')
    if (scope.exists) {
      await rm(scope.path, { recursive: true, force: true })
      await syncDirectory(dirname(scope.path))
    }
    if (!this.deletion) return
    const marker = inspectRelativeChainReadOnly(this.home,
      [...this.deletionDirectorySegments, deletionMarkerName(this.deletion)], 'file')
    if (marker.exists) {
      await rm(marker.path, { force: true })
      await syncDirectory(dirname(marker.path))
    }
  }

  /** Call before conditional Runtime deletion, after verifying the journal identity. */
  async markDeletion(): Promise<boolean> {
    if (!this.deletion) throw new AgentSdkError('invalid_config', 'Only persisted attachment snapshots have a deletion record')
    if (writers.has(this.scope)) throw new AgentSdkError('session_busy', 'Attachment preparation is already running')
    if (!inspectRelativeChainReadOnly(this.home, this.scopeSegments, 'dir').exists) return false
    const name = deletionMarkerName(this.deletion)
    const marker = inspectRelativeChainReadOnly(this.home, [...this.deletionDirectorySegments, name], 'file')
    if (marker.exists) {
      try {
        if (deletionMarkerName(deletionSchema.parse(await readStorageJson(marker.path))) !== name) {
          throw new Error('Attachment deletion identity mismatch')
        }
        await syncStorageChain(this.home, this.deletionDirectorySegments)
      } catch (error) {
        throw new AgentSdkError('session_recovery_failed', 'Invalid attachment deletion marker', error)
      }
      return true
    }
    const directory = ensureSdkDirectoryChain(this.home, this.deletionDirectorySegments)
    const temporary = join(directory, `.delete-${randomUUID()}`)
    try {
      const file = await open(temporary, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify(this.deletion))
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(temporary, marker.path)
      await syncStorageChain(this.home, this.deletionDirectorySegments)
    } finally {
      await rm(temporary, { force: true })
    }
    return true
  }

  /** Marker discovery does not confer permission to delete an existing journal. */
  static async pendingDeletions(options: AttachmentDeletionScope): Promise<string[]> {
    const home = inspectHomeDirReadOnly(options.homeDir, true, 'session_recovery_failed')
    if (!home) return []
    const segments = deletionSegments(options)
    const directory = inspectRelativeChainReadOnly(home, segments, 'dir')
    if (!directory.exists) return []
    const records: string[] = []
    for (const name of (await readdir(directory.path)).filter(value => deletionMarkerPattern.test(value))) {
      const file = inspectRelativeChainReadOnly(home, [...segments, name], 'file')
      if (!file.exists) continue
      try {
        const record = deletionSchema.parse(await readStorageJson(file.path))
        if (deletionMarkerName(record) !== name) throw new Error('Attachment deletion identity mismatch')
        if (record.workspaceBindingKey === options.workspaceBindingKey) records.push(record.logId)
      } catch (error) {
        if (errorCode(error) === 'ENOENT') continue
        throw new AgentSdkError('session_recovery_failed', 'Invalid attachment deletion marker', error)
      }
    }
    return records
  }

  async listPendingRunIds(): Promise<string[]> {
    return (await this.manifests()).filter(({ runId }) => !this.completed(runId)).map(({ runId }) => runId)
  }

  private runName(runId: string): string {
    return `run-${hash(runId)}`
  }

  private completed(runId: string): boolean {
    return inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, this.runName(runId), 'complete'], 'file').exists
  }

  private async manifests(): Promise<Manifest[]> {
    const scope = inspectRelativeChainReadOnly(this.home, this.scopeSegments, 'dir')
    if (!scope.exists) return []
    const names = (await readdir(scope.path)).filter(name => runDirectoryPattern.test(name))
    if (names.length > MAX_SESSION_COUNT) throw new AgentSdkError('session_recovery_failed', 'Attachment manifest count is invalid')
    const manifests: Manifest[] = []
    for (const name of names) {
      const manifest = await this.readManifest(name)
      if (manifest) manifests.push(manifest)
    }
    return manifests
  }

  private async readManifest(directory: string): Promise<Manifest | undefined> {
    const entry = inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, directory], 'dir')
    if (!entry.exists) return undefined
    const checked = inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, directory, 'manifest.json'], 'file')
    try {
      const data = manifestSchema.parse(await readStorageJson(checked.path))
      if (this.runName(data.runId) !== directory) throw new Error('Attachment run identity mismatch')
      return data
    } catch (error) {
      if (errorCode(error) === 'ENOENT' && !inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, directory], 'dir').exists) {
        return undefined
      }
      throw new AgentSdkError('session_recovery_failed', 'Invalid attachment manifest', error)
    }
  }

  private async recoverUnpublished(signal?: AbortSignal): Promise<void> {
    // This scope's persisted session lock is already held by its Runtime; no
    // other process may have an active preparation here. Published runs still
    // require authoritative admission/terminal reconciliation by the owner.
    const scope = inspectRelativeChainReadOnly(this.home, this.scopeSegments, 'dir')
    if (scope.exists) {
      for (const name of (await readdir(scope.path)).filter(value => pendingDirectoryPattern.test(value))) {
        signal?.throwIfAborted()
        const pending = inspectRelativeChainReadOnly(this.home, [...this.scopeSegments, name], 'dir')
        if (pending.exists) await rm(pending.path, { recursive: true, force: true })
      }
    }
    const account = inspectRelativeChainReadOnly(this.home, this.accountSegments, 'dir')
    if (!account.exists) return
    for (const name of (await readdir(account.path)).filter(value => value.startsWith(temporaryScopePrefix))) {
      signal?.throwIfAborted()
      const pid = /^(\d+)-[a-f0-9]{64}$/.exec(name.slice(temporaryScopePrefix.length))?.[1]
      if (!pid || Number(pid) === process.pid) continue
      try {
        process.kill(Number(pid), 0)
      } catch (error) {
        if (errorCode(error) !== 'ESRCH') continue
        const abandoned = inspectRelativeChainReadOnly(this.home, [...this.accountSegments, name], 'dir')
        if (abandoned.exists) await rm(abandoned.path, { recursive: true, force: true })
      }
    }
  }

  private async snapshot(staging: string, input: AttachmentInput, budget: number, signal?: AbortSignal): Promise<StoredAttachment> {
    const id = randomUUID()
    const tmp = join(staging, id)
    let mediaType: StoredAttachment['mediaType'] | undefined
    let size: number
    const output = await open(tmp, 'wx+', 0o600)
    try {
      if (input.kind === 'file') {
        size = await this.copyFile(input.path, output, budget, signal)
      } else {
        size = input.bytes.byteLength
        this.validateSize(size, budget)
        await writeAll(output, input.bytes, signal)
      }
      try {
        mediaType = await identifyAttachment(output, size, signal)
      } catch {
        signal?.throwIfAborted()
        throw new AgentSdkError('invalid_config', 'malformed attachment content')
      }
      signal?.throwIfAborted()
      if (!mediaType) throw new AgentSdkError('invalid_config', 'unsupported attachment content')
      if (mediaType.startsWith('image/') && size > MAX_IMAGE_BYTES) {
        throw new AgentSdkError('invalid_config', 'image exceeds the 20 MiB input limit')
      }
      await output.sync()
    } finally {
      await output.close()
    }
    await rename(tmp, join(staging, `${id}.${extensions[mediaType]}`))
    return { id, mediaType, size, name: input.name ?? '' }
  }

  private validateSize(size: number, budget: number): void {
    if (size <= 0 || size > MAX_DOCUMENT_BYTES || size > budget) {
      throw new AgentSdkError('invalid_config', 'attachment is empty or exceeds the file, run or session input budget')
    }
  }

  private async copyFile(path: string, output: FileHandle, budget: number, signal?: AbortSignal): Promise<number> {
    const selected = await lstat(path)
    if (!selected.isFile()) throw new AgentSdkError('invalid_config', 'source must be a regular local file')
    const canonical = await realpath(path)
    const normalize = (value: string) => process.platform === 'linux' ? value : value.toLowerCase()
    if (this.protectedRoots.some(root => pathContains(normalize(root), normalize(canonical)))) {
      throw new AgentSdkError('invalid_config', 'source file is in protected SDK storage')
    }
    const source = await open(path, READ_FLAGS)
    try {
      const initial = await source.stat()
      if (!initial.isFile() || initial.dev !== selected.dev || initial.ino !== selected.ino ||
          initial.size !== selected.size || initial.mtimeMs !== selected.mtimeMs || initial.ctimeMs !== selected.ctimeMs) {
        throw new AgentSdkError('invalid_config', 'source file changed before it could be copied')
      }
      this.validateSize(initial.size, budget)
      const chunk = Buffer.allocUnsafe(Math.min(initial.size, IO_CHUNK_BYTES))
      let copied = 0
      while (copied < initial.size) {
        signal?.throwIfAborted()
        const { bytesRead } = await source.read(chunk, 0, Math.min(initial.size - copied, chunk.length), copied)
        if (bytesRead === 0) throw new AgentSdkError('invalid_config', 'source file was truncated while copying')
        await writeAll(output, chunk.subarray(0, bytesRead), signal)
        copied += bytesRead
      }
      const final = await source.stat()
      if (final.size !== initial.size || final.mtimeMs !== initial.mtimeMs || final.ctimeMs !== initial.ctimeMs) {
        throw new AgentSdkError('invalid_config', 'source file changed while copying')
      }
      return copied
    } finally {
      await source.close()
    }
  }
}
