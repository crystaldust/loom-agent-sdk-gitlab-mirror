import { constants } from 'node:fs'
import { open, lstat, realpath, mkdir, link, unlink } from 'node:fs/promises'
import { join, relative, sep, basename, dirname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import type { ConversationResourceAlias } from '@loom/host-protocol'
import type { TranscriptMessage } from '../../types/logs.js'

const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_BYTES = 256 * 1024 * 1024
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const McpResourceOutputSchema = z.object({ contents: z.array(z.object({ blobSavedTo: z.string().optional() })) })
export class ConversationResourceError extends Error {
  readonly code = 'INVALID'
}

function managedPath(directory: string, path: string, engineId?: string): boolean {
  const parts = relative(directory, path).split(sep)
  return parts.length === 3 && UUID.test(parts[0] ?? '') && (!engineId || parts[0] === engineId)
    && ((parts[1] === 'tool-results' && /^[a-z0-9_-]{1,200}\.[a-z0-9]{1,10}$/i.test(parts[2] ?? ''))
      || (parts[1] === 'user-inputs' && /^[a-f0-9]{32}\.txt$/.test(parts[2] ?? '')))
}

/** Only parse formats emitted by the kernel's managed-output adapters, plus managed paths cited in compact summaries. */
function resourceReferences(
  chain: readonly TranscriptMessage[],
  directory: string,
): { strict: Set<string>; summaryCandidates: Set<string> } {
  const strict = new Set<string>()
  const summaryCandidates = new Set<string>()
  const escapedDir = directory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const summaryPathPattern = new RegExp(
    `${escapedDir}[\\\\/][a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}[\\\\/](?:tool-results[\\\\/][a-z0-9_-]{1,200}\\.[a-z0-9]{1,10}|user-inputs[\\\\/][a-f0-9]{32}\\.txt)`,
    'gi',
  )
  const toolText = (text: string) => {
    if (text.startsWith('{')) {
      // ReadMcpResource serializes its result; do not extract paths from JSON quotes.
      let value: unknown
      try { value = JSON.parse(text) } catch { /* A WebFetch JSON summary may have a trailing binary notice. */ }
      if (value !== undefined) {
        const output = McpResourceOutputSchema.safeParse(value)
        if (output.success) for (const content of output.data.contents) {
          if (content.blobSavedTo) strict.add(content.blobSavedTo)
        }
        return
      }
    }
    if (text.startsWith('<persisted-output>\n')) {
      const match = /^<persisted-output>\n[^\n]*Full output saved to: ([^\n]+)\n/.exec(text)
      if (!match?.[1]) throw new ConversationResourceError('The persisted tool output has no recognized file reference')
      strict.add(match[1])
    }
    const large = /^Error: result \([^\n]*Output has been saved to ([^\n]+)\.\n/.exec(text)
    if (large?.[1]) strict.add(large[1])
    const binary = /(?:^|\n)\[Binary content \([^\n]*\) also saved to ([^\n]+)\]$/.exec(text)
      ?? /(?:^|\n)[^\n]*Binary content \([^\n]*\) saved to ([^\n]+)$/.exec(text)
    if (binary?.[1]) strict.add(binary[1])
  }
  const userText = (text: string, isCompactSummary?: boolean) => {
    const offload = /<persisted-output>\nThe user's message was too large[^\n]*The complete content has been saved to ([^\n]+)\.\n/.exec(text)
    if (offload?.[1]) strict.add(offload[1])
    if (isCompactSummary) {
      for (const match of text.matchAll(summaryPathPattern)) {
        if (match[0]) summaryCandidates.add(match[0].replace(/[\\/]/g, sep))
      }
    }
  }
  for (const message of chain) {
    if (message.type !== 'user') continue
    const isSummary = Boolean(message.isCompactSummary)
    if (typeof message.message.content === 'string') { userText(message.message.content, isSummary); continue }
    for (const block of message.message.content) {
      if (block.type === 'text') userText(block.text, isSummary)
      if (block.type !== 'tool_result') continue
      const texts = typeof block.content === 'string' ? [block.content] : (block.content ?? []).flatMap(item => item.type === 'text' ? [item.text] : [])
      for (const text of texts) toolText(text)
    }
  }
  return { strict, summaryCandidates }
}

async function checkedFile(directory: string, engineId: string, path: string) {
  if (!managedPath(directory, path, engineId)) throw new ConversationResourceError('The resource does not belong to its native session')
  const engineRoot = join(directory, engineId), root = dirname(path)
  for (const parent of [engineRoot, root]) {
    const stat = await lstat(parent)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ConversationResourceError('Managed tool output directory is not a regular directory')
  }
  const stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) throw new ConversationResourceError('Managed tool output is invalid or exceeds 64 MiB')
  const expectedRoot = await realpath(root), actual = await realpath(path)
  if (actual !== join(expectedRoot, basename(path))) throw new ConversationResourceError('Managed tool output escaped its directory')
  return stat
}

export async function verifyConversationResources(directory: string, engineId: string, aliases: readonly ConversationResourceAlias[]): Promise<void> {
  for (const path of new Set(aliases.map(alias => alias.currentPath))) {
    if (!managedPath(directory, path, engineId)) throw new ConversationResourceError('The fork resource does not belong to its session')
    await checkedFile(directory, engineId, path)
  }
}

/** Copy selected managed outputs and offloaded user input. Historical text stays unchanged. */
export async function copyConversationResources(input: {
  directory: string; sourceEngineId: string; childEngineId: string; chain: readonly TranscriptMessage[]; inherited: readonly ConversationResourceAlias[]
}): Promise<ConversationResourceAlias[]> {
  const { directory, sourceEngineId, childEngineId, chain, inherited } = input
  const selected = new Map<string, Set<string>>()
  const inheritedByPath = new Map(inherited.map(alias => [alias.originalPath, alias]))
  const { strict, summaryCandidates } = resourceReferences(chain, directory)
  for (const referenced of strict) {
    if (!managedPath(directory, referenced)) throw new ConversationResourceError('The persisted resource reference is outside the managed native directories')
    const alias = inheritedByPath.get(referenced) ?? { originalPath: referenced, currentPath: referenced }
    if (!managedPath(directory, alias.currentPath, sourceEngineId)) throw new ConversationResourceError('The persisted resource mapping is unavailable')
    const originals = selected.get(alias.currentPath) ?? new Set<string>()
    originals.add(alias.originalPath); originals.add(alias.currentPath)
    selected.set(alias.currentPath, originals)
  }
  for (const candidate of summaryCandidates) {
    if (strict.has(candidate) || !managedPath(directory, candidate)) continue
    const alias = inheritedByPath.get(candidate) ?? { originalPath: candidate, currentPath: candidate }
    if (!managedPath(directory, alias.currentPath, sourceEngineId)) continue
    try {
      const stat = await lstat(alias.currentPath)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
    } catch {
      continue
    }
    const originals = selected.get(alias.currentPath) ?? new Set<string>()
    originals.add(alias.originalPath); originals.add(alias.currentPath)
    selected.set(alias.currentPath, originals)
  }
  if (selected.size === 0) return []
  let total = 0
  const sources = []
  for (const [path, originals] of selected) {
    const stat = await checkedFile(directory, sourceEngineId, path)
    total += stat.size
    if (total > MAX_TOTAL_BYTES) throw new ConversationResourceError('Managed tool outputs exceed the 256 MiB fork limit')
    sources.push({ path, originals, stat })
  }
  const targetRoots = new Set(sources.map(source => join(directory, childEngineId, basename(dirname(source.path)))))
  for (const directoryPath of [join(directory, childEngineId), ...targetRoots]) {
    try { await mkdir(directoryPath, { mode: 0o700 }) }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error }
    const stat = await lstat(directoryPath)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new ConversationResourceError('The fork resource directory is not a regular directory')
  }
  const aliases: ConversationResourceAlias[] = []
  for (const { path, originals, stat } of sources) {
    const targetRoot = join(directory, childEngineId, basename(dirname(path)))
    const target = join(targetRoot, basename(path)), temporary = join(targetRoot, `.fork-${randomUUID()}`)
    const source = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const opened = await source.stat()
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size || opened.mtimeMs !== stat.mtimeMs) throw new ConversationResourceError('The source tool output changed before copying')
      await checkedFile(directory, sourceEngineId, path)
      const output = await open(temporary, 'wx', 0o600)
      const hash = createHash('sha256')
      try {
        const buffer = Buffer.alloc(256 * 1024)
        let offset = 0
        while (offset < stat.size) {
          const read = await source.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset)
          if (!read.bytesRead) throw new ConversationResourceError('The source tool output was truncated')
          const chunk = buffer.subarray(0, read.bytesRead)
          hash.update(chunk); await output.writeFile(chunk); offset += read.bytesRead
        }
        const after = await source.stat()
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new ConversationResourceError('The source tool output changed during copying')
        await output.sync()
      } finally { await output.close() }
      try { await link(temporary, target) }
      catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
        await checkedFile(directory, childEngineId, target)
        const existing = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
        try {
          const previous = createHash('sha256').update(await existing.readFile()).digest('hex')
          if (previous !== hash.digest('hex')) throw new ConversationResourceError('The fork resource destination already has different contents')
        } finally { await existing.close() }
      }
      for (const originalPath of originals) aliases.push({ originalPath, currentPath: target })
      if (aliases.length > 4000) throw new ConversationResourceError('Managed tool output aliases exceed the fork limit')
    } finally { await source.close(); await unlink(temporary).catch(() => {}) }
  }
  return aliases
}
