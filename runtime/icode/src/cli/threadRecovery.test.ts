import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadThreadRecovery, saveThreadRecovery } from './threadRecovery.js'
import type { Message } from '../types/message.js'

describe('native thread context checkpoints', () => {
  let root: string
  let file: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'loom-thread-recovery-')); file = join(root, 'context.json') })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('round-trips native tool blocks, images, compaction metadata and turn limits', () => {
    const messages: Message[] = [
      { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 100 } },
      { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'image-data', media_type: 'image/png' } }, { type: 'text', text: 'look at this' }] } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/tmp/file' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'file contents' }] } },
    ]
    saveThreadRecovery(file, 'thread-1', messages, 4)
    expect(loadThreadRecovery(file, 'thread-1')).toEqual({ version: 1, threadId: 'thread-1', messages, maxTurns: 4 })
  })

  it('replaces the complete context after compaction instead of appending an old prefix', () => {
    saveThreadRecovery(file, 'thread-1', [{ type: 'user', message: { content: 'old context' } }])
    const compacted: Message[] = [{ type: 'user', isCompactSummary: true, message: { content: 'compact summary' } }]
    saveThreadRecovery(file, 'thread-1', compacted)
    expect(loadThreadRecovery(file, 'thread-1')?.messages).toEqual(compacted)
  })

  it('keeps streaming progress in the replay journal instead of growing the model checkpoint', () => {
    const user: Message = { type: 'user', message: { content: 'user context' } }
    saveThreadRecovery(file, 'thread-1', [user, { type: 'progress', progress: 'output'.repeat(20_000) }])
    expect(loadThreadRecovery(file, 'thread-1')?.messages).toEqual([user])
    expect(readFileSync(file).byteLength).toBeLessThan(1_000)
  })

  it('rejects corrupt context and a mismatched thread without overwriting the file', () => {
    writeFileSync(file, '{"unfinished":')
    expect(() => loadThreadRecovery(file, 'thread-1')).toThrow('Invalid JSON')
    expect(readFileSync(file, 'utf8')).toBe('{"unfinished":')
    saveThreadRecovery(file, 'thread-1', [])
    const saved = readFileSync(file, 'utf8')
    expect(() => loadThreadRecovery(file, 'other-thread')).toThrow('does not belong')
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('rejects dangling or duplicate tool_use pairing when loading a checkpoint', () => {
    const danglingPayload = JSON.stringify({
      version: 1,
      threadId: 'thread-1',
      messages: [
        { type: 'user', message: { role: 'user', content: 'hi' } },
        { type: 'assistant', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_dangling', name: 'Read', input: {} }] } },
      ],
    })
    writeFileSync(file, danglingPayload)
    expect(() => loadThreadRecovery(file, 'thread-1')).toThrow('unanswered tool_use')
    expect(readFileSync(file, 'utf8')).toBe(danglingPayload)

    const dupPayload = JSON.stringify({
      version: 1,
      threadId: 'thread-1',
      messages: [
        { type: 'user', message: { role: 'user', content: 'hi' } },
        { type: 'assistant', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_dup', name: 'Read', input: {} }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_dup', content: 'ok' }] } },
        { type: 'assistant', message: { id: 'a2', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_dup', name: 'Read', input: {} }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_dup', content: 'ok2' }] } },
      ],
    })
    writeFileSync(file, dupPayload)
    expect(() => loadThreadRecovery(file, 'thread-1')).toThrow('duplicate tool_use id')
  })
})
