import { createHash } from 'node:crypto'
import { open, readFile, mkdir, rename, unlink, link } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { ConversationForkCheckpointSchema, ConversationForkRequestSchema, ConversationResourceAliasSchema, type ConversationForkCheckpoint, type ConversationForkResult, type ConversationResourceAlias } from '@loom/host-protocol'
import { buildConversationChain, getProjectDir, loadTranscriptFile } from '../../utils/sessionStorage.js'
import { copyConversationResources, verifyConversationResources } from './resources.js'

const MAX_BYTES = 256 * 1024 * 1024
export class ConversationSnapshotError extends Error {
  constructor(readonly code: 'INVALID' | 'STALE' | 'IO' | 'UNSUPPORTED', message: string) { super(message) }
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
async function optionalJson(path: string): Promise<unknown> {
  let content: string
  try { content = await readFile(path, 'utf8') }
  catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined; throw error }
  return JSON.parse(content)
}

/** Read an exact immutable prefix; appends are allowed, rewrites are detected by the digest. */
async function readPrefix(path: string, bytes: number): Promise<Buffer> {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_BYTES) throw new ConversationSnapshotError('INVALID', 'Invalid transcript size')
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    let offset = 0
    while (offset < bytes) {
      const read = await file.read(buffer, offset, bytes - offset, offset)
      if (!read.bytesRead) throw new ConversationSnapshotError('STALE', 'The source transcript was truncated')
      offset += read.bytesRead
    }
    if (buffer.at(-1) !== 10) throw new ConversationSnapshotError('STALE', 'The transcript boundary is incomplete')
    return buffer
  } finally { await file.close() }
}

type Row = Record<string, unknown> & { type: string }
function isRow(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && 'type' in value && typeof value.type === 'string'
}
function parseRow(line: string): Row {
  const value: unknown = JSON.parse(line)
  if (!isRow(value)) throw new ConversationSnapshotError('INVALID', 'Invalid transcript entry')
  return value
}
function rows(bytes: Buffer): Row[] {
  return bytes.toString('utf8').split('\n').filter(Boolean).map(parseRow)
}

function validateClosedConversationChain(
  loaded: Awaited<ReturnType<typeof loadTranscriptFile>>,
  leafMessageUuid: string,
  anchorMessageId: string,
) {
  const leaf = [...loaded.messages.values()].find(message => message.uuid === leafMessageUuid)
  if (!leaf || leaf.type !== 'assistant' || leaf.isSidechain || leaf.message.id !== anchorMessageId) {
    throw new ConversationSnapshotError('STALE', 'The selected completed turn is unavailable')
  }
  const chain = buildConversationChain(loaded.messages, leaf)
  if (!chain.length || chain.at(-1)?.uuid !== leafMessageUuid) {
    throw new ConversationSnapshotError('INVALID', 'The conversation chain does not end at the checkpoint')
  }
  const messageIds = new Set<string>(chain.map(message => message.uuid))
  if (chain[0]?.parentUuid !== null || chain.some(message => message.parentUuid && !messageIds.has(message.parentUuid))) {
    throw new ConversationSnapshotError('INVALID', 'The conversation contains an incomplete parent chain')
  }
  const uses = new Set<string>(), results = new Set<string>()
  for (const message of chain) {
    if (message.type !== 'assistant' && message.type !== 'user') continue
    const content = message.message.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block.type === 'tool_use') uses.add(block.id)
      if (block.type === 'tool_result') results.add(block.tool_use_id)
    }
  }
  if ([...uses].some(id => !results.has(id)) || [...results].some(id => !uses.has(id))) {
    throw new ConversationSnapshotError('INVALID', 'The checkpoint contains an unfinished tool call')
  }
  return { leaf, chain, messageIds, uses }
}

/** Validate the new native-resume boundary before the tolerant loader runs hooks or repairs history. */
export async function validateConversationTranscriptForResume(cwd: string, engineSessionId: string): Promise<void> {
  const path = join(getProjectDir(cwd.normalize('NFC')), `${engineSessionId}.jsonl`)
  const file = await open(path, 'r')
  try {
    const size = (await file.stat()).size
    if (size <= 0 || size > MAX_BYTES) throw new ConversationSnapshotError('INVALID', 'Invalid transcript size')
    const stream = file.createReadStream({ start: 0, end: size - 1, autoClose: false })
    let observed = 0, lastByte: number | undefined
    stream.on('data', (chunk: Buffer) => { observed += chunk.length; lastByte = chunk.at(-1) })
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        if (line) parseRow(line)
      }
    } finally { lines.close(); stream.destroy() }
    if (observed !== size || lastByte !== 10) throw new ConversationSnapshotError('STALE', 'The transcript boundary is incomplete')
  } finally { await file.close() }

  // Use native compact, snip and legacy-progress relinks before checking parent links.
  const { messages } = await loadTranscriptFile(path, { keepAllLeaves: true })
  const validated = new Set<string>()
  for (const message of messages.values()) {
    if (message.isSidechain) continue
    if (message.sessionId !== engineSessionId) throw new ConversationSnapshotError('INVALID', 'Transcript session identity mismatch')
    const visiting = new Set<string>()
    let current: typeof message | undefined = message
    while (current && !validated.has(current.uuid)) {
      if (visiting.has(current.uuid)) throw new ConversationSnapshotError('INVALID', 'The conversation contains a parent cycle')
      visiting.add(current.uuid)
      if (!current.parentUuid) break
      const parent = messages.get(current.parentUuid)
      if (!parent) throw new ConversationSnapshotError('INVALID', 'The conversation contains an incomplete parent chain')
      current = parent
    }
    for (const id of visiting) validated.add(id)
  }
}

/** Must be called only after the complete turn's writes have been flushed. */
export async function captureConversationCheckpoint(input: {
  path: string; engineSessionId: string; turnId: string; leafMessageUuid: string; anchorMessageId: string
}): Promise<ConversationForkCheckpoint> {
  let size = 0
  let hexDigest = ''
  const file = await open(input.path, 'r')
  try {
    size = (await file.stat()).size
    if (size <= 0 || size > MAX_BYTES) throw new ConversationSnapshotError('INVALID', 'Invalid transcript size')
    const stream = file.createReadStream({ start: 0, end: size - 1, autoClose: false })
    const hash = createHash('sha256')
    let observed = 0, lastByte: number | undefined, leaf: Row | undefined
    stream.on('data', (chunk: Buffer) => { hash.update(chunk); observed += chunk.length; lastByte = chunk.at(-1) })
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        if (!line) continue
        const entry = parseRow(line)
        if (entry.uuid === input.leafMessageUuid) leaf = entry
      }
    } finally { lines.close(); stream.destroy() }
    if (observed !== size || lastByte !== 10) throw new ConversationSnapshotError('STALE', 'The transcript boundary is incomplete')
    if (!leaf || leaf.type !== 'assistant' || leaf.isSidechain || leaf.sessionId !== input.engineSessionId) throw new ConversationSnapshotError('STALE', 'The completed assistant message was not persisted')
    if (!leaf.message || typeof leaf.message !== 'object' || !('id' in leaf.message) || leaf.message.id !== input.anchorMessageId) throw new ConversationSnapshotError('INVALID', 'The assistant anchor does not match the persisted message')
    hexDigest = hash.digest('hex')
  } finally { await file.close() }
  const loaded = await loadTranscriptFile(input.path, { keepAllLeaves: true })
  validateClosedConversationChain(loaded, input.leafMessageUuid, input.anchorMessageId)
  return ConversationForkCheckpointSchema.parse({ version: 1, engineSessionId: input.engineSessionId, turnId: input.turnId,
    leafMessageUuid: input.leafMessageUuid, anchorMessageId: input.anchorMessageId, transcriptBytes: size, sha256: hexDigest })
}

/** Creates only archive files. Does not load settings, run hooks, start MCP, or submit a model turn. */
export async function forkConversationSnapshot(cwd: string, raw: unknown): Promise<ConversationForkResult> {
  const parsed = ConversationForkRequestSchema.safeParse(raw)
  if (!parsed.success) throw new ConversationSnapshotError('INVALID', 'Invalid conversation fork request')
  const request = parsed.data
  const { checkpoint, operationId } = request
  if (operationId.toLowerCase() === checkpoint.engineSessionId.toLowerCase()) throw new ConversationSnapshotError('INVALID', 'A fork must have a new engine identity')
  const directory = getProjectDir(cwd.normalize('NFC'))
  const destination = join(directory, `${operationId}.jsonl`)
  const receiptPath = join(directory, `${operationId}.fork.json`)
  const requestHash = digest(Buffer.from(JSON.stringify(request)))
  const saved = await optionalJson(receiptPath)
  if (saved !== undefined) {
    if (!saved || typeof saved !== 'object' || !('requestHash' in saved) || saved.requestHash !== requestHash || !('checkpoint' in saved)) throw new ConversationSnapshotError('INVALID', 'The operation ID belongs to another fork')
    const result = ConversationForkCheckpointSchema.parse(saved.checkpoint)
    if (result.engineSessionId !== operationId) throw new ConversationSnapshotError('INVALID', 'Fork receipt identity mismatch')
    const resourceAliases = 'resourceAliases' in saved ? ConversationResourceAliasSchema.array().max(4000).parse(saved.resourceAliases) : []
    const ancestorCheckpoints = 'ancestorCheckpoints' in saved && Array.isArray(saved.ancestorCheckpoints)
      ? ConversationForkCheckpointSchema.array().max(2000).parse(saved.ancestorCheckpoints)
      : []
    // A child may already have continued; only its original prefix must still match.
    if (digest(await readPrefix(destination, result.transcriptBytes)) !== result.sha256) throw new ConversationSnapshotError('STALE', 'The fork transcript changed')
    await verifyConversationResources(directory, operationId, resourceAliases)
    return {
      engineSessionId: operationId,
      checkpoint: result,
      ...(resourceAliases.length ? { resourceAliases } : {}),
      ...(ancestorCheckpoints.length ? { ancestorCheckpoints } : {}),
    }
  }
  let bytes: Buffer
  try { bytes = await readPrefix(join(directory, `${checkpoint.engineSessionId}.jsonl`), checkpoint.transcriptBytes) }
  catch (error) { if (error instanceof ConversationSnapshotError) throw error; throw new ConversationSnapshotError('STALE', 'The source transcript is unavailable') }
  if (digest(bytes) !== checkpoint.sha256) throw new ConversationSnapshotError('STALE', 'The source transcript changed since this turn completed')
  const entries = rows(bytes)
  let inherited: ConversationResourceAlias[] = []
  const sourceReceipt = await optionalJson(join(directory, `${checkpoint.engineSessionId}.fork.json`))
  if (sourceReceipt !== undefined) {
    if (!sourceReceipt || typeof sourceReceipt !== 'object' || !('checkpoint' in sourceReceipt)) throw new ConversationSnapshotError('INVALID', 'Invalid source fork receipt')
    const parentCheckpoint = ConversationForkCheckpointSchema.parse(sourceReceipt.checkpoint)
    if (parentCheckpoint.engineSessionId !== checkpoint.engineSessionId) throw new ConversationSnapshotError('INVALID', 'Source fork receipt identity mismatch')
    inherited = 'resourceAliases' in sourceReceipt ? ConversationResourceAliasSchema.array().max(4000).parse(sourceReceipt.resourceAliases) : []
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.fork-${randomUUID()}.jsonl`)
  const receiptTemporary = join(directory, `.fork-${randomUUID()}.json`)
  try {
    const staged = await open(temporary, 'wx', 0o600)
    try { await staged.writeFile(bytes); await staged.sync() } finally { await staged.close() }
    // Native loading handles compact boundaries, preserved segments, snips and parallel tool DAGs.
    const loaded = await loadTranscriptFile(temporary, { keepAllLeaves: true })
    const { leaf, chain, messageIds, uses } = validateClosedConversationChain(loaded, checkpoint.leafMessageUuid, checkpoint.anchorMessageId)
    // Print-mode resume does not reconstruct the REPL's replacement state. Materialize the
    // exact recorded tool previews into structured tool_result blocks, preserving their bytes.
    const replacements = loaded.contentReplacements.get(leaf.sessionId) ?? []
    const toolPreviews = new Map(replacements.flatMap(record => record.kind === 'tool-result' ? [[record.toolUseId, record.replacement] as const] : []))
    const projected = new Map<string, (typeof chain)[number]>(chain.map(message => {
      if (message.type !== 'user' || !Array.isArray(message.message.content)) return [message.uuid, message] as const
      const content = message.message.content.map(block => block.type === 'tool_result' && toolPreviews.has(block.tool_use_id)
        ? { ...block, content: toolPreviews.get(block.tool_use_id)! } : block)
      return [message.uuid, { ...message, message: { ...message.message, content } }] as const
    }))
    const lastBoundaryEntryIndex = entries.findLastIndex(
      entry => entry.type === 'system' && entry.subtype === 'compact_boundary' && typeof entry.uuid === 'string' && messageIds.has(entry.uuid),
    )
    const output: unknown[] = []
    for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
      const entry = entries[entryIndex]!
      if (typeof entry.uuid === 'string' && messageIds.has(entry.uuid)) {
        const message = projected.get(entry.uuid)
        if (!message) throw new ConversationSnapshotError('INVALID', 'The selected transcript entry is unavailable')
        output.push({ ...message, sessionId: operationId, isSidechain: false })
      } else if (entry.type === 'content-replacement' && !entry.agentId && Array.isArray(entry.replacements)) {
        const replacements = entry.replacements.filter((replacement: unknown) => {
          if (!replacement || typeof replacement !== 'object') throw new ConversationSnapshotError('INVALID', 'Invalid content replacement metadata')
          if ('kind' in replacement && replacement.kind === 'tool-result' && 'toolUseId' in replacement) return typeof replacement.toolUseId === 'string' && uses.has(replacement.toolUseId)
          if ('kind' in replacement && replacement.kind === 'image-context' && 'messageUuid' in replacement) return typeof replacement.messageUuid === 'string' && messageIds.has(replacement.messageUuid)
          throw new ConversationSnapshotError('UNSUPPORTED', 'Unsupported content replacement metadata')
        })
        if (replacements.length) output.push({ type: entry.type, sessionId: operationId, replacements })
      } else if (entry.type === 'marble-origami-commit' || entry.type === 'marble-origami-snapshot') {
        if (entryIndex < lastBoundaryEntryIndex) continue
        // This build has no context-collapse restore implementation. Never silently lose it.
        throw new ConversationSnapshotError('UNSUPPORTED', 'Context-collapse snapshots are not supported by this build')
      } else if (entry.type === 'agent-setting' && entry.sessionId === checkpoint.engineSessionId) {
        output.push({ ...entry, sessionId: operationId })
      }
    }
    const lineBuffers: Buffer[] = []
    const messageEndBytes = new Map<string, number>()
    let cumulativeBytes = 0
    const seenUses = new Set<string>(), seenResults = new Set<string>()
    const ancestorCandidates = new Map<string, { uuid: string; anchorMessageId: string; bytes: number }>()
    for (const item of output) {
      const lineBuf = Buffer.from(JSON.stringify(item) + '\n')
      lineBuffers.push(lineBuf)
      cumulativeBytes += lineBuf.length
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.uuid === 'string' && messageIds.has(row.uuid)) {
        messageEndBytes.set(row.uuid, cumulativeBytes)
      }
      if ((row.type === 'assistant' || row.type === 'user') && row.message && typeof row.message === 'object') {
        const msgObj = row.message as { id?: unknown; content?: unknown }
        if (Array.isArray(msgObj.content)) {
          for (const block of msgObj.content) {
            if (!block || typeof block !== 'object') continue
            const b = block as { type?: unknown; id?: unknown; tool_use_id?: unknown; text?: unknown }
            if (b.type === 'tool_use' && typeof b.id === 'string') seenUses.add(b.id)
            if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') seenResults.add(b.tool_use_id)
          }
          if (
            row.type === 'assistant' &&
            typeof row.uuid === 'string' &&
            row.uuid !== checkpoint.leafMessageUuid &&
            typeof msgObj.id === 'string' &&
            msgObj.id.length > 0 &&
            msgObj.id !== checkpoint.anchorMessageId &&
            msgObj.content.some(
              block =>
                Boolean(block) &&
                typeof block === 'object' &&
                (block as { type?: unknown }).type === 'text' &&
                typeof (block as { text?: unknown }).text === 'string' &&
                Boolean((block as { text: string }).text.trim()),
            ) &&
            seenUses.size === seenResults.size &&
            [...seenUses].every(id => seenResults.has(id))
          ) {
            ancestorCandidates.set(msgObj.id, {
              uuid: row.uuid,
              anchorMessageId: msgObj.id,
              bytes: cumulativeBytes,
            })
          }
        }
      }
    }
    const forkBytes = Buffer.concat(lineBuffers)
    // 压缩保留段的逻辑父节点可能物理写在旧消息后方；不以缺失该父链的前缀覆盖原有效检查点。
    // chain 是根到叶顺序，累积每条消息及其祖先所需的最大物理行末，仍允许后续完整前缀重定基。
    const requiredPrefixBytes = new Map<string, number>()
    for (const message of chain) {
      const parentBytes = message.parentUuid ? requiredPrefixBytes.get(message.parentUuid) ?? Infinity : 0
      requiredPrefixBytes.set(message.uuid, Math.max(messageEndBytes.get(message.uuid) ?? Infinity, parentBytes))
    }
    const ancestorCheckpoints: ConversationForkCheckpoint[] = [...ancestorCandidates.values()]
      .filter(candidate => (requiredPrefixBytes.get(candidate.uuid) ?? Infinity) <= candidate.bytes)
      .slice(-2000)
      .map(candidate =>
        ConversationForkCheckpointSchema.parse({
          version: 1,
          engineSessionId: operationId,
          turnId: candidate.uuid,
          leafMessageUuid: candidate.uuid,
          anchorMessageId: candidate.anchorMessageId,
          transcriptBytes: candidate.bytes,
          sha256: digest(forkBytes.subarray(0, candidate.bytes)),
        }),
      )
    const resourceAliases = await copyConversationResources({ directory, sourceEngineId: checkpoint.engineSessionId, childEngineId: operationId, chain: [...projected.values()], inherited })
    const childCheckpoint = ConversationForkCheckpointSchema.parse({ ...checkpoint, engineSessionId: operationId, transcriptBytes: forkBytes.length, sha256: digest(forkBytes) })
    const complete = await open(temporary, 'w', 0o600)
    try { await complete.writeFile(forkBytes); await complete.sync() } finally { await complete.close() }
    // The exclusive destination is the operation lock. Never overwrite another session.
    try {
      await link(temporary, destination)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      if (digest(await readFile(destination)) !== childCheckpoint.sha256) throw new ConversationSnapshotError('INVALID', 'The fork destination already exists with different contents')
    }
    const receipt = await open(receiptTemporary, 'wx', 0o600)
    try {
      await receipt.writeFile(
        JSON.stringify({
          requestHash,
          sourceEngineSessionId: checkpoint.engineSessionId,
          checkpoint: childCheckpoint,
          ...(ancestorCheckpoints.length ? { ancestorCheckpoints } : {}),
          resourceAliases,
        }),
      )
      await receipt.sync()
    } finally { await receipt.close() }
    await rename(receiptTemporary, receiptPath)
    return {
      engineSessionId: operationId,
      checkpoint: childCheckpoint,
      ...(resourceAliases.length ? { resourceAliases } : {}),
      ...(ancestorCheckpoints.length ? { ancestorCheckpoints } : {}),
    }
  } finally {
    await unlink(temporary).catch(() => {})
    await unlink(receiptTemporary).catch(() => {})
  }
}
