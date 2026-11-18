import { test, expect } from 'bun:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { loadTranscriptFile } from '../../../utils/sessionStorage.js'
import { restoreImagesForContext } from '../orchestrator.js'
import { getIsInteractive, setIsInteractive } from '../../../bootstrap/state.js'
import { contentForResubmit, textForResubmit } from '../../../utils/messages.js'

test.each([true, false])('transcript restores durable image text and keeps TUI resubmit separate (interactive=%s)', async (interactive) => {
  const dir = await mkdtemp(join(tmpdir(), 'image-transcript-'))
  const wasInteractive = getIsInteractive()
  setIsInteractive(interactive)
  try {
    const uuid = randomUUID()
    const sessionId = randomUUID()
    const content = [{ type: 'text', text: 'durable image description' }]
    const original = [{ type: 'text', text: 'original question' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'pixels' } }]
    const file = join(dir, `${sessionId}.jsonl`)
    await writeFile(file, [
      { type: 'user', uuid, sessionId, parentUuid: null, timestamp: new Date().toISOString(), message: { role: 'user', content: original } },
      { type: 'content-replacement', sessionId, replacements: [{ kind: 'image-context', messageUuid: uuid, content }] },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const restored = (await loadTranscriptFile(file)).messages.get(uuid)
    restoreImagesForContext(restored)
    expect(restored?.type === 'user' && restored.message.content).toEqual(content)
    if (restored?.type !== 'user') throw new Error('missing restored user message')
    expect(contentForResubmit(restored)).toEqual(interactive ? original : content)
    expect(textForResubmit(restored)?.text).toBe(interactive ? 'original question' : 'durable image description')
  } finally {
    setIsInteractive(wasInteractive)
    await rm(dir, { recursive: true, force: true })
  }
})

test('TUI cancellation after transcript enqueue keeps original images through the real writer', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'image-transcript-writer-'))
  try {
    // 独立进程隔离 transcript 单例与会话状态，真实经过延迟写入队列。
    const child = Bun.spawn([process.execPath, '-e', `
      import { randomUUID } from 'node:crypto';
      import { switchSession, setIsInteractive } from './src/bootstrap/state.ts';
      import { createUserMessage, contentForResubmit } from './src/utils/messages.ts';
      import { recordTranscript, flushSessionStorage, getTranscriptPath, loadTranscriptFile } from './src/utils/sessionStorage.ts';
      import { prepareImagesForOutbound } from './src/services/multimodal/orchestrator.ts';
      import { __setMultimodalSupportForTest } from './src/services/multimodal/capability.ts';
      setIsInteractive(true);
      switchSession(randomUUID());
      __setMultimodalSupportForTest('supported');
      const message = createUserMessage({ content: [
        { type: 'text', text: 'original question' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'pixels' } },
      ] });
      await recordTranscript([message]);
      const controller = new AbortController();
      controller.abort('user-cancel');
      await prepareImagesForOutbound([message], { model: 'test', signal: controller.signal });
      await flushSessionStorage();
      const loaded = (await loadTranscriptFile(getTranscriptPath())).messages.get(message.uuid);
      console.log(JSON.stringify({ effective: loaded.message.content, resubmit: contentForResubmit(loaded) }));
      process.exit(0);
    `], {
      cwd: fileURLToPath(new URL('../../../../', import.meta.url)),
      env: { ...process.env, LOOM_CONFIG_DIR: dir, TEST_ENABLE_SESSION_PERSISTENCE: '1' },
      stdout: 'pipe', stderr: 'pipe',
    })
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' })
    const result = JSON.parse(stdout.trim())
    expect(result.resubmit).toEqual([
      { type: 'text', text: 'original question' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'pixels' } },
    ])
    expect(result.effective.some((block: { type: string }) => block.type === 'image')).toBe(false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
