import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { getWindowsLocalPathIssue } from '../../../../src/windowsLocalPath.js'
import { randomUUID } from '../utils/crypto.js'
import type { Message } from '../types/message.js'

export class SessionRecoveryError extends Error {
  readonly code = 'session_recovery_failed' as const

  constructor(message: string, cause?: unknown) {
    super(message)
    this.name = 'SessionRecoveryError'
    if (cause !== undefined) {
      ;(this as Error & { cause?: unknown }).cause = cause
    }
  }
}

// Preserve native messages, including tool blocks, image references and compaction metadata.
// Only the fields required by the native message union are interpreted here.
export const MessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('user'),
    message: z.object({
      content: z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())]),
    }).passthrough(),
  }).passthrough(),
  z.object({
    type: z.literal('assistant'),
    message: z.object({
      content: z.union([z.string(), z.array(z.object({ type: z.string() }).passthrough())]),
    }).passthrough(),
  }).passthrough(),
  z.object({ type: z.literal('system'), subtype: z.string().optional(), message: z.string().optional(), level: z.string().optional() }).passthrough(),
  z.object({ type: z.literal('progress'), progress: z.unknown().optional() }).passthrough(),
  z.object({ type: z.literal('attachment'), path: z.string().optional() }).passthrough(),
  z.object({ type: z.literal('hook_result') }).passthrough(),
  z.object({ type: z.literal('tool_use_summary') }).passthrough(),
  z.object({ type: z.literal('tombstone') }).passthrough(),
  z.object({ type: z.literal('grouped_tool_use') }).passthrough(),
])

const ThreadRecoverySchema = z.object({
  version: z.literal(1),
  threadId: z.string(),
  messages: z.array(MessageSchema),
  maxTurns: z.number().int().positive().optional(),
})

function assertSafeRecoveryTarget(file: string): 'exists' | 'missing' {
  const pathIssue = getWindowsLocalPathIssue(file)
  if (pathIssue) {
    throw new SessionRecoveryError(`Unsafe thread recovery path (${file}): ${pathIssue}`)
  }

  const dir = dirname(file)
  try {
    const dirStat = lstatSync(dir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new SessionRecoveryError(`Thread recovery directory must be a real directory: ${dir}`)
    }
  } catch (err) {
    if (err instanceof SessionRecoveryError) throw err
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new SessionRecoveryError(`Cannot access thread recovery directory (${dir}): ${err instanceof Error ? err.message : String(err)}`, err)
    }
  }

  try {
    const fileStat = lstatSync(file)
    if (fileStat.isSymbolicLink()) {
      throw new SessionRecoveryError(`Thread recovery file must not be a symbolic link: ${file}`)
    }
    if (!fileStat.isFile()) {
      throw new SessionRecoveryError(`Thread recovery path must be a regular file: ${file}`)
    }
    return 'exists'
  } catch (err) {
    if (err instanceof SessionRecoveryError) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'missing'
    }
    throw new SessionRecoveryError(`Cannot inspect thread recovery file (${file}): ${err instanceof Error ? err.message : String(err)}`, err)
  }
}

export function assertValidContextForRecovery(messages: readonly Message[]): void {
  const allSeenToolUseIds = new Set<string>()
  const pendingToolUseIds = new Set<string>()
  let openAssistantMsgId: string | undefined

  for (const msg of messages) {
    if (msg.type === 'progress') continue

    if (msg.type === 'system') {
      if (msg.subtype === 'compact_boundary') {
        if (pendingToolUseIds.size > 0) {
          throw new SessionRecoveryError('Cannot persist context checkpoint: unclosed tool_use before compact_boundary')
        }
        openAssistantMsgId = undefined
      }
      continue
    }

    if (
      msg.type === 'attachment' ||
      msg.type === 'hook_result' ||
      msg.type === 'tool_use_summary' ||
      msg.type === 'tombstone' ||
      msg.type === 'grouped_tool_use'
    ) {
      continue
    }

    if (msg.type === 'assistant') {
      const msgRecord = msg.message as { id?: unknown; content?: unknown }
      const msgId = typeof msgRecord.id === 'string' && msgRecord.id.length > 0 ? msgRecord.id : undefined

      if (pendingToolUseIds.size > 0) {
        if (!msgId || msgId !== openAssistantMsgId) {
          throw new SessionRecoveryError('Cannot persist context checkpoint: unanswered tool_use precedes another assistant turn')
        }
      } else {
        openAssistantMsgId = msgId
      }

      if (Array.isArray(msgRecord.content)) {
        for (const block of msgRecord.content) {
          if (typeof block !== 'object' || block === null) continue
          const typedBlock = block as { type?: unknown; id?: unknown }
          if (typedBlock.type !== 'tool_use') continue
          if (typeof typedBlock.id !== 'string' || !typedBlock.id) {
            throw new SessionRecoveryError('Cannot persist context checkpoint: assistant tool_use block missing id')
          }
          if (allSeenToolUseIds.has(typedBlock.id)) {
            throw new SessionRecoveryError(`Cannot persist context checkpoint: duplicate tool_use id ${typedBlock.id}`)
          }
          allSeenToolUseIds.add(typedBlock.id)
          pendingToolUseIds.add(typedBlock.id)
          if (msgId && !openAssistantMsgId) {
            openAssistantMsgId = msgId
          }
        }
      }
      continue
    }

    if (msg.type === 'user') {
      const isMeta = 'isMeta' in msg && msg.isMeta === true
      const content = msg.message.content
      if (Array.isArray(content)) {
        let hasToolResult = false
        for (const block of content) {
          if (typeof block !== 'object' || block === null) continue
          const typedBlock = block as { type?: unknown; tool_use_id?: unknown }
          if (typedBlock.type !== 'tool_result') continue
          hasToolResult = true
          if (typeof typedBlock.tool_use_id !== 'string' || !pendingToolUseIds.has(typedBlock.tool_use_id)) {
            throw new SessionRecoveryError('Cannot persist context checkpoint: orphaned or duplicate tool_result block')
          }
          pendingToolUseIds.delete(typedBlock.tool_use_id)
        }
        if (hasToolResult) {
          if (pendingToolUseIds.size === 0) {
            openAssistantMsgId = undefined
          }
          continue
        }
      }

      if (!isMeta && pendingToolUseIds.size > 0) {
        throw new SessionRecoveryError('Cannot persist context checkpoint: unclosed tool_use precedes user prompt')
      }
    }
  }

  if (pendingToolUseIds.size > 0) {
    throw new SessionRecoveryError('Cannot persist context checkpoint: context ends with unanswered tool_use block')
  }
}

const WIN32_RENAME_LOCK_DELAY = new Int32Array(new SharedArrayBuffer(4))

function renameSyncSafely(fromPath: string, toPath: string): void {
  const maxAttempts = process.platform === 'win32' ? 3 : 1
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      renameSync(fromPath, toPath)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (process.platform === 'win32' && (code === 'EBUSY' || code === 'EPERM') && attempt + 1 < maxAttempts) {
        Atomics.wait(WIN32_RENAME_LOCK_DELAY, 0, 0, 15 * (attempt + 1))
        continue
      }
      throw err
    }
  }
}

export function loadThreadRecovery(file: string, threadId: string) {
  if (assertSafeRecoveryTarget(file) === 'missing') return null

  const openFlags = constants.O_RDONLY | ((constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0)
  let fd: number
  try {
    fd = openSync(file, openFlags)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new SessionRecoveryError(
      `Cannot open thread recovery file safely (${file}): ${err instanceof Error ? err.message : String(err)}`,
      err,
    )
  }

  let content: string
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) {
      throw new SessionRecoveryError(`Thread recovery target is not a regular file: ${file}`)
    }
    content = readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }

  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    throw new SessionRecoveryError(`Invalid JSON in thread recovery file: ${file}`)
  }
  const parsed = ThreadRecoverySchema.safeParse(raw)
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path.join('.') ?? 'root'
    throw new SessionRecoveryError(`Invalid thread recovery field ${field}: ${file}`)
  }
  if (parsed.data.threadId !== threadId) {
    throw new SessionRecoveryError(`Thread recovery file does not belong to thread ${threadId}: ${file}`)
  }
  const messages: Message[] = parsed.data.messages.map(message => message.type === 'user'
    ? { ...message, message: { ...message.message, content: message.message.content } }
    : message)
  assertValidContextForRecovery(messages)
  return { ...parsed.data, messages }
}

export function saveThreadRecovery(file: string, threadId: string, messages: readonly Message[], maxTurns?: number): void {
  // Streaming progress belongs to the replay journal, not the model's conversation context.
  const contextMessages = messages.filter(message => message.type !== 'progress')
  assertValidContextForRecovery(contextMessages)
  assertSafeRecoveryTarget(file)

  const dir = dirname(file)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const dirStat = lstatSync(dir)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new SessionRecoveryError(`Thread recovery directory must be a real directory: ${dir}`)
  }

  const tmp = `${file}.tmp.${randomUUID()}`
  try {
    writeFileSync(tmp, JSON.stringify({ version: 1, threadId, messages: contextMessages, maxTurns }) + '\n', { flag: 'wx', mode: 0o600 })
    renameSyncSafely(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}
