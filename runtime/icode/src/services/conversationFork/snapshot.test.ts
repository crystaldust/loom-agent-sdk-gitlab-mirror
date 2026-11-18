import { afterEach, expect, test } from 'bun:test'
import { mkdtemp, mkdir, writeFile, readFile, appendFile, rm, unlink, realpath, symlink, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { ConversationForkReplySchema } from '@loom/host-protocol'
import { captureConversationCheckpoint, forkConversationSnapshot } from './snapshot.js'
import { getProjectDir, loadTranscriptFile, buildConversationChain } from '../../utils/sessionStorage.js'
import { getBinaryBlobSavedMessage } from '../../utils/mcpOutputStorage.js'

const roots: string[] = []
const cliEntry = fileURLToPath(new URL('../../bootstrap-entry.ts', import.meta.url))
const previousConfig = process.env.LOOM_CONFIG_DIR
afterEach(async () => {
  if (previousConfig === undefined) delete process.env.LOOM_CONFIG_DIR; else process.env.LOOM_CONFIG_DIR = previousConfig
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(suffix?: string) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'conversation-fork-'))); roots.push(base)
  const root = suffix ? join(base, suffix) : base
  if (suffix) await mkdir(root)
  const configDir = join(base, 'config')
  process.env.LOOM_CONFIG_DIR = configDir
  const engineSessionId = randomUUID(), first = randomUUID(), tool = randomUUID(), result = randomUUID(), last = randomUUID()
  const directory = getProjectDir(root.normalize('NFC')); await mkdir(directory, { recursive: true })
  const stamp = { sessionId: engineSessionId, isSidechain: false, timestamp: new Date().toISOString(), cwd: root }
  const entries = [
    { ...stamp, type: 'user', uuid: first, parentUuid: null, message: { role: 'user', content: 'ORIGINAL_PROMPT' } },
    { ...stamp, type: 'assistant', uuid: tool, parentUuid: first, message: { id: 'model-tool', role: 'assistant', content: [{ type: 'tool_use', id: 'call-1', name: 'Read', input: { file_path: 'shared.txt' } }] } },
    { ...stamp, type: 'user', uuid: result, parentUuid: tool, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'FULL_TOOL_RESULT' }] } },
    { type: 'content-replacement', sessionId: engineSessionId, replacements: [{ kind: 'tool-result', toolUseId: 'call-1', replacement: 'PRESERVED_PREVIEW' }] },
    { ...stamp, type: 'assistant', uuid: last, parentUuid: result, message: { id: 'model-last', role: 'assistant', content: [{ type: 'text', text: 'COMPLETE_ANSWER' }] } },
    { type: 'queue-operation', sessionId: engineSessionId, operation: 'enqueue', content: 'MUST_NOT_RESUME_TASK' },
    { type: 'worktree-state', sessionId: engineSessionId, worktreeSession: { worktreePath: '/source-owned' } },
  ]
  const path = join(directory, `${engineSessionId}.jsonl`)
  await writeFile(path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
  const checkpoint = await captureConversationCheckpoint({ path, engineSessionId, turnId: 'turn-1', leafMessageUuid: last, anchorMessageId: 'model-last' })
  return { root, configDir, path, directory, engineSessionId, entries, checkpoint, last }
}

async function resourceFixture(format: 'preview' | 'webfetch' | 'webfetch-json' | 'mcp' | 'mcp-text' = 'preview') {
  const f = await fixture()
  const resourceRoot = join(f.directory, f.engineSessionId, 'tool-results'), resource = join(resourceRoot, format === 'preview' ? 'call-1.txt' : 'binary-1.pdf')
  await mkdir(resourceRoot, { recursive: true })
  await writeFile(resource, format === 'preview' ? 'PERSISTED_NATIVE_TOOL_OUTPUT' : Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff]))
  const preview = format === 'webfetch' || format === 'webfetch-json'
    ? `${format === 'webfetch-json' ? '{"title":"summary"}' : 'PDF summary'}\n\n[Binary content (application/pdf, 1 KB) also saved to ${resource}]`
    : format === 'mcp'
      ? JSON.stringify({ contents: [{ uri: 'file:///report.pdf', mimeType: 'application/pdf', blobSavedTo: resource,
          text: getBinaryBlobSavedMessage(resource, 'application/pdf', 1024, '[Resource from documents at file:///report.pdf] ') }] })
      : format === 'mcp-text' ? getBinaryBlobSavedMessage(resource, 'application/pdf', 1024, '[Resource from documents] ')
        : `<persisted-output>\nOutput too large (128 KB). Full output saved to: ${resource}\n\nPreview: preserved\n</persisted-output>`
  await writeFile(f.path, f.entries.map(entry => JSON.stringify('replacements' in entry
    ? { ...entry, replacements: [{ kind: 'tool-result', toolUseId: 'call-1', replacement: preview }] } : entry)).join('\n') + '\n')
  f.checkpoint = await captureConversationCheckpoint({ path: f.path, engineSessionId: f.engineSessionId, turnId: 'turn-1', leafMessageUuid: f.last, anchorMessageId: 'model-last' })
  return { ...f, resourceRoot, resource }
}

test('forks managed tool outputs independently and carries ancestor aliases through another fork', async () => {
  const f = await resourceFixture()
  const first = await forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })
  const firstAlias = first.resourceAliases?.find(alias => alias.originalPath === f.resource)
  expect(firstAlias).toBeDefined()
  if (!firstAlias) throw new Error('missing first alias')
  expect(await readFile(firstAlias.currentPath, 'utf8')).toBe('PERSISTED_NATIVE_TOOL_OUTPUT')
  await rm(join(f.directory, f.engineSessionId), { recursive: true }); await unlink(f.path)
  const second = await forkConversationSnapshot(f.root, { checkpoint: first.checkpoint, operationId: randomUUID() })
  const ancestorAlias = second.resourceAliases?.find(alias => alias.originalPath === f.resource)
  const parentAlias = second.resourceAliases?.find(alias => alias.originalPath === firstAlias.currentPath)
  expect(ancestorAlias?.currentPath).toBe(parentAlias?.currentPath)
  if (!ancestorAlias) throw new Error('missing ancestor alias')
  await rm(join(f.directory, first.engineSessionId), { recursive: true })
  expect(await readFile(ancestorAlias.currentPath, 'utf8')).toBe('PERSISTED_NATIVE_TOOL_OUTPUT')
  expect(await readFile(join(f.directory, `${second.engineSessionId}.jsonl`), 'utf8')).toContain(f.resource)
})

test('missing managed tool output blocks the fork instead of silently losing its contents', async () => {
  const f = await resourceFixture(); await unlink(f.resource)
  await expect(forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })).rejects.toThrow()
})

test.each(['webfetch', 'webfetch-json', 'mcp', 'mcp-text'] as const)('%s binary output survives deletion of its source session', async format => {
  const f = await resourceFixture(format)
  const fork = await forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })
  const alias = fork.resourceAliases?.find(item => item.originalPath === f.resource)
  if (!alias) throw new Error('missing binary resource alias')
  await rm(join(f.directory, f.engineSessionId), { recursive: true }); await unlink(f.path)
  expect(await readFile(alias.currentPath)).toEqual(Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff]))
})

test.each(['webfetch', 'webfetch-json', 'mcp', 'mcp-text'] as const)('missing %s binary output blocks the fork', async format => {
  const f = await resourceFixture(format); await unlink(f.resource)
  await expect(forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })).rejects.toThrow()
})

test('early CLI flushes a large resource reply before exiting under pipe backpressure', async () => {
  const f = await fixture(), operationId = randomUUID(), count = 1800
  const resourceRoot = join(f.directory, f.engineSessionId, 'tool-results')
  await mkdir(resourceRoot, { recursive: true })
  const resources: string[] = []
  for (let index = 0; index < count; index++) {
    const path = join(resourceRoot, `${'x'.repeat(190)}-${index}.txt`)
    await writeFile(path, 'managed output'); resources.push(path)
  }
  const entries = f.entries.filter(entry => !('replacements' in entry)).map(entry => entry.uuid === f.entries[2]?.uuid
    ? { ...entry, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-1', content: resources.map(path => ({
        type: 'text', text: `<persisted-output>\nFull output saved to: ${path}\n\nPreview\n</persisted-output>`,
      })) }] } } : entry)
  await writeFile(f.path, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
  const checkpoint = await captureConversationCheckpoint({ path: f.path, engineSessionId: f.engineSessionId, turnId: 'turn-1', leafMessageUuid: f.last, anchorMessageId: 'model-last' })
  const child = Bun.spawn([process.execPath, cliEntry, '--conversation-fork'], { cwd: f.root,
    env: { ...process.env, LOOM_CONFIG_DIR: f.configDir }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  child.stdin.write(JSON.stringify({ checkpoint, operationId })); child.stdin.end()
  const reader = child.stdout.getReader(), first = await reader.read()
  await Bun.sleep(100) // A slow SDK consumer must still receive the entire reply.
  const chunks: Uint8Array[] = first.value ? [first.value] : []
  while (true) {
    const next = await reader.read()
    if (next.done) break
    chunks.push(next.value)
  }
  const [stderr, exit] = await Promise.all([new Response(child.stderr).text(), child.exited])
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' })
  const reply = ConversationForkReplySchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  if (!reply.ok) throw new Error(reply.error.message)
  expect(reply.value.resourceAliases?.map(alias => alias.originalPath).sort()).toEqual(resources.sort())
  for (const alias of reply.value.resourceAliases ?? []) expect(await readFile(alias.currentPath, 'utf8')).toBe('managed output')
  expect(await forkConversationSnapshot(f.root, { checkpoint, operationId })).toEqual(reply.value)
}, 30_000)

test('managed output symlinks and oversized files are rejected', async () => {
  const f = await resourceFixture(), outside = join(f.root, 'outside.txt')
  await writeFile(outside, 'must not copy'); await unlink(f.resource); await symlink(outside, f.resource)
  await expect(forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })).rejects.toThrow('invalid')
  await unlink(f.resource); await writeFile(f.resource, ''); await truncate(f.resource, 65 * 1024 * 1024)
  await expect(forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })).rejects.toThrow('64 MiB')
})

test('offloaded user input is copied using its native managed reference', async () => {
  const f = await fixture(), inputs = join(f.directory, f.engineSessionId, 'user-inputs'), path = join(inputs, `${'a'.repeat(32)}.txt`)
  await mkdir(inputs, { recursive: true }); await writeFile(path, 'FULL_USER_INPUT')
  const content = `preview\n\n<persisted-output>\nThe user's message was too large to include inline (100,000 characters). The complete content has been saved to ${path}.\nRead all of it.\n</persisted-output>`
  await writeFile(f.path, f.entries.map((entry, index) => JSON.stringify(index === 0 ? { ...entry, message: { role: 'user', content } } : entry)).join('\n') + '\n')
  const checkpoint = await captureConversationCheckpoint({ path: f.path, engineSessionId: f.engineSessionId, turnId: 'turn-1', leafMessageUuid: f.last, anchorMessageId: 'model-last' })
  const fork = await forkConversationSnapshot(f.root, { checkpoint, operationId: randomUUID() })
  const alias = fork.resourceAliases?.find(item => item.originalPath === path)
  if (!alias) throw new Error('missing input alias')
  expect(await readFile(alias.currentPath, 'utf8')).toBe('FULL_USER_INPUT')
})

test('early utility uses the same NFC project identity as the native bootstrap', async () => {
  const f = await fixture('cafe\u0301')
  const child = Bun.spawn([process.execPath, cliEntry, '--conversation-fork'], { cwd: f.root,
    env: { ...process.env, LOOM_CONFIG_DIR: f.configDir }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  child.stdin.write(JSON.stringify({ checkpoint: f.checkpoint, operationId: randomUUID() })); child.stdin.end()
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' })
  expect(JSON.parse(stdout)).toMatchObject({ ok: true })
})

test('fork keeps a closed native tool chain and exact metadata before the selected boundary', async () => {
  const f = await fixture(), operationId = randomUUID()
  await appendFile(f.path, JSON.stringify({ ...f.entries[4], uuid: randomUUID(), parentUuid: f.last, message: { id: 'later', role: 'assistant', content: [{ type: 'text', text: 'SECRET_LATER_TURN' }] } }) + '\n')
  const result = await forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId })
  const child = join(f.directory, `${result.engineSessionId}.jsonl`), contents = await readFile(child, 'utf8')
  expect(result.engineSessionId).toBe(operationId)
  expect(result.checkpoint.engineSessionId).toBe(operationId)
  expect(contents).toContain('PRESERVED_PREVIEW')
  expect(contents).not.toContain('FULL_TOOL_RESULT')
  expect(contents).not.toContain('SECRET_LATER_TURN')
  expect(contents).not.toContain('MUST_NOT_RESUME_TASK')
  expect(contents).not.toContain('source-owned')
  expect(contents).not.toContain(f.engineSessionId)
  const loaded = await loadTranscriptFile(child)
  const leaf = loaded.messages.get(f.last)
  if (!leaf) throw new Error('missing fork leaf')
  expect(buildConversationChain(loaded.messages, leaf)).toHaveLength(4)
  await unlink(f.path)
  expect(await forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId })).toEqual(result)
  await appendFile(child, JSON.stringify({ ...f.entries[4], sessionId: operationId, uuid: randomUUID(), parentUuid: f.last }) + '\n')
  expect(await forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId })).toEqual(result)
})

test('source rewrite fails closed even when its length is unchanged', async () => {
  const f = await fixture()
  const before = await readFile(f.path, 'utf8')
  await writeFile(f.path, before.replace('ORIGINAL_PROMPT', 'REWRITTEN_TEXT!'))
  await expect(forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })).rejects.toMatchObject({ code: 'STALE' })
})

test('later compaction and preview replacements cannot change an earlier checkpoint', async () => {
  const f = await fixture()
  await appendFile(f.path, [
    { type: 'content-replacement', sessionId: f.engineSessionId, replacements: [{ kind: 'tool-result', toolUseId: 'call-1', replacement: 'FUTURE_PREVIEW' }] },
    { type: 'system', subtype: 'compact_boundary', uuid: randomUUID(), sessionId: f.engineSessionId, parentUuid: null, compactMetadata: { trigger: 'auto', preTokens: 100 }, timestamp: new Date().toISOString() },
    { type: 'assistant', uuid: randomUUID(), sessionId: f.engineSessionId, parentUuid: null, message: { id: 'future-summary', role: 'assistant', content: [{ type: 'text', text: 'FUTURE_SUMMARY' }] }, timestamp: new Date().toISOString() },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
  const result = await forkConversationSnapshot(f.root, { checkpoint: f.checkpoint, operationId: randomUUID() })
  const contents = await readFile(join(f.directory, `${result.engineSessionId}.jsonl`), 'utf8')
  expect(contents).toContain('PRESERVED_PREVIEW')
  expect(contents).not.toContain('FUTURE_PREVIEW')
  expect(contents).not.toContain('FUTURE_SUMMARY')
})

test('a checkpoint after compaction restores the compact summary and its completed suffix', async () => {
  const f = await fixture(), boundary = randomUUID(), summary = randomUUID(), final = randomUUID()
  const stamp = { sessionId: f.engineSessionId, isSidechain: false, timestamp: new Date().toISOString() }
  await appendFile(f.path, [
    { ...stamp, type: 'system', subtype: 'compact_boundary', uuid: boundary, parentUuid: null, logicalParentUuid: f.last, compactMetadata: { trigger: 'auto', preTokens: 1000 } },
    { ...stamp, type: 'user', uuid: summary, parentUuid: boundary, isCompactSummary: true, message: { role: 'user', content: 'COMPACT_SUMMARY_CONTEXT' } },
    { ...stamp, type: 'assistant', uuid: final, parentUuid: summary, message: { id: 'after-compact', role: 'assistant', content: [{ type: 'text', text: 'AFTER_COMPACT_ANSWER' }] } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
  const checkpoint = await captureConversationCheckpoint({ path: f.path, engineSessionId: f.engineSessionId, turnId: 'after-compact', leafMessageUuid: final, anchorMessageId: 'after-compact' })
  const fork = await forkConversationSnapshot(f.root, { checkpoint, operationId: randomUUID() })
  const contents = await readFile(join(f.directory, `${fork.engineSessionId}.jsonl`), 'utf8')
  expect(contents).toContain('compact_boundary')
  expect(contents).toContain('COMPACT_SUMMARY_CONTEXT')
  expect(contents).toContain('AFTER_COMPACT_ANSWER')
  expect(contents).not.toContain('ORIGINAL_PROMPT')
})

test('preserved compact segments keep usable early checkpoints and rebase complete later prefixes', async () => {
  const f = await fixture()
  const boundary = randomUUID(), summary = randomUUID(), u2 = randomUUID(), a2 = randomUUID(), u3 = randomUUID(), a3 = randomUUID()
  const stamp = { sessionId: f.engineSessionId, isSidechain: false, timestamp: new Date().toISOString(), cwd: f.root }
  await appendFile(f.path, [
    { ...stamp, type: 'system', subtype: 'compact_boundary', uuid: boundary, parentUuid: null,
      compactMetadata: { trigger: 'auto', preTokens: 1000, preservedSegment: { headUuid: f.entries[0]!.uuid, tailUuid: f.last, anchorUuid: summary } } },
    { ...stamp, type: 'user', uuid: summary, parentUuid: boundary, isCompactSummary: true, message: { role: 'user', content: 'COMPACT_PREFIX' } },
    { ...stamp, type: 'user', uuid: u2, parentUuid: summary, message: { role: 'user', content: 'AFTER_COMPACT_Q2' } },
    { ...stamp, type: 'assistant', uuid: a2, parentUuid: u2, message: { id: 'after-compact-2', role: 'assistant', content: [{ type: 'text', text: 'AFTER_COMPACT_A2' }] } },
    { ...stamp, type: 'user', uuid: u3, parentUuid: a2, message: { role: 'user', content: 'AFTER_COMPACT_Q3' } },
    { ...stamp, type: 'assistant', uuid: a3, parentUuid: u3, message: { id: 'after-compact-3', role: 'assistant', content: [{ type: 'text', text: 'AFTER_COMPACT_A3' }] } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
  const cp = await captureConversationCheckpoint({ path: f.path, engineSessionId: f.engineSessionId,
    turnId: 'turn-3', leafMessageUuid: a3, anchorMessageId: 'after-compact-3' })
  const child = await forkConversationSnapshot(f.root, { checkpoint: cp, operationId: randomUUID() })
  // Host merges prefer rebased checkpoints, falling back to the protected source for pre-compact anchors.
  const early = child.ancestorCheckpoints?.find(item => item.anchorMessageId === 'model-last') ?? f.checkpoint
  const earlyFork = await forkConversationSnapshot(f.root, { checkpoint: early, operationId: randomUUID() })
  expect(await readFile(join(f.directory, `${earlyFork.engineSessionId}.jsonl`), 'utf8')).toContain('COMPLETE_ANSWER')
  const later = child.ancestorCheckpoints?.find(item => item.anchorMessageId === 'after-compact-2')
  expect(later?.engineSessionId).toBe(child.engineSessionId)
  if (!later) throw new Error('missing complete post-compact checkpoint')
  const laterFork = await forkConversationSnapshot(f.root, { checkpoint: later, operationId: randomUUID() })
  const laterText = await readFile(join(f.directory, `${laterFork.engineSessionId}.jsonl`), 'utf8')
  expect(laterText).toContain('COMPACT_PREFIX')
  expect(laterText).toContain('AFTER_COMPACT_A2')
  expect(laterText).not.toContain('AFTER_COMPACT_A3')
})

test('checkpoint refuses unfinished tools', async () => {
  const f = await fixture()
  await writeFile(f.path, f.entries.filter(entry => entry.uuid !== f.entries[2]?.uuid).map(entry => JSON.stringify(entry)).join('\n') + '\n')
  await expect(captureConversationCheckpoint({ path: f.path, engineSessionId: f.engineSessionId, turnId: 'turn-1', leafMessageUuid: f.last, anchorMessageId: 'model-last' })).rejects.toMatchObject({ code: 'INVALID' })
})

test('unknown collapse state is explicitly unsupported', async () => {
  const f = await fixture()
  await appendFile(f.path, JSON.stringify({ type: 'marble-origami-snapshot', sessionId: f.engineSessionId, staged: [] }) + '\n')
  const bytes = await readFile(f.path)
  await expect(forkConversationSnapshot(f.root, { checkpoint: { ...f.checkpoint, transcriptBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, operationId: randomUUID() })).rejects.toMatchObject({ code: 'UNSUPPORTED' })
})

test('early CLI utility runs without SessionStart hooks or ordinary startup', async () => {
  const f = await fixture()
  const marker = join(f.root, 'hook-ran')
  await writeFile(join(f.root, 'config', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `touch ${marker}` }] }] } }))
  const child = Bun.spawn([process.execPath, cliEntry, '--conversation-fork'], { cwd: f.root,
    env: { ...process.env, LOOM_CONFIG_DIR: join(f.root, 'config') }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
  child.stdin.write(JSON.stringify({ checkpoint: f.checkpoint, operationId: randomUUID() })); child.stdin.end()
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' })
  expect(JSON.parse(stdout)).toMatchObject({ ok: true })
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
}, 30_000)

test('checkpoint succeeds on active chain when an earlier dead branch contains an orphaned tool_use', async () => {
  const f = await fixture()
  const orphanToolUuid = randomUUID()
  const nextUserUuid = randomUUID()
  const nextAssistantUuid = randomUUID()
  const stamp = { sessionId: f.engineSessionId, isSidechain: false, timestamp: new Date().toISOString(), cwd: f.root }
  await appendFile(
    f.path,
    [
      // Dead branch: interrupted tool_use hanging off f.last with no tool_result
      {
        ...stamp,
        type: 'assistant',
        uuid: orphanToolUuid,
        parentUuid: f.last,
        message: { id: 'orphan-tool-msg', role: 'assistant', content: [{ type: 'tool_use', id: 'orphan-call-99', name: 'Bash', input: { command: 'sleep 10' } }] },
      },
      // Resumed active branch: branches cleanly off f.last (skipping orphanToolUuid)
      {
        ...stamp,
        type: 'user',
        uuid: nextUserUuid,
        parentUuid: f.last,
        message: { role: 'user', content: 'FOLLOWUP_AFTER_INTERRUPT' },
      },
      {
        ...stamp,
        type: 'assistant',
        uuid: nextAssistantUuid,
        parentUuid: nextUserUuid,
        message: { id: 'model-after-interrupt', role: 'assistant', content: [{ type: 'text', text: 'CLEAN_FOLLOWUP_ANSWER' }] },
      },
    ].map(e => JSON.stringify(e)).join('\n') + '\n',
  )

  const cp = await captureConversationCheckpoint({
    path: f.path,
    engineSessionId: f.engineSessionId,
    turnId: 'turn-2',
    leafMessageUuid: nextAssistantUuid,
    anchorMessageId: 'model-after-interrupt',
  })
  expect(cp.anchorMessageId).toBe('model-after-interrupt')
  const fork = await forkConversationSnapshot(f.root, { checkpoint: cp, operationId: randomUUID() })
  const childText = await readFile(join(f.directory, `${fork.engineSessionId}.jsonl`), 'utf8')
  expect(childText).toContain('CLEAN_FOLLOWUP_ANSWER')
  expect(childText).not.toContain('orphan-call-99')
})

test('fork returns rebased ancestorCheckpoints and copies resources referenced in compact summary', async () => {
  const f = await fixture()
  const u2 = randomUUID()
  const a2 = randomUUID()
  const stamp = { sessionId: f.engineSessionId, isSidechain: false, timestamp: new Date().toISOString(), cwd: f.root }
  await appendFile(
    f.path,
    [
      { ...stamp, type: 'user', uuid: u2, parentUuid: f.last, message: { role: 'user', content: 'TURN_2_PROMPT' } },
      { ...stamp, type: 'assistant', uuid: a2, parentUuid: u2, message: { id: 'model-turn-2', role: 'assistant', content: [{ type: 'text', text: 'TURN_2_ANSWER' }] } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n',
  )
  const cp2 = await captureConversationCheckpoint({
    path: f.path,
    engineSessionId: f.engineSessionId,
    turnId: 'turn-2',
    leafMessageUuid: a2,
    anchorMessageId: 'model-turn-2',
  })
  const childB = await forkConversationSnapshot(f.root, { checkpoint: cp2, operationId: randomUUID() })
  expect(childB.ancestorCheckpoints).toBeDefined()
  const rebasedFirst = childB.ancestorCheckpoints?.find(item => item.anchorMessageId === 'model-last')
  expect(rebasedFirst?.engineSessionId).toBe(childB.engineSessionId)
  if (!rebasedFirst) throw new Error('missing rebased ancestor checkpoint')

  // Even after parent session transcript is deleted, re-forking the earlier turn from childB succeeds!
  await unlink(f.path)
  const grandChild = await forkConversationSnapshot(f.root, { checkpoint: rebasedFirst, operationId: randomUUID() })
  const grandText = await readFile(join(f.directory, `${grandChild.engineSessionId}.jsonl`), 'utf8')
  expect(grandText).toContain('COMPLETE_ANSWER')
  expect(grandText).not.toContain('TURN_2_ANSWER')

  // Compact summary referencing a managed resource path copies the resource
  const compactBase = await fixture()
  const resDir = join(compactBase.directory, compactBase.engineSessionId, 'tool-results')
  const resPath = join(resDir, 'summary-ref.txt')
  await mkdir(resDir, { recursive: true })
  await writeFile(resPath, 'SUMMARY_REFERENCED_RESOURCE')
  const boundary = randomUUID()
  const summary = randomUUID()
  const postAsst = randomUUID()
  const cStamp = { sessionId: compactBase.engineSessionId, isSidechain: false, timestamp: new Date().toISOString(), cwd: compactBase.root }
  await appendFile(
    compactBase.path,
    [
      { type: 'marble-origami-snapshot', sessionId: compactBase.engineSessionId, staged: [] },
      { ...cStamp, type: 'system', subtype: 'compact_boundary', uuid: boundary, parentUuid: null, logicalParentUuid: compactBase.last, compactMetadata: { trigger: 'manual', preTokens: 500 } },
      { ...cStamp, type: 'user', uuid: summary, parentUuid: boundary, isCompactSummary: true, message: { role: 'user', content: `Earlier tool output saved at ${resPath} for reference.` } },
      { ...cStamp, type: 'assistant', uuid: postAsst, parentUuid: summary, message: { id: 'post-compact-anchor', role: 'assistant', content: [{ type: 'text', text: 'POST_COMPACT_OK' }] } },
    ].map(e => JSON.stringify(e)).join('\n') + '\n',
  )
  const postCp = await captureConversationCheckpoint({
    path: compactBase.path,
    engineSessionId: compactBase.engineSessionId,
    turnId: 'turn-post',
    leafMessageUuid: postAsst,
    anchorMessageId: 'post-compact-anchor',
  })
  const postFork = await forkConversationSnapshot(compactBase.root.normalize('NFD'), { checkpoint: postCp, operationId: randomUUID() })
  const summaryAlias = postFork.resourceAliases?.find(a => a.originalPath === resPath)
  expect(summaryAlias).toBeDefined()
  if (summaryAlias) {
    expect(await readFile(summaryAlias.currentPath, 'utf8')).toBe('SUMMARY_REFERENCED_RESOURCE')
  }
})
