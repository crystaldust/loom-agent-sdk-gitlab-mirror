import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'

const HOST_RUNTIME = join(
  process.cwd(),
  'dist',
  'runtime',
  `${process.platform}-${process.arch}`,
  'loom-runtime',
)

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function sendAnthropicSseText(res: ServerResponse, text: string): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 12 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseToolUse(
  res: ServerResponse,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_tool',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  })
  tools.forEach((t, idx) => {
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: idx })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

async function waitForEvent(
  events: AgentEvent[],
  pred: (e: AgentEvent) => boolean,
  timeoutMs = 15000,
): Promise<AgentEvent> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = events.find(pred)
    if (found) return found
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`Timed out waiting for event. Received: ${events.map((e) => e.type).join(', ')}`)
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe.skipIf(!existsSync(HOST_RUNTIME))('Real compiled Runtime E2E with controllable Anthropic SSE server', () => {
  it('completes tool loop, domain knowledge read, submit_result, symlink rejection, and zero JSONL persistence', async () => {
    const root = makeTempDir('e2e-main-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    const outsideDir = join(root, 'outside')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    writeFileSync(join(dkDir, 'README.md'), '# Robotics Spec\nSee `protocol.md` for frame rules.')
    writeFileSync(join(dkDir, 'protocol.md'), '# Frame Protocol\nUse magic header 0xAA55.')
    const secretPath = join(outsideDir, 'secret.txt')
    writeFileSync(secretPath, 'TOP_SECRET_OUTSIDE_FILE')
    symlinkSync(secretPath, join(dkDir, 'escape.md'))

    const capturedRequests: Array<{ url: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }> = []
    let turnCall = 0

    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        const body = await readJsonBody(req)
        capturedRequests.push({ url: req.url, headers: req.headers, body })
        turnCall++
        if (turnCall === 1) {
          // 1st model call: read domain doc + attempt symlink escape + write workspace artifact
          sendAnthropicSseToolUse(res, [
            { id: 'tu_read_ok', name: 'Read', input: { file_path: join(dkDir, 'protocol.md') } },
            { id: 'tu_read_esc', name: 'Read', input: { file_path: join(dkDir, 'escape.md') } },
            { id: 'tu_write_ok', name: 'Write', input: { file_path: join(workspace, 'out.json'), content: '{"header":"0xAA55"}' } },
          ])
        } else if (turnCall === 2) {
          // 2nd model call: submit_result
          sendAnthropicSseToolUse(res, [
            {
              id: 'tu_submit',
              name: 'submit_result',
              input: { data: { header: '0xAA55' }, files: [{ path: 'out.json' }] },
            },
          ])
        } else {
          sendAnthropicSseText(res, 'All verified and submitted.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      instructions: 'Always follow robotics spec.',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-secret-memory-only',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 30000,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const { runId } = await session.send({ text: 'Generate out.json following the domain protocol.' })
      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(completed.type).toBe('run.completed')

      // Verify sanitized outbound request
      expect(capturedRequests.length).toBeGreaterThanOrEqual(3)
      const firstReq = capturedRequests[0]!
      expect(firstReq.url).toMatch(/^\/anthropic\/v1\/messages/)
      expect(firstReq.headers['x-api-key']).toBe('sk-e2e-secret-memory-only')
      expect(firstReq.headers['authorization']).toBe('Bearer sk-e2e-secret-memory-only')
      expect(firstReq.body.model).toBe('deepseek-chat')
      expect(firstReq.body.max_tokens).toBeLessThanOrEqual(8192)
      expect(firstReq.body).not.toHaveProperty('thinking')
      expect(firstReq.body).not.toHaveProperty('session_id')

      const toolNames = ((firstReq.body.tools as Array<{ name: string }>) ?? []).map((t) => t.name).sort()
      expect(toolNames).toEqual([
        'AskUserQuestion',
        'Bash',
        'Edit',
        'Glob',
        'Grep',
        'Read',
        'Write',
        'submit_result',
      ])
      const bashTool = (firstReq.body.tools as Array<{ name: string; input_schema?: { properties?: Record<string, unknown> } }>).find(
        (t) => t.name === 'Bash',
      )
      expect(bashTool?.input_schema?.properties).not.toHaveProperty('run_in_background')

      // Verify symlink escape was blocked and never leaked outside content
      const escapeCompleted = events.find(
        (e) => e.type === 'tool.completed' && e.toolUseId === 'tu_read_esc',
      )
      expect(escapeCompleted?.type === 'tool.completed' && escapeCompleted.isError).toBe(true)
      const secondReqStr = JSON.stringify(capturedRequests[1]!.body)
      expect(secondReqStr).not.toContain('TOP_SECRET_OUTSIDE_FILE')

      // Verify no approval prompt was triggered for workspace Write or dkDir Read
      expect(events.some((e) => e.type === 'interaction.requested')).toBe(false)

      // Verify RunResult
      if (completed.type === 'run.completed') {
        expect(completed.result.runId).toBe(runId)
        expect(completed.result.status).toBe('completed')
        expect(completed.result.text).toBe('All verified and submitted.')
        expect(completed.result.data).toEqual({ header: '0xAA55' })
        expect(completed.result.files).toHaveLength(1)
        expect(completed.result.files[0]!.name).toBe('out.json')
        expect(completed.result.referenceFiles).toHaveLength(1)
        expect(completed.result.referenceFiles[0]).toMatch(/protocol\.md$/)
      }

      // Verify no conversation journal or session artifacts were created under homeDir/.loom
      const allHomeFiles = listFilesRecursive(homeDir).map((f) => f.replaceAll('\\', '/'))
      expect(allHomeFiles.filter((f) => f.includes('/projects/') && f.endsWith('.jsonl'))).toEqual([])
      expect(allHomeFiles.filter((f) => f.includes('/agent-sdk/locks/') || f.includes('/agent-sdk/artifacts/'))).toEqual([])
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('fails closed when SSE stream closes after partial block without message_stop', async () => {
    const root = makeTempDir('e2e-sse-eof-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        writeSseEvent(res, 'message_start', {
          type: 'message_start',
          message: {
            id: 'msg_trunc',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'deepseek-chat',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        })
        writeSseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        writeSseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Truncated half answer' },
        })
        writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        // Intentionally end HTTP stream cleanly WITHOUT message_delta / message_stop!
        res.end()
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-secret-eof',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 10000,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      await session.send({ text: 'Trigger premature SSE close' })
      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(completed.type).toBe('run.completed')
      if (completed.type === 'run.completed') {
        expect(completed.result.status).toBe('failed')
        expect(completed.result.error?.code).toBe('stream_interrupted')
      }
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('handles Bash approval, AskUserQuestion, submit_result retry recovery, and race-free ready event', async () => {
    const root = makeTempDir('e2e-interact-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(join(workspace, 'report.txt'), 'ok')

    const capturedInteractiveRequests: Record<string, unknown>[] = []
    let turnCall = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedInteractiveRequests.push(await readJsonBody(req))
        turnCall++
        if (turnCall === 1) {
          sendAnthropicSseToolUse(res, [
            { id: 'tu_bash', name: 'Bash', input: { command: 'node -e "process.stdout.write(\'ok\')"' } },
          ])
        } else if (turnCall === 2) {
          sendAnthropicSseToolUse(res, [
            {
              id: 'tu_ask',
              name: 'AskUserQuestion',
              input: {
                questions: [
                  {
                    question: 'Which report formats?',
                    header: 'Formats',
                    options: [
                      { label: 'JSON', description: 'Structured report' },
                      { label: 'Text', description: 'Readable report' },
                    ],
                    multiSelect: true,
                  },
                ],
              },
            },
          ])
        } else if (turnCall === 3) {
          // 1st submit_result intentionally fails because missing.txt does not exist
          sendAnthropicSseToolUse(res, [
            { id: 'tu_sub_fail', name: 'submit_result', input: { files: [{ path: 'missing.txt' }] } },
          ])
        } else if (turnCall === 4) {
          // 2nd submit_result recovers with existing file
          sendAnthropicSseToolUse(res, [
            { id: 'tu_sub_ok', name: 'submit_result', input: { data: { confirmed: true }, files: [{ path: 'report.txt' }] } },
          ])
        } else {
          sendAnthropicSseText(res, 'Interaction and recovery completed.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    let assignedSession: AgentSession | undefined
    let readyCallbackSawAssignedSession = false

    assignedSession = await SessionOwner.create({
      workspaceRoot: workspace,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-interact',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.type === 'session.state' && ev.state === 'ready') {
          readyCallbackSawAssignedSession = assignedSession !== undefined && assignedSession.getState().lifecycle === 'ready'
        }
      },
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      await assignedSession.send({ text: 'Run interactive workflow' })

      const bashReq = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'approval',
        15000,
      )
      if (bashReq.type === 'interaction.requested') {
        const receipt = await assignedSession.respond({
          interactionId: bashReq.interaction.interactionId,
          kind: 'approval',
          decision: 'allow',
        })
        expect(receipt.status).toBe('applied')
      }

      const askReq = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'question',
        15000,
      )
      if (askReq.type === 'interaction.requested' && askReq.interaction.kind === 'question') {
        const questionId = askReq.interaction.questions[0]!.id
        const receipt = await assignedSession.respond({
          interactionId: askReq.interaction.interactionId,
          kind: 'question',
          answers: { [questionId]: ['JSON', 'Text'] },
        })
        expect(receipt.status).toBe('applied')
      }

      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(readyCallbackSawAssignedSession).toBe(true)
      expect(JSON.stringify(capturedInteractiveRequests[2])).toContain('JSON, Text')
      expect(events.find(event => event.type === 'tool.completed' && event.toolUseId === 'tu_ask'))
        .toMatchObject({ isError: false })
      expect(completed.type).toBe('run.completed')
      if (completed.type === 'run.completed') {
        expect(completed.result.status).toBe('completed')
        expect(completed.result.data).toEqual({ confirmed: true })
        expect(completed.result.files.map((f) => f.name)).toEqual(['report.txt'])
      }
    } finally {
      await assignedSession.dispose()
      server.close()
    }
  })
})

function listFilesRecursive(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(p))
    } else {
      out.push(p)
    }
  }
  return out
}
