import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession, type SessionState } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const dirs: string[] = []
const sessions: AgentSession[] = []

async function fixture(mode: string, onEvent?: (event: AgentEvent) => void, thinking?: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-contract-'))
  dirs.push(dir)
  const homeDir = join(dir, 'home')
  mkdirSync(homeDir, { recursive: true })
  const runtimePath = join(dir, 'runtime.mjs')
  writeFileSync(runtimePath, `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const mode = ${JSON.stringify(mode)};
let threadId, replies = 0;
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
const notification = value => ({method:'event',params:{threadId,event:value}});
const event = value => send(notification(value));
const result = () => event({type:'result',subtype:'success',durationMs:1,isError:false});
const rl = createInterface({input:process.stdin});
rl.on('close', () => process.exit(0));
rl.on('line', line => {
 const msg=JSON.parse(line), ack=value=>send({id:msg.id,result:value});
 if(msg.method==='initialize') {
  const caps = mode==='no-thread-capability' ? [] : mode==='no-journal-capability' ? ['thread-api'] : ['thread-api','session-journal-v1'];
  if(mode==='old-document-contract') caps.push('sdk-document-provider-scope-v1');
  return ack({protocolVersion:'v1',serverInfo:{name:'fake',version:'0.1.0'},capabilities:caps});
 }
 if(msg.method==='thread/start') {
  if(mode==='old-thinking-contract' && Object.hasOwn(msg.params.modelConfig,'thinking')) {
   return send({id:msg.id,error:{code:'invalid_config',message:'Old Runtime cannot read the thinking field'}});
  }
  threadId=msg.params.threadId;return ack({threadId,logId:'fixture-log'});
 }
 if(msg.method==='thread/stop') return ack({ok:true});
 if(msg.method==='turn/send') {
  if(mode==='user-message-redaction' && msg.params.text!=='use abc') {
   return send({id:msg.id,error:{code:'invalid_params',message:'Original turn text was changed'}});
  }
  if(mode==='null-frame') {process.stdout.write('null\\n');return;}
  if(mode==='rpc-error') return send({id:msg.id,error:{code:'model_auth_error',message:'Authentication rejected'}});
  if(mode==='quick-terminal') {result();return ack({ok:true});}
  if(mode==='old-document-contract') {
   if(['documentFileIds','documentFileExpirations','clearHistoricalDocuments'].some(key=>Object.hasOwn(msg.params,key))) {
    return send({id:msg.id,error:{code:'invalid_params',message:'Unknown document fields'}});
   }
   result();return ack({ok:true});
  }
  if(mode==='pre-admission-rejected') return send({id:msg.id,error:{code:'session_persistence_failed',message:'Admission rejected'}});
  if(mode==='pre-admission-missing') return ack({ok:true});
  if(mode==='pre-admission-exit') return process.exit(42);
  if(mode==='pre-admission-blocked') return;
  if(mode.startsWith('persistent-cancel-')) {
   const accepted = {type:'turn_accepted',runId:msg.params.messageId,logId:'fixture-log'};
   if(mode==='persistent-cancel-before-admission') {
    const frames = [notification({type:'api_retry',attempt:1}),notification(accepted)];
    process.stdout.write(frames.map(frame=>JSON.stringify(frame)+'\\n').join(''));
   } else event(accepted);
   return setTimeout(()=>{
    event({type:'turn_finished',runId:msg.params.messageId,status:'cancelled'});
    ack({ok:true});
   },120);
  }
  if(mode==='delayed-terminal' || mode==='cancel-terminal') {result();return setTimeout(()=>ack({ok:true}),120);}
  if(mode==='wrong-id') {result();return send({id:msg.id+999,result:{ok:true}});}
  if(mode==='coerced-id') {result();return send({id:String(msg.id)+'e0',result:{ok:true}});}
  if(mode==='stdout-eof') {process.stdout.end();return;}
  if(mode==='wrong-notification-version') {send({jsonrpc:'9.9',method:'event',params:{threadId,event:{type:'result',subtype:'success',durationMs:1,isError:false}}});return ack({ok:true});}
  if(mode==='malformed') {event({type:'result',isError:'no'});return;}
  if(mode==='live-snapshot') {
   event({type:'partial_assistant_text',messageId:'a1',blockIndex:0,delta:'partial',accumulated:'partial'});
   event({type:'assistant_text',messageId:'a1',text:'complete'});
   event({type:'partial_assistant_text',messageId:'a2',blockIndex:0,delta:'working',accumulated:'working'});
   event({type:'tool_use',toolUseId:'t2',name:'Read',input:{file_path:'notes.md'}});
   event({type:'tool_progress',toolUseId:'t2',chunk:'x'.repeat(1200)});
   event({type:'tool_progress',toolUseId:'t2',chunk:' newest'});
  }
  event({type:'permission_request',requestId:'q1',toolName:'AskUserQuestion',toolUseId:'t1',input:{questions:mode==='duplicate-headers'?[{header:'Same',question:'Choose'},{header:'Same',question:'Another'}]:[{id:'choice',question:'Choose'}]}});
  if(mode==='live-snapshot') event({type:'permission_request',requestId:'p2',toolName:'Read',toolUseId:'t2',input:{file_path:'notes.md'}});
  if(mode==='terminal-pending') {result();ack({ok:true});}
  return;
 }
 if(msg.method==='turn/interrupt') return ack({ok:true});
 if(msg.method==='permission/respond') {
  replies++;
  if(mode==='question-wire' && JSON.stringify(msg.params.updatedInput?.answers)!==JSON.stringify({Choose:'one, two'})) return ack({ok:false});
  if(mode==='reject-response' && replies===1) return ack({ok:false});
  if(mode==='cancel-response') event({type:'permission_cancel',requestId:'q1',reason:'expired'});
  setTimeout(()=>ack({ok:true}),30);
 }
});
`)
  chmodSync(runtimePath, 0o755)
  const events: AgentEvent[] = []
  const session = await SessionOwner.create({
    workspaceRoot: dir,
    persistence: /^(pre-admission|persistent)-/.test(mode) ? 'create_or_resume' : 'disabled',
    model: { protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1/anthropic', model: 'test', apiKey: 'abc', maxContextTokens: 64000, maxOutputTokens: 8192, thinking },
    onEvent: event => { events.push(event); onEvent?.(event) },
  }, { homeDir, runtimePath })
  sessions.push(session)
  return { session, events }
}

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 2000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for contract event')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map(session => session.dispose()))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('session boundary regressions', () => {
  it('rejects document requests before admission when Runtime lacks document support', async () => {
    const { session, events } = await fixture('old-document-contract')
    await expect(session.send({ text: 'Read the file', documentFileIds: ['file-api-fixture'] }))
      .rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(session.send({ text: 'Continue without old files', clearHistoricalDocuments: true }))
      .rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(session.send({ text: 'Invalid option', clearHistoricalDocuments: 'true' } as never))
      .rejects.toMatchObject({ code: 'invalid_config' })
    expect(events.some(event => event.type === 'run.state' || event.type === 'run.completed')).toBe(false)
    await expect(session.run({ text: 'Text only', clearHistoricalDocuments: false, documentFileExpirations: {} }))
      .resolves.toMatchObject({ status: 'completed' })
  })
  it('rejects a runtime that cannot confirm the thread capability or journal capability', async () => {
    await expect(fixture('no-thread-capability')).rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(fixture('no-journal-capability')).rejects.toMatchObject({ code: 'protocol_mismatch' })
  })
  it('requires the Thinking capability only when explicitly enabled', async () => {
    await expect(fixture('old-thinking-contract', undefined, true)).rejects.toMatchObject({
      code: 'protocol_mismatch',
      message: expect.stringContaining('sdk-thinking-v1'),
    })
    await expect(fixture('old-thinking-contract', undefined, false)).resolves.toMatchObject({ session: expect.anything() })
  })
  it('rejects new work as soon as disposal starts, including reentrant callbacks', async () => {
    const { session, events } = await fixture('normal')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    const closing = session.dispose()
    await expect(session.send({ text: 'during disposal' })).rejects.toMatchObject({ code: 'session_closed' })
    await closing
    expect(events.filter(event => event.type === 'run.completed')).toHaveLength(1)
  })

  it('does not claim applied or remove a pending question when the runtime rejects its response', async () => {
    const { session, events } = await fixture('reject-response')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    const response = { interactionId: 'q1', kind: 'question' as const, answers: { choice: 'yes' } }
    await expect(session.respond(response)).rejects.toMatchObject({ code: 'protocol_mismatch' })
    expect(session.getState().activeRun?.pendingInteraction?.interactionId).toBe('q1')
    expect(events.filter(event => event.type === 'interaction.resolved')).toHaveLength(0)
    expect((await session.respond(response)).status).toBe('applied')
  })

  it('waits for the same RPC confirmation for concurrent duplicate responses', async () => {
    const { session, events } = await fixture('normal')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    const response = { interactionId: 'q1', kind: 'question' as const, answers: { choice: 'yes' } }
    const first = session.respond(response)
    const second = session.respond(response)
    expect(await first).toEqual({ interactionId: 'q1', status: 'applied' })
    expect(await second).toEqual({ interactionId: 'q1', status: 'duplicate' })
    expect(events.filter(event => event.type === 'interaction.resolved')).toHaveLength(1)
  })

  it('bridges public question IDs and multi-select arrays to the backend answer format', async () => {
    const { session, events } = await fixture('question-wire')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    expect(await session.respond({ interactionId: 'q1', kind: 'question', answers: { choice: ['one', 'two'] } }))
      .toEqual({ interactionId: 'q1', status: 'applied' })
  })

  it('rejects an answer key that does not belong to a pending question', async () => {
    const { session, events } = await fixture('normal')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    await expect(session.respond({ interactionId: 'q1', kind: 'question', answers: { unknown: 'answer' } }))
      .rejects.toMatchObject({ code: 'invalid_config' })
    expect(session.getState().activeRun?.pendingInteraction?.interactionId).toBe('q1')
  })

  it('assigns distinct question IDs even when two questions share a header', async () => {
    const { session, events } = await fixture('duplicate-headers')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    const interaction = session.getState().activeRun!.pendingInteraction!
    expect(interaction.kind).toBe('question')
    if (interaction.kind === 'question') {
      expect(new Set(interaction.questions.map(question => question.id)).size).toBe(2)
    }
  })

  it('reports expired when a permission is cancelled before its acknowledgement', async () => {
    const { session, events } = await fixture('cancel-response')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    expect(await session.respond({ interactionId: 'q1', kind: 'question', answers: {} })).toEqual({ interactionId: 'q1', status: 'expired' })
    expect(events.filter(event => event.type === 'interaction.resolved')).toHaveLength(1)
  })

  it('expires any unanswered interaction when its run ends', async () => {
    const { session, events } = await fixture('terminal-pending')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'run.completed'))
    expect(await session.respond({ interactionId: 'q1', kind: 'question', answers: {} })).toEqual({ interactionId: 'q1', status: 'expired' })
  })

  it('returns snapshots and event payloads that cannot mutate authoritative interaction input', async () => {
    const { session, events } = await fixture('normal')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))
    const pending = session.getState().activeRun!.pendingInteraction!
    if (pending.kind === 'question') pending.questions[0]!.question = 'corrupted'
    const requested = events.find(event => event.type === 'interaction.requested')!
    if (requested.type === 'interaction.requested' && requested.interaction.kind === 'question') requested.interaction.questions[0]!.question = 'also corrupted'
    const current = session.getState().activeRun!.pendingInteraction!
    expect(current.kind === 'question' && current.questions[0]!.question).toBe('Choose')
  })

  it('restores every live interaction, message and bounded tool preview at the event sequence', async () => {
    const snapshots: SessionState[] = []
    const { session, events } = await fixture('live-snapshot', event => {
      if (event.type === 'tool.progress' || event.type === 'interaction.requested') {
        const snapshot = session.getState()
        if (snapshot.sequence !== event.sequence) throw new Error('Callback observed an inconsistent sequence')
        snapshots.push(snapshot)
      }
    })
    const initial = session.getState()
    expect(initial.sequence).toBe(0)
    expect(initial.sessionInstanceId).toEqual(expect.any(String))
    const { runId } = await session.send({ text: 'show notes' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested' && event.interaction.interactionId === 'p2'))

    const snapshot = session.getState()
    expect(snapshot.sequence).toBe(events.length)
    expect(events.map(event => event.sequence)).toEqual(events.map((_, index) => index + 1))
    expect(events.every(event => event.sessionInstanceId === initial.sessionInstanceId)).toBe(true)
    expect(events).toContainEqual(expect.objectContaining({ type: 'run.state', status: 'started', userMessage: { messageId: runId, text: 'show notes' } }))
    const requested = events.find(event => event.type === 'interaction.requested' && event.interaction.interactionId === 'p2')!
    expect(snapshots.at(-1)).toMatchObject({ sequence: requested.sequence, activeRun: snapshot.activeRun })
    const run = snapshot.activeRun!
    expect(run.userMessage).toEqual({ messageId: runId, text: 'show notes' })
    expect(run.assistantMessages).toEqual([{ messageId: 'a1', text: 'complete' }, { messageId: 'a2', text: 'working' }])
    expect(run.activeTools).toEqual([{ toolUseId: 't2', toolName: 'Read', input: { file_path: 'notes.md' }, progressPreview: `${'x'.repeat(993)} newest` }])
    expect(run.pendingInteractions.map(interaction => interaction.interactionId)).toEqual(['q1', 'p2'])
    expect(run.pendingInteraction).toBe(run.pendingInteractions[0])
    run.activeTools[0]!.input.file_path = 'corrupted'
    run.assistantMessages[0]!.text = 'corrupted'
    expect(session.getState().activeRun?.activeTools[0]?.input.file_path).toBe('notes.md')
    expect(session.getState().activeRun?.assistantMessages[0]?.text).toBe('complete')

    await session.respond({ interactionId: 'q1', kind: 'question', answers: {} })
    expect(session.getState().activeRun?.pendingInteraction?.interactionId).toBe('p2')
    await session.respond({ interactionId: 'p2', kind: 'approval', decision: 'deny' })
    expect(session.getState().activeRun).toMatchObject({ pendingInteractions: [], status: 'running' })
    expect(session.getState().activeRun?.pendingInteraction).toBeUndefined()
    const other = await fixture('normal')
    expect(other.session.getState().sessionInstanceId).not.toBe(initial.sessionInstanceId)
  })

  it('redacts credentials from the public user message while preserving the Runtime input', async () => {
    const { session, events } = await fixture('user-message-redaction')
    const { runId } = await session.send({ text: 'use abc' })
    await waitFor(() => events.some(event => event.type === 'interaction.requested'))

    const userMessage = { messageId: runId, text: 'use [REDACTED]' }
    expect(session.getState().activeRun?.userMessage).toEqual(userMessage)
    expect(events).toContainEqual(expect.objectContaining({ type: 'run.state', status: 'started', userMessage }))
  })

  it.each([
    ['quick-terminal', 'completed', undefined],
    ['rpc-error', 'failed', 'model_auth_error'],
    ['stdout-eof', 'interrupted', 'runtime_crashed'],
  ])('resolves run from the unique terminal event for %s', async (mode, status, code) => {
    const { session, events } = await fixture(mode)
    const result = await session.run({ text: 'start' })
    expect(result.status).toBe(status)
    expect(result.error?.code).toBe(code)
    expect(events.filter(event => event.type === 'run.completed')).toEqual([expect.objectContaining({ result })])
    result.referenceFiles.push('external mutation')
    expect(session.getState().lastResult?.referenceFiles).toEqual([])
  })

  it.each([
    ['pre-admission-rejected', 'session_persistence_failed'],
    ['pre-admission-missing', 'protocol_mismatch'],
    ['pre-admission-exit', 'runtime_crashed'],
  ])('rejects a run without publishing its user message or terminal event for %s', async (mode, code) => {
    const { session, events } = await fixture(mode)
    const pending = session.run({ text: 'must be admitted first' })
    expect(session.getState().activeRun?.userMessage).toBeUndefined()
    await expect(pending).rejects.toMatchObject({ code })
    expect(events.filter(event => event.type === 'run.state' || event.type === 'run.completed')).toEqual([])
  })

  it('rejects a run closed before admission and keeps send and run under one busy guard', async () => {
    const { session, events } = await fixture('pre-admission-blocked')
    const pending = expect(session.run({ text: 'blocking admission' })).rejects.toMatchObject({ code: 'session_closed' })
    await expect(session.send({ text: 'competing send' })).rejects.toMatchObject({ code: 'session_busy' })
    await expect(session.run({ text: 'competing run' })).rejects.toMatchObject({ code: 'session_busy' })
    await session.dispose()
    await pending
    expect(events.filter(event => event.type === 'run.state' || event.type === 'run.completed')).toEqual([])
  })

  it('resolves an admitted run disposed from its started callback', async () => {
    let closed: Promise<void> | undefined
    const { session, events } = await fixture('normal', event => {
      if (event.type === 'run.state' && event.status === 'started') closed = session.dispose()
    })
    const result = await session.run({ text: 'close during started' })
    expect(result).toMatchObject({ status: 'interrupted', error: { code: 'session_closed' } })
    expect(events.filter(event => event.type === 'run.completed')).toEqual([expect.objectContaining({ result })])
    await closed
  })

  it.each(['persistent-cancel-before-admission', 'persistent-cancel-on-started'])(
    'publishes cancellation once when the host calls cancel reentrantly for %s', async (mode) => {
      let cancelled: Promise<{ confirmed: boolean }> | undefined
      const { session, events } = await fixture(mode, event => {
        if (mode === 'persistent-cancel-before-admission' ? event.type === 'diagnostic'
          : event.type === 'run.state' && event.status === 'started') {
          cancelled = session.cancel()
        }
      })
      expect(await session.run({ text: 'cancel during admission' })).toMatchObject({ status: 'cancelled' })
      expect(await cancelled).toEqual({ confirmed: true })
      expect(events.filter(event => event.type === 'run.state' && event.status === 'cancelling')).toHaveLength(1)
    },
  )

  it('keeps a run occupied during interaction expiry, then accepts reentrant work after the terminal event', async () => {
    let beforeTerminal: Promise<unknown> | undefined
    let afterTerminal: Promise<{ runId: string }> | undefined
    const { session } = await fixture('terminal-pending', event => {
      if (event.type === 'interaction.resolved') beforeTerminal ??= session.send({ text: 'too early' }).catch(error => error)
      if (event.type === 'run.completed') afterTerminal ??= session.send({ text: 'next turn' })
    })
    const completed = await session.run({ text: 'first turn' })
    expect(await beforeTerminal).toMatchObject({ code: 'session_busy' })
    expect(await afterTerminal).toEqual({ runId: expect.not.stringMatching(completed.runId) })
  })

  it('keeps the session busy until the runtime has drained the previous turn RPC', async () => {
    const { session, events } = await fixture('delayed-terminal')
    await session.send({ text: 'start' })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(events.some(event => event.type === 'run.completed')).toBe(false)
    await expect(session.send({ text: 'premature' })).rejects.toMatchObject({ code: 'session_busy' })
    await waitFor(() => events.some(event => event.type === 'run.completed'))
  })

  it('fails closed on malformed terminal events instead of leaving a run pending forever', async () => {
    const { session, events } = await fixture('malformed')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'run.completed'))
    expect(session.getState().lastResult?.error?.code).toBe('protocol_mismatch')
    expect(session.getState().lifecycle).toBe('unavailable')
  })

  it('handles the runtime string RPC error code without ignoring the response', async () => {
    const { session, events } = await fixture('rpc-error')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'run.completed'))
    expect(session.getState().lastResult?.status).toBe('failed')
    expect(session.getState().lastResult?.error?.code).toBe('model_auth_error')
  })

  it('rejects a null protocol frame without crashing the host', async () => {
    const { session, events } = await fixture('null-frame')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'run.completed'))
    expect(session.getState().lastResult?.error?.code).toBe('protocol_mismatch')
    expect(session.getState().lifecycle).toBe('unavailable')
  })

  it('does not publish an interaction after a waiting-state callback cancels it', async () => {
    let current: AgentSession
    let cancelled: Promise<{ confirmed: boolean }> | undefined
    const { session, events } = await fixture('normal', event => {
      if (event.type === 'run.state' && event.status === 'waiting_input') cancelled = current.cancel()
    })
    current = session
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'interaction.resolved'))
    expect(events.filter(event => event.type === 'interaction.requested')).toHaveLength(0)
    await session.dispose()
    await cancelled
  })

  it('reports cancelled when cancellation races a terminal frame awaiting turn acknowledgement', async () => {
    const { session, events } = await fixture('cancel-terminal')
    await session.send({ text: 'start' })
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(await session.cancel()).toEqual({ confirmed: true })
    expect(session.getState().lastResult?.status).toBe('cancelled')
    expect(events.filter(event => event.type === 'run.completed')).toHaveLength(1)
  })

  for (const mode of ['wrong-id', 'coerced-id', 'wrong-notification-version']) {
    it(`fails closed on ${mode} instead of accepting or ignoring an invalid identity`, async () => {
      const { session, events } = await fixture(mode)
      await session.send({ text: 'start' })
      await waitFor(() => events.some(event => event.type === 'run.completed'))
      expect(session.getState().lastResult?.error?.code).toBe('protocol_mismatch')
      expect(session.getState().lifecycle).toBe('unavailable')
    })
  }

  it('fails closed when the stdout channel ends while the runtime stays alive', async () => {
    const { session, events } = await fixture('stdout-eof')
    await session.send({ text: 'start' })
    await waitFor(() => events.some(event => event.type === 'run.completed'))
    expect(session.getState().lastResult?.error?.code).toBe('runtime_crashed')
    expect(session.getState().lifecycle).toBe('unavailable')
  })
})
