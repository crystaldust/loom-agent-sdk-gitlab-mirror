import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { createDirectoryLink } from '../helpers/directoryLink.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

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

function sendAnthropicSseEmptyEndTurn(res: ServerResponse, messageId = 'msg_empty'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 90, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseThinkingOnlyEndTurn(res: ServerResponse, thinking: string, messageId = 'msg_think'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 90, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'thinking', thinking: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 8 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseTextAndToolUse(
  res: ServerResponse,
  text: string,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_text_tool',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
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
  tools.forEach((t, idx) => {
    const blockIdx = idx + 1
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: blockIdx,
      content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: blockIdx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: blockIdx })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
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

describe('Real compiled Runtime E2E with controllable Anthropic SSE server', () => {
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
    createDirectoryLink(outsideDir, join(dkDir, 'escape'))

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
            { id: 'tu_read_esc', name: 'Read', input: { file_path: join(dkDir, 'escape', 'secret.txt') } },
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
        ...(process.platform === 'win32' ? [] : ['Bash']),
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
      if (process.platform !== 'win32') {
        expect(bashTool?.input_schema?.properties).not.toHaveProperty('run_in_background')
      }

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

  it('handles tool approval, AskUserQuestion, submit_result retry recovery, and race-free ready event', async () => {
    const root = makeTempDir('e2e-interact-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(join(workspace, 'report.txt'), 'ok')
    const approvalFile = join(homeDir, 'approval.txt')
    writeFileSync(approvalFile, 'Outside the workspace')

    const capturedInteractiveRequests: Record<string, unknown>[] = []
    let turnCall = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedInteractiveRequests.push(await readJsonBody(req))
        turnCall++
        if (turnCall === 1) {
          sendAnthropicSseToolUse(res, [
            process.platform === 'win32'
              ? { id: 'tu_approval', name: 'Read', input: { file_path: approvalFile } }
              : { id: 'tu_approval', name: 'Bash', input: { command: 'node -e "process.stdout.write(\'ok\')"' } },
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

      const approvalRequest = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'approval',
        15000,
      )
      if (approvalRequest.type === 'interaction.requested') {
        const receipt = await assignedSession.respond({
          interactionId: approvalRequest.interaction.interactionId,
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

  it('recovers once when model ends with empty end_turn after a domain knowledge Grep miss', async () => {
    const root = makeTempDir('e2e-empty-recover-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 机器人知识库\n包含通信协议文档。')
    writeFileSync(join(dkDir, 'protocol.md'), '---\ntitle: 帧格式规范\nkeywords: [帧头, 校验]\n---\n仅定义帧头。')

    const capturedBodies: Record<string, unknown>[] = []
    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        callCount++
        if (callCount === 1) {
          // Even when step 1 emitted preamble text before calling Grep, an empty final response must still recover.
          sendAnthropicSseTextAndToolUse(res, '正在检索知识库。', [
            { id: 'tu_grep_miss', name: 'Grep', input: { pattern: 'NON_EXISTENT_SPEC_TOKEN_XYZ', path: dkDir } },
          ])
        } else if (callCount === 2) {
          sendAnthropicSseEmptyEndTurn(res, 'msg_empty_after_miss')
        } else {
          sendAnthropicSseText(res, '知识库中未查到该配置，以下基于通用知识提供参考。')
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
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-empty-recover',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: '查询不存在的规范参数' })
      expect(result.status).toBe('completed')
      expect(result.text).toBe('知识库中未查到该配置，以下基于通用知识提供参考。')
      expect(callCount).toBe(3)
      expect(
        events.some(
          (e) => e.type === 'run.phase' && e.phase === 'recovering_output' && e.detail?.attempt === 1 && e.detail?.maxAttempts === 1,
        ),
      ).toBe(true)
      // Recovery prompt must be merged cleanly into the trailing user turn without injecting an empty assistant message.
      const thirdMessages = (capturedBodies[2]?.messages as Array<{ role: string }>) ?? []
      expect(thirdMessages.at(-1)?.role).toBe('user')
      expect(JSON.stringify(thirdMessages.at(-1))).toContain('without any visible text')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('fails closed with stream_interrupted when empty response persists after recovery and keeps session healthy', async () => {
    const root = makeTempDir('e2e-empty-fail-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        callCount++
        if (callCount === 1) {
          // Whitespace-only text block triggers recovery + tombstone discard
          sendAnthropicSseText(res, '   \n')
        } else if (callCount === 2) {
          // Thinking-only response after recovery exhausts budget and fails closed
          sendAnthropicSseThinkingOnlyEndTurn(res, 'Silent internal thought only.')
        } else {
          sendAnthropicSseText(res, 'Recovered cleanly on follow-up turn.')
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
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-empty-fail',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const failed = await session.run({ text: 'Trigger persistent empty response' })
      expect(failed.status).toBe('failed')
      expect(failed.error?.code).toBe('stream_interrupted')
      expect(callCount).toBe(2)
      expect(events.some((e) => e.type === 'message.discarded' && e.reason === 'stream_retry')).toBe(true)

      // Next turn on the same session remains clean and succeeds without poisoned empty assistant messages.
      const followUp = await session.run({ text: 'Follow up question' })
      expect(followUp.status).toBe('completed')
      expect(followUp.text).toBe('Recovered cleanly on follow-up turn.')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('exempts legitimate empty end_turn immediately following a valid submit_result batch', async () => {
    const root = makeTempDir('e2e-submit-empty-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        callCount++
        if (callCount === 1) {
          sendAnthropicSseToolUse(res, [
            { id: 'tu_submit_only', name: 'submit_result', input: { data: { kind: 'host-action.create-project' } } },
          ])
        } else {
          sendAnthropicSseEmptyEndTurn(res, 'msg_after_submit')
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
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-submit-empty',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: 'Submit action only' })
      expect(result.status).toBe('completed')
      expect(result.data).toEqual({ kind: 'host-action.create-project' })
      expect(callCount).toBe(2)
      expect(events.some((e) => e.type === 'run.phase' && e.phase === 'recovering_output')).toBe(false)
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('injects domain knowledge reference into system prompt without duplicating in user messages across turns and respects strict mode', async () => {
    const root = makeTempDir('e2e-dk-system-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 领域总览\n初始版本 V1。')
    writeFileSync(
      join(dkDir, 'network.md'),
      '---\ntitle: 链路中断恢复\nsummary: 断网重连与心跳超时策略\nkeywords: [断网, 重连]\n---\n# 链路\n',
    )

    const capturedBodies: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        sendAnthropicSseText(res, `Turn ${capturedBodies.length} answered.`)
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      domainKnowledgeMode: 'strict',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-dk-sys',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const turn1 = await session.run({ text: '第一轮问题' })
      expect(turn1.status).toBe('completed')

      // Update disk content between turns and verify live refresh with O(1) system injection
      writeFileSync(join(dkDir, 'README.md'), '# 领域总览\n更新版本 V2。')
      const turn2 = await session.run({ text: '第二轮问题' })
      expect(turn2.status).toBe('completed')

      expect(capturedBodies).toHaveLength(2)
      const sys1 = JSON.stringify(capturedBodies[0]?.system ?? '')
      const sys2 = JSON.stringify(capturedBodies[1]?.system ?? '')
      const msg1 = JSON.stringify(capturedBodies[0]?.messages ?? [])
      const msg2 = JSON.stringify(capturedBodies[1]?.messages ?? [])

      expect(sys1).toContain('<domain_knowledge_reference>')
      expect(sys1).toContain('network.md | 链路中断恢复 — 断网重连与心跳超时策略 [断网, 重连]')
      expect(sys1).toContain('Miss handling (strict mode)')
      expect(sys1).toContain('初始版本 V1')
      expect(msg1).not.toContain('<domain_knowledge_reference>')

      expect(sys2).toContain('更新版本 V2')
      expect(sys2).not.toContain('初始版本 V1')
      expect(sys2.match(/<domain_knowledge_reference>/g)).toHaveLength(1)
      expect(msg2).not.toContain('<domain_knowledge_reference>')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('preserves default temperature, places tail language policy after host instructions, and keeps language-preserving empty-response recovery', async () => {
    const root = makeTempDir('e2e-dp-lang-temp-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 行业资料\n用于验证系统提示词顺序。')

    const capturedBodies: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        if (capturedBodies.length === 1) {
          sendAnthropicSseEmptyEndTurn(res, 'msg_empty_lang')
        } else {
          sendAnthropicSseText(res, '好的，研发同事，已经为您处理完成。')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const hostInstructions = '请始终使用简体中文回复，并称呼用户为研发同事。'
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      instructions: hostInstructions,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-flash',
        apiKey: 'sk-e2e-dp-lang',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: '请帮我总结一下当前资料' })
      expect(result.status).toBe('completed')
      expect(result.text).toContain('已经为您处理完成')
      expect(capturedBodies).toHaveLength(2)

      for (const body of capturedBodies) {
        expect(body.temperature).toBe(1)
      }

      const systemBlocks = Array.isArray(capturedBodies[0]?.system)
        ? (capturedBodies[0]!.system as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n\n')
        : String(capturedBodies[0]?.system ?? '')

      const dkIdx = systemBlocks.indexOf('## Local Domain Knowledge Policy')
      const hostIdx = systemBlocks.indexOf(hostInstructions)
      const langPolicyIdx = systemBlocks.indexOf('## Response Language Policy (Strict)')
      expect(dkIdx).toBeGreaterThanOrEqual(0)
      expect(hostIdx).toBeGreaterThan(dkIdx)
      expect(langPolicyIdx).toBeGreaterThan(hostIdx)

      const recoveryMessages = capturedBodies[1]?.messages as Array<{ role?: string; content?: unknown }>
      const lastMsgText = JSON.stringify(recoveryMessages[recoveryMessages.length - 1] ?? '')
      expect(lastMsgText).toContain('reply exclusively in Simplified Chinese')
      expect(lastMsgText).toContain('Do not respond in English')
    } finally {
      await session.dispose()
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
