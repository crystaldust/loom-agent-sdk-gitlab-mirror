import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentEvent, AgentSession, ResponseReceipt } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

interface ToolCall {
  id: string
  name: string
  input: Record<string, unknown>
}

function reply(res: ServerResponse, requestNumber: number, tools: ToolCall[]): void {
  function frame(type: string, data: object = {}) {
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  frame('message_start', { message: {
    id: `msg_${requestNumber}`, type: 'message', role: 'assistant', content: [], model: 'fixture',
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
  } })
  if (requestNumber === 1) {
    tools.forEach(({ id, name, input }, index) => {
      frame('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
      frame('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
      frame('content_block_stop', { index })
    })
  } else {
    frame('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    frame('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Checking the next step.' } })
    if (requestNumber === 2) return
    frame('content_block_stop', { index: 0 })
  }
  frame('message_delta', { delta: { stop_reason: requestNumber === 1 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  frame('message_stop')
  res.end()
}

async function continueAfterModelTimeout({
  tools,
  answers,
  verifyWorkspace,
}: {
  tools: (workspace: string) => ToolCall[]
  answers?: Record<string, string>
  verifyWorkspace?: (workspace: string) => void
}) {
  const root = mkdtempSync(join(tmpdir(), 'sdk-continuation-tool-evidence-'))
  const workspace = join(root, 'workspace')
  const homeDir = join(root, 'home')
  mkdirSync(workspace)
  mkdirSync(homeDir)
  writeFileSync(join(workspace, 'sample.txt'), 'match fixture')

  const requests: string[] = []
  const events: AgentEvent[] = []
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
        res.writeHead(404).end()
        return
      }
      let body = ''
      for await (const chunk of req.setEncoding('utf8')) body += chunk
      requests.push(JSON.stringify(JSON.parse(body).messages))
      reply(res, requests.length, tools(workspace))
    })().catch(() => res.destroy())
  })

  let session: AgentSession | undefined
  let answerReceipt: Promise<ResponseReceipt | Error> | undefined
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing fixture address')
    session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      permissionMode: 'bypassPermissions',
      model: {
        protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${address.port}/anthropic`, model: 'fixture',
        apiKey: 'continuation-tool-evidence-fixture', maxContextTokens: 64_000, maxOutputTokens: 8192,
        timeouts: { streamIdleMs: 350 },
      },
      onEvent(event) {
        events.push(event)
        if (session && answers && event.type === 'interaction.requested' && event.interaction.kind === 'question') {
          answerReceipt = session.respond({
            kind: 'question', interactionId: event.interaction.interactionId, answers,
          }).catch((error: Error) => error)
        }
      },
    }, { homeDir, runtimePath: HOST_RUNTIME })

    await expect(session.run({ text: 'Complete the fixture steps and then finish.' }, { signal: AbortSignal.timeout(10_000) }))
      .resolves.toMatchObject({ status: 'failed', error: { code: 'model_timeout' } })
    expect(session.getState().lifecycle).toBe('ready')
    if (answers) expect(await answerReceipt).toMatchObject({ status: 'applied' })
    verifyWorkspace?.(workspace)

    await expect(session.run({ text: '继续' }, { signal: AbortSignal.timeout(10_000) }))
      .resolves.toMatchObject({ status: 'completed' })
    expect(requests).toHaveLength(3)
    return { events, sameTurnToolResults: requests[1]!, continuation: requests[2]! }
  } finally {
    try {
      await session?.dispose()
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}

it.skipIf(process.platform === 'win32')('omits ambiguous completed tool evidence while retaining unambiguous tools', async () => {
  const { events, continuation } = await continueAfterModelTimeout({
    tools: workspace => [
      { id: 'duplicate_tool', name: 'Bash', input: { command: 'sleep 0.1 && printf success', description: 'Successful step A' } },
      { id: 'duplicate_tool', name: 'Bash', input: { command: 'exit 17', description: 'Failed step B' } },
      { id: 'unique_tool', name: 'Read', input: { file_path: join(workspace, 'sample.txt') } },
    ],
  })
  expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', toolUseId: 'unique_tool', isError: false }))
  expect(continuation).toContain('unique_tool')
  expect(continuation).not.toContain('duplicate_tool')
  expect(continuation).not.toContain('Failed step B')
})

it.skipIf(process.platform === 'win32')('retains a successful workspace mutation ahead of read-only tool evidence', async () => {
  const { events, continuation } = await continueAfterModelTimeout({
    tools: workspace => [
      { id: 'workspace_mutation', name: 'Bash', input: { command: 'printf one > step-one.txt', description: 'Write step one marker' } },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `read_inspection_${index}`, name: 'Grep',
        input: { pattern: 'match fixture', path: workspace, output_mode: 'content' },
      })),
    ],
    verifyWorkspace: workspace => expect(readFileSync(join(workspace, 'step-one.txt'), 'utf8')).toBe('one'),
  })
  expect(events.filter(event => event.type === 'tool.completed' && !event.isError)).toHaveLength(13)
  expect(continuation).toContain('workspace_mutation')
  expect(continuation).toContain('Write step one marker')
})

it('retains both the question and the submitted answer in the continuation', async () => {
  const question = 'Which target should the next step verify?'
  const answer = 'The existing deployment'
  const { sameTurnToolResults, continuation } = await continueAfterModelTimeout({
    tools: () => [{ id: 'target_question', name: 'AskUserQuestion', input: { questions: [{
      question, header: 'Target', multiSelect: false, options: [
        { label: 'A fresh deployment', description: 'Create another target' },
        { label: answer, description: 'Verify the existing target' },
      ],
    }] } }],
    answers: { [question]: answer },
  })
  expect(sameTurnToolResults).toContain(answer)
  expect(continuation).toContain('target_question')
  expect(continuation).toContain(question)
  expect(continuation).toContain(answer)
})
