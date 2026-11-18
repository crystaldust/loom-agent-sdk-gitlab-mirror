import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentTranscriptAccountBinding } from './transcriptAccountBoundary.js'

const alice = { service: 'https://loom.test/CaseSensitiveDeployment', userId: '1' }
const bob = { ...alice, userId: '2' }
const binding = JSON.stringify({ storeId: crypto.randomUUID(), credentialId: crypto.randomUUID(), authEpoch: crypto.randomUUID() })

describe('local transcripts across login changes', () => {
  test('uses only an explicitly bound Mac/Windows runtime and leaves Linux legacy behavior unchanged', () => {
    const env = { LOOM_INTERNAL_AUTH_BINDING: binding, LOOM_SERVER_URL: alice.service, ICODE_USER_ID: alice.userId }
    expect(currentTranscriptAccountBinding(env, 'darwin')).toEqual(alice)
    expect(currentTranscriptAccountBinding(env, 'win32')).toEqual(alice)
    expect(currentTranscriptAccountBinding(env, 'linux')).toBeUndefined()
    expect(currentTranscriptAccountBinding({}, 'darwin')).toBeUndefined()
    expect(() => currentTranscriptAccountBinding({ ...env, LOOM_INTERNAL_AUTH_BINDING: '{}' }, 'darwin')).toThrow()
  })
  test('real resume, continue, JSONL and slash resume accept local histories across accounts and unknown legacy metadata', async () => {
    if (process.platform !== 'darwin' && process.platform !== 'win32') return
    const root = await mkdtemp(join(tmpdir(), 'loom-transcript-account-'))
    try {
      const child = Bun.spawn([process.execPath, '-e', `
        import { randomUUID } from 'node:crypto';
        import { readFile, writeFile } from 'node:fs/promises';
        import { dirname, join } from 'node:path';
        import { ensureBootstrapMacro } from './src/bootstrapMacro.ts';
        import { switchSession, getSessionId } from './src/bootstrap/state.ts';
        import { createUserMessage } from './src/utils/messages.ts';
        import { recordTranscript, flushSessionStorage, getTranscriptPath, loadTranscriptFile, resetSessionFilePointer } from './src/utils/sessionStorage.ts';
        import { loadConversationForResume } from './src/utils/conversationRecovery.ts';
        import { call as slashResume } from './src/commands/resume/resume.tsx';
        ensureBootstrapMacro();
        const alice = ${JSON.stringify(alice)};
        process.env.LOOM_SERVER_URL = alice.service; process.env.ICODE_USER_ID = alice.userId;
        process.env.LOOM_INTERNAL_AUTH_BINDING = ${JSON.stringify(binding)};
        const id = randomUUID(); switchSession(id);
        const message = Object.assign(createUserMessage({ content: 'synthetic transcript content' }), { accountBinding: ${JSON.stringify(bob)} });
        await recordTranscript([message]); await flushSessionStorage();
        const path = getTranscriptPath();
        const loaded = await loadTranscriptFile(path);
        const savedOwner = loaded.messages.get(message.uuid)?.accountBinding;
        if (savedOwner?.userId !== '2') throw new Error('Existing optional metadata was not preserved');
        const original = await readFile(path, 'utf8');
        await loadConversationForResume(id, undefined);
        process.env.ICODE_USER_ID = '2';
        let restored = 0;
        for (const args of [[id, undefined], [undefined, undefined], [id, path]]) {
          await loadConversationForResume(...args); restored++;
        }
        const unknownId = randomUUID();
        const unknownPath = join(dirname(path), unknownId + '.jsonl');
        await writeFile(unknownPath, original.split('\\n').filter(Boolean).map(line => {
          const entry = JSON.parse(line); delete entry.accountBinding; entry.sessionId = unknownId; return JSON.stringify(entry);
        }).join('\\n') + '\\n');
        await loadConversationForResume(unknownId, undefined); restored++;
        if ((await loadTranscriptFile(unknownPath)).messages.size !== 1) throw new Error('Unknown-account history was no longer readable');
        let resumed = false, resumeError;
        await slashResume((message) => { resumeError = message; }, { resume: async () => { resumed = true; } }, id);
        for (let i = 0; !resumed && i < 50; i++) await new Promise(done => setTimeout(done, 10));
        if (!resumed || resumeError) throw new Error('Local slash resume was blocked: ' + resumeError);
        if ((await readFile(path, 'utf8')) !== original) throw new Error('Reading history mutated its source');
        if ((await loadTranscriptFile(path)).messages.size !== 1) throw new Error('Local history was lost');
        switchSession(randomUUID());
        await resetSessionFilePointer();
        await recordTranscript([createUserMessage({ content: 'new Bob session' })]); await flushSessionStorage();
        const fresh = await loadTranscriptFile(getTranscriptPath());
        if ([...fresh.messages.values()][0]?.accountBinding !== undefined) throw new Error('New transcripts should not require an account owner');
        console.log(JSON.stringify({ restored, slashResumed: true, originalUnchanged: true, readable: true, newTranscriptUnowned: true }));
        process.exit(0);
      `], {
        cwd: fileURLToPath(new URL('../../', import.meta.url)),
        env: { ...process.env, LOOM_CONFIG_DIR: root, TEST_ENABLE_SESSION_PERSISTENCE: '1' },
        stdout: 'pipe', stderr: 'pipe',
      })
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' })
      expect(JSON.parse(stdout.trim())).toEqual({ restored: 4, slashResumed: true, originalUnchanged: true, readable: true, newTranscriptUnowned: true })
    } finally { await rm(root, { recursive: true, force: true }) }
  })
})
