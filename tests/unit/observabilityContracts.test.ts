import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppServerClient } from '../../src/appServerClient.js'
import { AgentSdkError, type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const dirs: string[] = []
const sessions: AgentSession[] = []
const TEST_API_KEY = 'sk-obs-unit-secret-998877'

function makeFakeRuntime(dir: string, mode: string): string {
  const runtimePath = join(dir, `runtime-${mode}.mjs`)
  writeFileSync(
    runtimePath,
    `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const mode = ${JSON.stringify(mode)};
let threadId;
let turnCount = 0;
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const event = value => send({ method: 'event', params: { threadId, event: value } });
const rl = createInterface({ input: process.stdin });
rl.on('close', () => process.exit(0));
rl.on('line', line => {
  const msg = JSON.parse(line);
  const ack = value => send({ id: msg.id, result: value });
  if (msg.method === 'initialize') {
    return ack({
      protocolVersion: 'v1',
      serverInfo: { name: 'fake-obs', version: '0.4.0' },
      capabilities: ['thread-api', 'session-journal-v1', 'sdk-skills-v1', 'sdk-observability-v1'],
    });
  }
  if (msg.method === 'thread/start') {
    threadId = msg.params.threadId;
    return ack({ threadId, logId: 'log-obs-1', restored: false, restoredMessageCount: 0 });
  }
  if (msg.method === 'thread/stop') {
    return ack({ ok: true });
  }
  if (msg.method === 'turn/interrupt') {
    if (mode === 'abortable') {
      event({ type: 'result', subtype: 'cancelled', durationMs: 5, isError: true });
      if (globalThis.__pendingTurnAck) {
        const fn = globalThis.__pendingTurnAck;
        globalThis.__pendingTurnAck = null;
        fn();
      }
    }
    return ack({ ok: true });
  }
  if (msg.method === 'permission/respond') {
    return ack({ ok: true });
  }
  if (msg.method === 'turn/send') {
    turnCount++;
    const runId = msg.params.messageId;
    if (mode === 'simple') {
      event({ type: 'assistant_text', messageId: 'm-' + turnCount, text: 'reply-' + turnCount });
      event({ type: 'api_usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 50, cacheCreationInputTokens: 10 } });
      event({ type: 'result', subtype: 'success', durationMs: 1, isError: false });
      return ack({ ok: true });
    }
    if (mode === 'mixed-interactions') {
      event({ type: 'permission_request', requestId: 'q1', toolName: 'AskUserQuestion', toolUseId: 't-q1', input: { questions: [{ id: 'q1', question: 'Pick one' }] } });
      event({ type: 'permission_request', requestId: 'p2', toolName: 'Bash', toolUseId: 't-p2', input: { command: 'ls' }, reason: 'Need approval' });
      globalThis.__finishMixed = () => {
        event({ type: 'result', subtype: 'success', durationMs: 1, isError: false });
        ack({ ok: true });
      };
      return;
    }
    if (mode === 'permission-cancel-resume') {
      event({ type: 'permission_request', requestId: 'p1', toolName: 'Bash', toolUseId: 't-p1', input: { command: 'ls' } });
      setTimeout(() => {
        event({ type: 'permission_cancel', requestId: 'p1', reason: 'timed_out' });
        setTimeout(() => {
          event({ type: 'result', subtype: 'success', durationMs: 1, isError: false });
          ack({ ok: true });
        }, 20);
      }, 20);
      return;
    }
    if (mode === 'persist-fail-finish') {
      event({ type: 'turn_accepted', logId: 'log-obs-1', runId });
      event({ type: 'assistant_text', messageId: 'm1', text: 'Answer before disk full' });
      event({ type: 'result', subtype: 'success', durationMs: 1, isError: false });
      event({ type: 'turn_finished', runId, status: 'completed', persistenceFailed: true, persistenceError: 'ENOSPC while writing key ${TEST_API_KEY}' });
      return ack({ ok: true });
    }
    if (mode === 'persist-fail-admit') {
      return send({ id: msg.id, error: { code: 'session_persistence_failed', message: 'Disk full for ${TEST_API_KEY}' } });
    }
    if (mode === 'persist-fail-after-admit') {
      event({ type: 'turn_accepted', logId: 'log-obs-1', runId });
      return send({ id: msg.id, error: { code: 'session_persistence_failed', message: 'Journal write failed after admit for ${TEST_API_KEY}' } });
    }
    if (mode === 'compaction-retry-cancel') {
      event({ type: 'compaction_status', phase: 'started', trigger: 'auto', preTokens: 48000 });
      event({ type: 'api_retry', attempt: 1, maxRetries: 3, retryDelayMs: 200, errorStatus: 429, errorCategory: 'rate_limit' });
      event({ type: 'compaction_status', phase: 'skipped', trigger: 'auto', reason: 'cancelled' });
      // Legacy session_status must be ignored when sdk-observability-v1 is negotiated
      event({ type: 'session_status', status: 'compacting' });
      event({ type: 'session_status', status: null });
      event({ type: 'assistant_text', messageId: 'm-after-cancel-compact', text: 'Recovered cleanly' });
      event({ type: 'result', subtype: 'success', durationMs: 5, isError: false });
      return ack({ ok: true });
    }
    if (mode === 'parallel-approvals') {
      event({ type: 'permission_request', requestId: 'p1', toolName: 'Bash', toolUseId: 't-p1', input: { command: 'ls' } });
      event({ type: 'permission_request', requestId: 'p2', toolName: 'Bash', toolUseId: 't-p2', input: { command: 'pwd' } });
      return;
    }
    if (mode === 'abortable') {
      event({ type: 'partial_assistant_text', messageId: 'm-abort', blockIndex: 0, delta: 'working...', accumulated: 'working...' });
      globalThis.__pendingTurnAck = () => ack({ ok: true });
      return;
    }
    if (mode === 'full-observability') {
      event({ type: 'domain_knowledge_status', directory: '/kb', status: 'loaded', entryFiles: ['index.md'], totalMarkdownFiles: 1, truncated: false });
      event({ type: 'domain_knowledge_read', filePath: '/kb/index.md' });
      event({ type: 'skill_invoked', name: 'my-skill', skillDir: '/skills/my-skill', skillFile: '/skills/my-skill/SKILL.md', trigger: 'explicit' });
      event({ type: 'token_usage', data: { current: 50000, threshold: 52000, warning: 'approaching', phase: 'pre_call' } });
      event({ type: 'compaction_status', phase: 'started', trigger: 'auto', preTokens: 50000 });
      event({ type: 'compaction_status', phase: 'completed', trigger: 'auto', preTokens: 50000, postTokens: 12000, ptlTruncatedAttempts: 1, usage: { inputTokens: 800, outputTokens: 200, cacheReadInputTokens: 300 } });
      event({ type: 'token_usage', data: { current: 12000, threshold: 52000, phase: 'post_compact' } });
      event({ type: 'compaction_status', phase: 'failed', trigger: 'auto', preTokens: 53000, errorCode: 'model_timeout', errorMessage: 'Timeout with ${TEST_API_KEY}', consecutiveFailures: 3, circuitBroken: true });
      event({ type: 'compaction_status', phase: 'skipped', trigger: 'auto', reason: 'circuit_breaker_open', consecutiveFailures: 3, circuitBroken: true });
      event({ type: 'partial_assistant_text', messageId: 'm-discard', blockIndex: 0, delta: 'stale draft', accumulated: 'stale draft' });
      event({ type: 'assistant_text', messageId: 'm-discard', text: 'stale draft' });
      event({ type: 'api_retry', attempt: 1, maxRetries: 3, retryDelayMs: 500, errorStatus: 429, errorCategory: 'rate_limit' });
      event({ type: 'message_discarded', messageIds: ['m-discard'], reason: 'stream_retry' });
      event({ type: 'tool_input_started', toolUseId: 'tu-1', toolName: 'Write' });
      event({ type: 'tool_input_progress', toolUseId: 'tu-1', toolName: 'Write', inputBytes: 8192 });
      event({ type: 'tool_use', toolUseId: 'tu-1', name: 'Write', input: { file_path: 'a.txt', content: 'ok' } });
      event({ type: 'tool_result', toolUseId: 'tu-1', result: 'written', isError: false });
      event({ type: 'run_recovery', kind: 'max_output_tokens', attempt: 1, maxAttempts: 3 });
      event({ type: 'run_recovery', kind: 'empty_response', attempt: 1, maxAttempts: 1 });
      event({ type: 'assistant_text', messageId: 'm-final', text: 'clean final answer' });
      event({ type: 'api_usage', usage: { inputTokens: 1200, outputTokens: 300, cacheReadInputTokens: 400, cacheCreationInputTokens: 50 } });
      event({ type: 'token_usage', data: { current: 13500, threshold: 52000, phase: 'turn_end' } });
      event({ type: 'result', subtype: 'success', durationMs: 10, isError: false });
      return ack({ ok: true });
    }
    if (mode === 'crash-stderr') {
      process.stderr.write('Z'.repeat(5000) + ' FATAL panic with key ${TEST_API_KEY}\\n');
      setTimeout(() => process.exit(139), 20);
      return;
    }
  }
});
`,
  )
  chmodSync(runtimePath, 0o755)
  return runtimePath
}

async function makeSession(
  mode: string,
  options?: { persistence?: 'disabled' | 'create_or_resume'; onEvent?: (ev: AgentEvent) => void },
) {
  const dir = mkdtempSync(join(tmpdir(), `sdk-obs-${mode}-`))
  dirs.push(dir)
  const homeDir = join(dir, 'home')
  mkdirSync(homeDir, { recursive: true })
  const runtimePath = makeFakeRuntime(dir, mode)
  const events: AgentEvent[] = []
  const session = await SessionOwner.create(
    {
      workspaceRoot: dir,
      persistence: options?.persistence ?? 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'http://127.0.0.1/anthropic',
        model: 'deepseek-chat',
        apiKey: TEST_API_KEY,
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => {
        events.push(ev)
        options?.onEvent?.(ev)
      },
    },
    { homeDir, runtimePath },
  )
  sessions.push(session)
  return { session, events, dir }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition')
    await new Promise((r) => setTimeout(r, 10))
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(sessions.splice(0).map((s) => s.dispose().catch(() => {})))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('session lifecycle observability contracts', () => {
  it('guarantees session.state(ready) is always sequence 1 even when send() or dispose() runs immediately', async () => {
    const { session: s1, events: ev1 } = await makeSession('simple')
    expect(s1.getState().sequence).toBe(0)
    const result = await s1.run({ text: 'immediate send' })
    expect(result.status).toBe('completed')
    expect(ev1[0]).toMatchObject({ type: 'session.state', state: 'ready', sequence: 1 })
    expect(ev1[1]).toMatchObject({ type: 'run.state', status: 'started', sequence: 2 })
    expect(ev1[2]).toMatchObject({ type: 'run.phase', phase: 'waiting_model', sequence: 3 })

    const { session: s2, events: ev2 } = await makeSession('simple')
    await s2.dispose()
    expect(ev2.map((e) => (e.type === 'session.state' ? e.state : e.type))).toEqual(['ready', 'closing', 'closed'])
    expect(ev2[0]?.sequence).toBe(1)
  })

  it('transitions dispose() through closing -> closed, stays closing with error + diagnostic on reclaim failure, and supports retry', async () => {
    const { session, events } = await makeSession('simple')
    const disposeSpy = vi
      .spyOn(AppServerClient.prototype, 'dispose')
      .mockRejectedValueOnce(new Error(`still alive with ${TEST_API_KEY}`))

    const firstAttempt = session.dispose()
    // closing state and event are published synchronously on dispose() entry
    expect(session.getState().lifecycle).toBe('closing')
    expect(events.filter((e) => e.type === 'session.state' && e.state === 'closing')).toHaveLength(1)
    await expect(session.send({ text: 'blocked while closing' })).rejects.toMatchObject({ code: 'session_closed' })
    await expect(firstAttempt).rejects.toThrow('still alive')

    // Reclaim failed: remains closing with scrubbed error + diagnostic, no closed event yet
    const failedState = session.getState()
    expect(failedState.lifecycle).toBe('closing')
    expect(failedState.error?.code).toBe('runtime_unavailable')
    expect(failedState.error?.message).not.toContain(TEST_API_KEY)
    expect(events.some((e) => e.type === 'diagnostic' && e.code === 'runtime_unavailable')).toBe(true)
    expect(events.filter((e) => e.type === 'session.state' && e.state === 'closing')).toHaveLength(1)
    expect(events.some((e) => e.type === 'session.state' && e.state === 'closed')).toBe(false)

    // Retry dispose succeeds and transitions closing -> closed cleanly without duplicate closing event
    disposeSpy.mockRestore()
    await session.dispose()
    const closedState = session.getState()
    expect(closedState.lifecycle).toBe('closed')
    expect(closedState.error).toBeUndefined()
    expect(events.filter((e) => e.type === 'session.state' && e.state === 'closing')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'session.state' && e.state === 'closed')).toHaveLength(1)
  })

  it('recomputes activeRun.status consistently with FIFO pendingInteraction head and emits run.state(running) when all clear', async () => {
    // Case A: q1 (question) then p2 (approval), resolve q1 (head) FIRST -> waiting_input -> waiting_approval -> running
    const { session: sFifo, events: evFifo } = await makeSession('mixed-interactions')
    await sFifo.send({ text: 'trigger mixed fifo' })
    await waitFor(() => evFifo.some((e) => e.type === 'interaction.requested' && e.interaction.interactionId === 'p2'))

    // Head is q1 (question), so status stays waiting_input matching activeRun.pendingInteraction!
    expect(sFifo.getState().activeRun?.pendingInteraction?.interactionId).toBe('q1')
    expect(sFifo.getState().activeRun?.status).toBe('waiting_input')
    expect(sFifo.getState().activeRun?.phase).toBe('waiting_interaction')

    expect((await sFifo.respond({ interactionId: 'q1', kind: 'question', answers: { q1: 'A' } })).status).toBe('applied')
    expect(sFifo.getState().activeRun?.pendingInteraction?.interactionId).toBe('p2')
    expect(sFifo.getState().activeRun?.status).toBe('waiting_approval')

    expect((await sFifo.respond({ interactionId: 'p2', kind: 'approval', decision: 'allow' })).status).toBe('applied')
    expect(sFifo.getState().activeRun?.status).toBe('running')
    expect(sFifo.getState().activeRun?.phase).toBe('waiting_model')
    expect(
      evFifo
        .filter((e): e is Extract<AgentEvent, { type: 'run.state' }> => e.type === 'run.state')
        .map((e) => e.status),
    ).toEqual(['started', 'waiting_input', 'waiting_approval', 'running'])

    // Case B: resolve p2 (tail) FIRST while q1 (head) remains -> stays waiting_input without spurious state flip -> running
    const { session: sOutOfOrder, events: evOutOfOrder } = await makeSession('mixed-interactions')
    await sOutOfOrder.send({ text: 'trigger mixed out-of-order' })
    await waitFor(() => evOutOfOrder.some((e) => e.type === 'interaction.requested' && e.interaction.interactionId === 'p2'))

    expect((await sOutOfOrder.respond({ interactionId: 'p2', kind: 'approval', decision: 'allow' })).status).toBe('applied')
    expect(sOutOfOrder.getState().activeRun?.status).toBe('waiting_input')
    expect((await sOutOfOrder.respond({ interactionId: 'q1', kind: 'question', answers: { q1: 'B' } })).status).toBe('applied')
    expect(sOutOfOrder.getState().activeRun?.status).toBe('running')
    expect(
      evOutOfOrder
        .filter((e): e is Extract<AgentEvent, { type: 'run.state' }> => e.type === 'run.state')
        .map((e) => e.status),
    ).toEqual(['started', 'waiting_input', 'running'])

    // Case C: consecutive same-kind approvals emit only ONE run.state('waiting_approval')
    const { session: sDup, events: evDup } = await makeSession('parallel-approvals')
    await sDup.send({ text: 'two approvals' })
    await waitFor(() => evDup.some((e) => e.type === 'interaction.requested' && e.interaction.interactionId === 'p2'))
    expect(
      evDup
        .filter((e): e is Extract<AgentEvent, { type: 'run.state' }> => e.type === 'run.state')
        .map((e) => e.status),
    ).toEqual(['started', 'waiting_approval'])

    // Case D: permission_cancel triggers run.state('running')
    const { session: sCancel, events: evCancel } = await makeSession('permission-cancel-resume')
    const cancelRes = await sCancel.run({ text: 'cancel interaction' })
    expect(cancelRes.status).toBe('completed')
    const cancelRunStates = evCancel
      .filter((e): e is Extract<AgentEvent, { type: 'run.state' }> => e.type === 'run.state')
      .map((e) => e.status)
    expect(cancelRunStates).toEqual(['started', 'waiting_approval', 'running'])
  })

  it('synchronizes session.persistence, SessionState.persistence.locked/error, and RunResult.persistenceError', async () => {
    const { session, events } = await makeSession('persist-fail-finish', { persistence: 'create_or_resume' })
    const result = await session.run({ text: 'write until full' })
    expect(result.status).toBe('completed')
    expect(result.persistenceError?.code).toBe('session_persistence_failed')
    expect(result.persistenceError?.message).not.toContain(TEST_API_KEY)

    const persistenceEvent = events.find((e) => e.type === 'session.persistence')
    expect(persistenceEvent).toMatchObject({
      type: 'session.persistence',
      locked: true,
      error: { code: 'session_persistence_failed' },
    })
    expect(session.getState().persistence).toMatchObject({
      locked: true,
      error: { code: 'session_persistence_failed' },
    })
    await expect(session.send({ text: 'blocked after lock' })).rejects.toMatchObject({
      code: 'session_persistence_failed',
    })

    // Pre-admission persistence rejection also locks SessionState.persistence and emits session.persistence
    const { session: sAdmit, events: evAdmit } = await makeSession('persist-fail-admit', { persistence: 'create_or_resume' })
    await expect(sAdmit.send({ text: 'denied at admission' })).rejects.toMatchObject({
      code: 'session_persistence_failed',
    })
    expect(sAdmit.getState().persistence.locked).toBe(true)
    expect(sAdmit.getState().persistence.error?.message).not.toContain(TEST_API_KEY)
    expect(evAdmit.some((e) => e.type === 'session.persistence' && e.locked === true)).toBe(true)
  })

  it('supports multi-listener subscribe() with clone isolation, error isolation, and idempotent unsubscribe', async () => {
    const { session, events } = await makeSession('simple')
    expect(() => session.subscribe('not-a-fn' as never)).toThrow(AgentSdkError)

    const subA: AgentEvent[] = []
    const subB: AgentEvent[] = []
    let unsubB!: () => void

    const unsubA = session.subscribe((ev) => {
      subA.push(ev)
      // Mutate delivered event to verify isolation
      if (ev.type === 'message.completed') {
        ;(ev as { text: string }).text = 'MUTATED_BY_A'
      }
      if (ev.type === 'run.completed') {
        unsubB()
      }
      throw new Error('listener A failure must be isolated')
    })
    unsubB = session.subscribe((ev) => {
      subB.push(ev)
    })

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await session.run({ text: 'hello subscribers' })
    errSpy.mockRestore()

    expect(result.status).toBe('completed')
    const mainMsg = events.find((e) => e.type === 'message.completed')
    const subBMsg = subB.find((e) => e.type === 'message.completed')
    expect(mainMsg?.type === 'message.completed' && mainMsg.text).toBe('reply-1')
    expect(subBMsg?.type === 'message.completed' && subBMsg.text).toBe('reply-1')
    // subB was unsubscribed by subA during run.completed delivery so it did not receive run.completed
    expect(subA.some((e) => e.type === 'run.completed')).toBe(true)
    expect(subB.some((e) => e.type === 'run.completed')).toBe(false)

    // Idempotent unsubscribe
    unsubA()
    unsubA()
    unsubB()
    const countBefore = subA.length
    await session.run({ text: 'after unsub' })
    expect(subA.length).toBe(countBefore)
  })

  it('integrates run(input, { signal }) for pre-aborted and in-flight AbortSignal', async () => {
    const { session, events } = await makeSession('abortable')
    await expect(session.run({ text: 'bad opts' }, 'invalid' as never)).rejects.toMatchObject({ code: 'invalid_config' })
    await expect(session.run({ text: 'bad signal' }, { signal: {} as never })).rejects.toMatchObject({ code: 'invalid_config' })

    // Pre-aborted still validates input preconditions first
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(session.run({ text: '   ' }, { signal: preAborted.signal })).rejects.toMatchObject({ code: 'invalid_config' })

    // Pre-aborted returns clean cancelled result without hitting Runtime
    const preResult = await session.run({ text: 'already aborted' }, { signal: preAborted.signal })
    expect(preResult.status).toBe('cancelled')
    expect(events.some((e) => e.type === 'run.state')).toBe(false)

    // In-flight abort cancels run cleanly
    const inFlight = new AbortController()
    const runPromise = session.run({ text: 'abort in flight' }, { signal: inFlight.signal })
    await waitFor(() => events.some((e) => e.type === 'message.delta'))
    inFlight.abort()
    const res = await runPromise
    expect(res.status).toBe('cancelled')
    expect(session.getState().activeRun).toBeNull()
  })

  it('tracks compaction lifecycle, phases, retries, message.discarded, cache/session usage, skills, and referenceFiles', async () => {
    const { session, events } = await makeSession('full-observability')
    const capturedRetrySnapshots: Array<ReturnType<AgentSession['getState']>> = []
    const capturedRefSnapshots: string[][] = []
    session.subscribe((ev) => {
      if (ev.type === 'model.retry') capturedRetrySnapshots.push(session.getState())
      if (ev.type === 'context.skill_invoked') capturedRefSnapshots.push(session.getState().activeRun?.referenceFiles ?? [])
    })

    const result = await session.run({ text: 'observe everything' })
    expect(result.status).toBe('completed')
    // Discarded message must NOT leak into RunResult.text
    expect(result.text).toBe('clean final answer')
    expect(result.referenceFiles).toEqual(['/kb/index.md'])
    expect(result.invokedSkills).toHaveLength(1)
    expect(result.usage).toMatchObject({
      run: { inputTokens: 1200, outputTokens: 300, cacheReadInputTokens: 400, cacheCreationInputTokens: 50 },
      session: { inputTokens: 1200, outputTokens: 300, cacheReadInputTokens: 400, cacheCreationInputTokens: 50 },
      estimatedContextTokens: 13500,
      autoCompactThresholdTokens: 52000,
      contextWarning: 'none',
    })

    // Live referenceFiles + context.skill_invoked
    expect(capturedRefSnapshots[0]).toEqual(['/kb/index.md'])
    expect(events.some((e) => e.type === 'context.skill_invoked' && e.skill.name === 'my-skill')).toBe(true)

    // Compaction full lifecycle (started -> completed -> failed -> skipped) + SessionState.lastCompaction
    const compactions = events.filter((e): e is Extract<AgentEvent, { type: 'context.compaction' }> => e.type === 'context.compaction')
    expect(compactions.map((c) => c.phase)).toEqual(['started', 'completed', 'failed', 'skipped'])
    expect(compactions[0]).toMatchObject({ compacting: true, trigger: 'auto', preTokens: 50000 })
    expect(compactions[1]).toMatchObject({ compacting: false, postTokens: 12000, ptlTruncatedAttempts: 1, usage: { inputTokens: 800, outputTokens: 200 } })
    expect(compactions[2]).toMatchObject({ compacting: false, consecutiveFailures: 3, circuitBroken: true, error: { code: 'model_timeout' } })
    expect(compactions[2]?.error?.message).not.toContain(TEST_API_KEY)
    expect(compactions[3]).toMatchObject({ compacting: false, reason: 'circuit_breaker_open', circuitBroken: true })
    expect(session.getState().lastCompaction).toMatchObject({ phase: 'skipped', reason: 'circuit_breaker_open', circuitBroken: true })

    // Phases include preparing_context, compacting, retrying_model, preparing_tool (with inputBytes), executing_tools, recovering_output
    const phases = events.filter((e): e is Extract<AgentEvent, { type: 'run.phase' }> => e.type === 'run.phase')
    expect(phases.map((p) => p.phase)).toEqual(
      expect.arrayContaining([
        'waiting_model',
        'preparing_context',
        'compacting',
        'retrying_model',
        'preparing_tool',
        'executing_tools',
        'recovering_output',
        'streaming_text',
      ]),
    )
    expect(phases.some((p) => p.phase === 'preparing_tool' && p.detail?.inputBytes === 8192)).toBe(true)
    expect(phases.some((p) => p.phase === 'recovering_output' && p.detail?.attempt === 1 && p.detail?.maxAttempts === 3)).toBe(true)
    expect(phases.some((p) => p.phase === 'recovering_output' && p.detail?.attempt === 1 && p.detail?.maxAttempts === 1)).toBe(true)

    // model.retry event + activeRun.retry snapshot + backward-compatible diagnostic
    expect(events.some((e) => e.type === 'model.retry' && e.errorCode === 'model_rate_limited' && e.retryDelayMs === 500)).toBe(true)
    expect(capturedRetrySnapshots[0]?.activeRun?.retry).toMatchObject({ attempt: 1, errorCode: 'model_rate_limited' })

    // message.discarded event
    expect(events.some((e) => e.type === 'message.discarded' && e.messageIds.includes('m-discard') && e.reason === 'stream_retry')).toBe(true)

    // usage.updated includes post_compact phase and sessionTotals persisted on SessionState.usage
    expect(events.some((e) => e.type === 'usage.updated' && e.phase === 'post_compact' && e.estimatedContextTokens === 12000)).toBe(true)
    expect(session.getState().usage?.session.cacheReadInputTokens).toBe(400)
  })

  it('retains SessionState.error and emits scrubbed bounded stderrTail on unexpected runtime crash', async () => {
    const { session, events } = await makeSession('crash-stderr')
    const result = await session.run({ text: 'trigger crash' })
    expect(result.status).toBe('interrupted')
    expect(result.error?.code).toBe('runtime_crashed')
    await waitFor(() => events.some((e) => e.type === 'session.state' && e.state === 'unavailable'))

    const state = session.getState()
    expect(state.lifecycle).toBe('unavailable')
    expect(state.error?.code).toBe('runtime_crashed')

    const crashDiag = events.find(
      (e): e is Extract<AgentEvent, { type: 'diagnostic' }> =>
        e.type === 'diagnostic' && e.code === 'runtime_crashed' && Boolean(e.details?.stderrTail),
    )
    expect(crashDiag).toBeDefined()
    const stderrTail = String(crashDiag?.details?.stderrTail ?? '')
    expect(stderrTail).toContain('FATAL panic')
    expect(stderrTail).not.toContain(TEST_API_KEY)
    expect(stderrTail.length).toBeLessThanOrEqual(4096)
  })

  it('delivers nested re-entrant emit() in strict FIFO sequence order and supports independent duplicate subscribe() handles', async () => {
    let secondTurn: Promise<{ runId: string }> | undefined
    const subEvents: AgentEvent[] = []
    let sessionRef!: AgentSession
    const { session, events } = await makeSession('simple', {
      onEvent: (ev) => {
        if (ev.type === 'run.completed' && !secondTurn) {
          secondTurn = sessionRef.send({ text: 'reentrant second turn' })
        }
      },
    })
    sessionRef = session
    const sharedCalls: number[] = []
    const sharedFn = (ev: AgentEvent) => {
      sharedCalls.push(ev.sequence)
    }
    const unsub1 = session.subscribe(sharedFn)
    const unsub2 = session.subscribe(sharedFn)
    const unsubTrack = session.subscribe((ev) => subEvents.push(ev))

    const first = await session.run({ text: 'first turn' })
    expect(first.status).toBe('completed')
    await secondTurn
    await waitFor(() => events.filter((e) => e.type === 'run.completed').length === 2)

    // Both onEvent and subscribe() must see strictly monotonic sequence 1..N without inversion!
    expect(events.map((e) => e.sequence)).toEqual(events.map((_, i) => i + 1))
    expect(subEvents.map((e) => e.sequence)).toEqual(events.map((e) => e.sequence))
    expect(subEvents.map((e) => e.type)).toEqual(events.map((e) => e.type))

    // Unsubscribing first handle of sharedFn keeps the second handle active
    unsub1()
    const callsBefore = sharedCalls.length
    await session.run({ text: 'third turn' })
    expect(sharedCalls.length).toBeGreaterThan(callsBefore)
    unsub2()
    unsubTrack()
  })

  it('scopes AbortSignal to its own runId, respects abort during ready flush, locks persistence on post-admit RPC failure, and recovers phase from compaction retry', async () => {
    // 1. Signal aborted inside ready callback must NOT send turn to Runtime
    const acReady = new AbortController()
    const { session: sReady, events: evReady } = await makeSession('simple', {
      onEvent: (ev) => {
        if (ev.type === 'session.state' && ev.state === 'ready') acReady.abort()
      },
    })
    const readyAbortRes = await sReady.run({ text: 'aborted in ready' }, { signal: acReady.signal })
    expect(readyAbortRes.status).toBe('cancelled')
    expect(evReady.some((e) => e.type === 'run.state')).toBe(false)

    // 2. Old AbortController firing during run.completed callback after run2 starts must NOT cancel run2
    const acOld = new AbortController()
    let run2Promise: Promise<ReturnType<AgentSession['run']> extends Promise<infer T> ? T : never> | undefined
    let sScopeRef!: AgentSession
    const { session: sScope } = await makeSession('simple', {
      onEvent: (ev) => {
        if (ev.type === 'run.completed' && !run2Promise) {
          run2Promise = sScopeRef.run({ text: 'run2 safe from old signal' })
          acOld.abort()
        }
      },
    })
    sScopeRef = sScope
    const r1 = await sScope.run({ text: 'run1' }, { signal: acOld.signal })
    expect(r1.status).toBe('completed')
    expect((await run2Promise)?.status).toBe('completed')

    // 3. Post-admit RPC rejection with session_persistence_failed locks persistence cleanly
    const { session: sPostAdmit, events: evPostAdmit } = await makeSession('persist-fail-after-admit', {
      persistence: 'create_or_resume',
    })
    const postAdmitRes = await sPostAdmit.run({ text: 'admit then fail persist' })
    expect(postAdmitRes.status).toBe('failed')
    expect(postAdmitRes.error?.code).toBe('session_persistence_failed')
    expect(postAdmitRes.persistenceError?.code).toBe('session_persistence_failed')
    expect(sPostAdmit.getState().persistence.locked).toBe(true)
    expect(evPostAdmit.filter((e) => e.type === 'session.persistence')).toHaveLength(1)

    // 4. Compaction ending while in retrying_model recovers phase, skips error on cancelled compaction, and suppresses legacy session_status
    const { session: sCompact, events: evCompact } = await makeSession('compaction-retry-cancel')
    const compactRes = await sCompact.run({ text: 'compact retry then cancel' })
    expect(compactRes.status).toBe('completed')
    const compEvs = evCompact.filter(
      (e): e is Extract<AgentEvent, { type: 'context.compaction' }> => e.type === 'context.compaction',
    )
    // Only started + skipped(cancelled) from compaction_status; zero duplicates from session_status!
    expect(compEvs.map((c) => c.phase)).toEqual(['started', 'skipped'])
    expect(compEvs[1]?.reason).toBe('cancelled')
    expect(compEvs[1]?.error).toBeUndefined()
    const phaseSeq = evCompact
      .filter((e): e is Extract<AgentEvent, { type: 'run.phase' }> => e.type === 'run.phase')
      .map((p) => p.phase)
    expect(phaseSeq).toEqual(['waiting_model', 'compacting', 'retrying_model', 'waiting_model', 'streaming_text'])
  })
})
