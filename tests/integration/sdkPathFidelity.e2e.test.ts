import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentEvent, AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

interface FixtureTool {
  id: string
  name: 'Read' | 'Write' | 'Grep'
  input: Record<string, string>
}

interface ToolResultBlock {
  type: string
  tool_use_id?: string
  content?: string
  is_error?: boolean
}

function reply(res: ServerResponse, tools: FixtureTool[], sequence: number): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const event = (type: string, data: object = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  event('message_start', { message: {
    id: `path-${sequence}`, type: 'message', role: 'assistant', content: [], model: 'fixture',
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
  } })
  tools.forEach(({ id, name, input }, index) => {
    event('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
    event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
    event('content_block_stop', { index })
  })
  if (tools.length === 0) {
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'File operations complete.' } })
    event('content_block_stop', { index: 0 })
  }
  event('message_delta', { delta: { stop_reason: tools.length > 0 ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } })
  event('message_stop')
  res.end()
}

interface FileFixture {
  workspace: string
  tools: FixtureTool[]
  skillsDirs?: string[]
  approvalToolIds?: string[]
}

async function runFixture(
  setup: (root: string) => FileFixture,
  verify: (fixture: FileFixture, tools: Map<string, ToolResultBlock>, approvals: AgentEvent[]) => void,
): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-path-test-')))
  const homeDir = join(root, 'home')
  mkdirSync(homeDir)
  const fixture = setup(root)
  const toolResults = new Map<string, ToolResultBlock>()
  const approvals: AgentEvent[] = []
  const decisions: Promise<unknown>[] = []
  let sequence = 0
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) body += chunk
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string | ToolResultBlock[] }> }
    for (const { content } of messages) {
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (block.type === 'tool_result' && block.tool_use_id) toolResults.set(block.tool_use_id, block)
      }
    }
    reply(res, sequence === 0 ? fixture.tools : [], ++sequence)
  })
  let session: AgentSession | undefined
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing SSE fixture address')
    session = await SessionOwner.create({
      workspaceRoot: fixture.workspace,
      skillsDirs: fixture.skillsDirs,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${address.port}`, model: 'fixture',
        apiKey: 'path-fixture-key', maxContextTokens: 64_000, maxOutputTokens: 8192, requestTimeoutMs: 5000,
      },
      onEvent: event => {
        if (event.type !== 'interaction.requested' || event.interaction.kind !== 'approval') return
        approvals.push(event)
        const { interactionId, toolUseId } = event.interaction
        const decision = fixture.approvalToolIds?.includes(toolUseId) ? 'allow' : 'deny'
        decisions.push(session!.respond({ kind: 'approval', interactionId, decision }))
      },
    }, { homeDir, runtimePath: HOST_RUNTIME })
    const result = await session.run({ text: 'Perform the fixture file operations.' })
    await Promise.all(decisions)
    expect(result).toMatchObject({ status: 'completed' })
    verify(fixture, toolResults, approvals)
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

it('uses the exact Unicode spellings for ordinary file reads, writes, and search', async () => {
  const composed = '资料-é.txt'
  const decomposed = '参考-e\u0301.txt'
  const created = '新建-e\u0301.txt'
  await runFixture(root => {
    const workspace = join(root, '客户 Cafe\u0301 Workspace')
    mkdirSync(workspace)
    writeFileSync(join(workspace, composed), 'composed-file-marker')
    writeFileSync(join(workspace, decomposed), 'decomposed-file-marker')
    return { workspace, tools: [
      { id: 'read-composed', name: 'Read', input: { file_path: composed } },
      { id: 'read-decomposed', name: 'Read', input: { file_path: join(workspace, decomposed) } },
      { id: 'grep-decomposed', name: 'Grep', input: { path: decomposed, pattern: 'decomposed-file-marker', output_mode: 'content' } },
      { id: 'write-decomposed', name: 'Write', input: { file_path: created, content: 'created-file-marker' } },
    ] }
  }, ({ workspace }, toolResults, approvals) => {
    expect(approvals).toEqual([])
    expect(toolResults.get('read-composed')?.content).toContain('composed-file-marker')
    expect(toolResults.get('read-decomposed')?.content).toContain('decomposed-file-marker')
    expect(toolResults.get('grep-decomposed')?.content).toContain('decomposed-file-marker')
    expect(toolResults.get('write-decomposed')?.is_error).not.toBe(true)
    expect(readFileSync(join(workspace, created), 'utf8')).toBe('created-file-marker')
  })
})

it.skipIf(process.platform === 'win32')('preserves a POSIX filename that ends in a space in reads and search results', async () => {
  await runFixture(root => {
    const workspace = join(root, 'workspace')
    mkdirSync(workspace)
    const filename = join(workspace, '参考.txt ')
    writeFileSync(filename, 'trailing-space-marker')
    return { workspace, approvalToolIds: ['read-space'], tools: [
      { id: 'read-space', name: 'Read', input: { file_path: filename } },
      { id: 'grep-space', name: 'Grep', input: { path: workspace, pattern: 'trailing-space-marker' } },
    ] }
  }, (_fixture, toolResults, approvals) => {
    expect(approvals).toHaveLength(1)
    expect(toolResults.get('read-space')?.content).toContain('trailing-space-marker')
    expect(toolResults.get('grep-space')?.content?.split('\n')).toContain('参考.txt ')
  })
})

it('keeps ordinary workspace files accessible with a local skill directory configured', async () => {
  await runFixture(root => {
    const workspace = join(root, '客户 Workspace')
    const skillsDir = join(root, 'skills')
    mkdirSync(workspace)
    mkdirSync(join(skillsDir, 'local-reference'), { recursive: true })
    writeFileSync(join(skillsDir, 'local-reference', 'SKILL.md'), '---\nname: local-reference\ndescription: Local fixture reference\n---\nReference content.')
    writeFileSync(join(workspace, 'ordinary.txt'), 'ordinary-workspace-marker')
    return { workspace, skillsDirs: [skillsDir], tools: [
      { id: 'read-ordinary', name: 'Read', input: { file_path: join(workspace, 'ordinary.txt') } },
      { id: 'grep-ordinary', name: 'Grep', input: { path: workspace, pattern: 'ordinary-workspace-marker', output_mode: 'content' } },
      { id: 'write-ordinary', name: 'Write', input: { file_path: join(workspace, 'created.txt'), content: 'created-workspace-marker' } },
    ] }
  }, ({ workspace }, toolResults, approvals) => {
    expect(approvals).toEqual([])
    expect(toolResults.get('read-ordinary')?.content).toContain('ordinary-workspace-marker')
    expect(toolResults.get('grep-ordinary')?.content).toContain('ordinary-workspace-marker')
    expect(toolResults.get('write-ordinary')?.is_error).not.toBe(true)
    expect(readFileSync(join(workspace, 'created.txt'), 'utf8')).toBe('created-workspace-marker')
  })
})
