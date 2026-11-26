import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AppServerClient } from '../../src/appServerClient.js'
import { buildIsolatedRuntimeEnv } from '../../src/env.js'
import { deriveSdkStoragePaths, getSessionLockPath } from '../../src/internalDeps.js'
import { deletePersistedSessionState, SessionOwner } from '../../src/sessionOwner.js'
import { listPersistedSessions, readSessionMessages, resolvePersistedOpenPlan } from '../../src/sessionStore.js'
import type { AgentSession, ModelConfig } from '../../src/types.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

interface FixtureTool {
  id: string
  name: 'Read' | 'Grep' | 'Write'
  input: Record<string, string>
}

interface ToolResultBlock {
  type: string
  tool_use_id?: string
  content?: string
  is_error?: boolean
}

function makeDeepDirectory(parent: string, minLength: number): string {
  let dir = parent
  while (dir.length < minLength) dir = join(dir, 'long directory component')
  mkdirSync(dir, { recursive: true })
  return dir
}

async function startModelFixture(tools: FixtureTool[] = []) {
  let requestNumber = 0
  const results = new Map<string, ToolResultBlock>()
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req.setEncoding('utf8')) raw += chunk
    const { messages } = JSON.parse(raw) as { messages: Array<{ content: string | ToolResultBlock[] }> }
    for (const message of messages) {
      if (!Array.isArray(message.content)) continue
      for (const block of message.content) {
        if (block.type === 'tool_result' && block.tool_use_id) results.set(block.tool_use_id, block)
      }
    }
    requestNumber++
    const requestedTools = requestNumber === 1 ? tools : []
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const event = (type: string, data: object = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    event('message_start', { message: {
      id: `longpath-${requestNumber}`, type: 'message', role: 'assistant', content: [], model: 'fixture',
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
    } })
    if (requestedTools.length > 0) {
      for (const [index, { id, name, input }] of requestedTools.entries()) {
        event('content_block_start', { index, content_block: { type: 'tool_use', id, name, input: {} } })
        event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } })
        event('content_block_stop', { index })
      }
    } else {
      event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Long path fixture completed.' } })
      event('content_block_stop', { index: 0 })
    }
    event('message_delta', { delta: { stop_reason: requestedTools.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } })
    event('message_stop')
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Missing SSE fixture address')
  const model: ModelConfig = {
    protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${address.port}`, model: 'fixture',
    apiKey: 'long-path-fixture-key', maxContextTokens: 64_000, maxOutputTokens: 8192, requestTimeoutMs: 5000,
  }
  return {
    model,
    results,
    async close() {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

describe.skipIf(process.platform !== 'win32')('Windows long paths with compiled Runtime', () => {
  it('runs file tools from the logical workspace when Windows cannot use it as process cwd', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-win-cwd-')))
    const workspaceRoot = makeDeepDirectory(join(root, '工作区'), 270)
    const homeDir = join(root, 'home')
    mkdirSync(homeDir)
    const source = '文件 sample.txt'
    const resultName = '新建 result.txt'
    const marker = 'long-workspace-marker'
    writeFileSync(join(workspaceRoot, source), marker)
    const fixture = await startModelFixture([
      { id: 'long-read', name: 'Read', input: { file_path: source } },
      { id: 'long-grep', name: 'Grep', input: { pattern: marker, output_mode: 'content' } },
      { id: 'long-write', name: 'Write', input: { file_path: resultName, content: 'written under the workspace' } },
    ])

    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot, model: fixture.model, persistence: 'disabled', onEvent: () => {},
      }, { homeDir, runtimePath: HOST_RUNTIME })
      const result = await session.run({ text: 'Use the files in this workspace.' }, { signal: AbortSignal.timeout(8000) })
      expect(result.status).toBe('completed')
      expect(fixture.results.get('long-read')).toMatchObject({ content: expect.stringContaining(marker) })
      expect(fixture.results.get('long-grep')).toMatchObject({ content: expect.stringContaining(`${source}:1:${marker}`) })
      expect(fixture.results.get('long-write')?.is_error).not.toBe(true)
      expect(readFileSync(join(workspaceRoot, resultName), 'utf8')).toBe('written under the workspace')
    } finally {
      try { await session?.dispose() } finally {
        await fixture.close()
        rmSync(root, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  })

  it('opens and releases a long account lock across Runtime processes and deletes the journal', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-win-lock-')))
    const homeDir = makeDeepDirectory(join(root, '用户'), 145)
    const workspaceRoot = join(root, 'workspace')
    mkdirSync(workspaceRoot)
    const identity = { sessionId: 's'.repeat(64), userId: 'long account lock fixture' }
    const paths = deriveSdkStoragePaths(homeDir, identity.userId)
    expect(getSessionLockPath(paths, identity.sessionId).length).toBeGreaterThan(260)
    const deps = { homeDir, runtimePath: HOST_RUNTIME }
    const fixture = await startModelFixture()
    const options = { workspaceRoot, ...identity, model: fixture.model, onEvent: () => {} }
    const contender = new AppServerClient({
      runtimePath: HOST_RUNTIME,
      cwd: workspaceRoot,
      env: buildIsolatedRuntimeEnv({
        runtimeConfigDir: paths.runtimeConfigDir, sdkHomeDir: homeDir, accountKey: paths.accountKey, model: fixture.model,
      }),
      onEvent: () => {},
      onExit: () => {},
    })

    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create(options, deps)
      expect((await session.run({ text: 'Record a completed turn.' })).status).toBe('completed')
      const plan = resolvePersistedOpenPlan(paths, identity.sessionId, workspaceRoot, 'resume_only')
      await contender.start()
      await expect(contender.startThread({
        cwd: workspaceRoot, threadId: identity.sessionId, sessionId: identity.sessionId,
        modelConfig: fixture.model, permissionMode: 'default', disablePersistence: false, persistenceMode: 'resume_only',
        projectKey: plan.projectKey, journalFile: plan.journalFile, lockFile: plan.lockFile, artifactsDir: plan.artifactsDir,
        accountKey: paths.accountKey,
      })).rejects.toMatchObject({ code: 'session_busy' })
      await contender.dispose()
      await session.dispose()
      session = undefined

      const resumed = await SessionOwner.resume(options, deps)
      session = resumed.session
      expect(resumed.turns).toHaveLength(1)
      expect(resumed.turns[0]?.status).toBe('completed')
      expect((await readSessionMessages(identity, deps)).turns[0]?.messages[0]?.text).toBe('Record a completed turn.')
      await session.dispose()
      session = undefined
      await expect(deletePersistedSessionState(identity, deps)).resolves.toBe(true)
      await expect(listPersistedSessions({ userId: identity.userId }, deps)).resolves.toMatchObject({ sessions: [] })
    } finally {
      try { await Promise.all([session?.dispose(), contender.dispose()]) } finally {
        await fixture.close()
        rmSync(root, { recursive: true, force: true, maxRetries: 5 })
      }
    }
  })
})
