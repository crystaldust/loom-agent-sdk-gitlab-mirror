import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const dirs: string[] = []
const sessions: AgentSession[] = []

async function fixture(mode: string, onEvent?: (event: AgentEvent) => void) {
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
const event = value => send({method:'event',params:{threadId,event:value}});
const result = () => event({type:'result',subtype:'success',durationMs:1,isError:false});
const rl = createInterface({input:process.stdin});
rl.on('close', () => process.exit(0));
rl.on('line', line => {
 const msg=JSON.parse(line), ack=value=>send({id:msg.id,result:value});
 if(msg.method==='initialize') {
  const caps = mode==='no-thread-capability' ? [] : mode==='no-journal-capability' ? ['thread-api'] : ['thread-api','session-journal-v1'];
  return ack({protocolVersion:'v1',serverInfo:{name:'fake',version:'0.1.0'},capabilities:caps});
 }
 if(msg.method==='thread/start') {threadId=msg.params.threadId;return ack({threadId});}
 if(msg.method==='thread/stop') return ack({ok:true});
 if(msg.method==='turn/send') {
  if(mode==='null-frame') {process.stdout.write('null\\n');return;}
  if(mode==='rpc-error') return send({id:msg.id,error:{code:'model_auth_error',message:'Authentication rejected'}});
  if(mode==='delayed-terminal' || mode==='cancel-terminal') {result();return setTimeout(()=>ack({ok:true}),120);}
  if(mode==='wrong-id') {result();return send({id:msg.id+999,result:{ok:true}});}
  if(mode==='coerced-id') {result();return send({id:String(msg.id)+'e0',result:{ok:true}});}
  if(mode==='stdout-eof') {process.stdout.end();return;}
  if(mode==='wrong-notification-version') {send({jsonrpc:'9.9',method:'event',params:{threadId,event:{type:'result',subtype:'success',durationMs:1,isError:false}}});return ack({ok:true});}
  if(mode==='malformed') {event({type:'result',isError:'no'});return;}
  event({type:'permission_request',requestId:'q1',toolName:'AskUserQuestion',toolUseId:'t1',input:{questions:mode==='duplicate-headers'?[{header:'Same',question:'Choose'},{header:'Same',question:'Another'}]:[{id:'choice',question:'Choose'}]}});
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
    persistence: 'disabled',
    model: { protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1/anthropic', model: 'test', apiKey: 'abc', maxContextTokens: 64000, maxOutputTokens: 8192 },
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
  it('rejects a runtime that cannot confirm the thread capability or journal capability', async () => {
    await expect(fixture('no-thread-capability')).rejects.toMatchObject({ code: 'protocol_mismatch' })
    await expect(fixture('no-journal-capability')).rejects.toMatchObject({ code: 'protocol_mismatch' })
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
