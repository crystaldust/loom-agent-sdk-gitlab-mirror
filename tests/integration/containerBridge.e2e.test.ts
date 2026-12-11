import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentListSchema } from '../../src/attachmentProtocol.js'
import { ContainerBridgeServer } from '../../src/container/bridgeServer.js'
import {
  ContainerSessionProxy,
  deleteContainerPersistedSession,
} from '../../src/container/containerSessionProxy.js'
import type { ContainerRuntimeAdapter, InspectedContainerInfo, InspectedImageInfo } from '../../src/container/runtimeAdapter.js'
import { WORKSPACE_BINDING_FILENAME } from '../../src/container/workspaceBinding.js'
import { computeProjectKey, deriveSdkStoragePathsFromLoomRoot, getSessionArtifactsPath, getSessionJournalPath, realpathCanonical } from '../../src/internalDeps.js'
import { DEFAULT_INITIALIZE_TIMEOUT_MS } from '../../src/protocol/v1.js'
import type { AgentEvent } from '../../src/types.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathCanonical(mkdtempSync(join(tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

function sseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function sendTextAndToolUse(
  res: ServerResponse,
  text: string,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  sseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: `msg_${Math.random().toString(36).slice(2, 8)}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  })
  sseEvent(res, 'content_block_start', { index: 0, type: 'content_block_start', content_block: { type: 'text', text: '' } })
  sseEvent(res, 'content_block_delta', { index: 0, type: 'content_block_delta', delta: { type: 'text_delta', text } })
  sseEvent(res, 'content_block_stop', { index: 0, type: 'content_block_stop' })
  tools.forEach((tool, idx) => {
    const blockIdx = idx + 1
    sseEvent(res, 'content_block_start', {
      index: blockIdx,
      type: 'content_block_start',
      content_block: { type: 'tool_use', id: tool.id, name: tool.name, input: {} },
    })
    sseEvent(res, 'content_block_delta', {
      index: blockIdx,
      type: 'content_block_delta',
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) },
    })
    sseEvent(res, 'content_block_stop', { index: blockIdx, type: 'content_block_stop' })
  })
  sseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
  })
  sseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendFinalText(res: ServerResponse, text: string): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  sseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: `msg_${Math.random().toString(36).slice(2, 8)}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  })
  sseEvent(res, 'content_block_start', { index: 0, type: 'content_block_start', content_block: { type: 'text', text: '' } })
  sseEvent(res, 'content_block_delta', { index: 0, type: 'content_block_delta', delta: { type: 'text_delta', text } })
  sseEvent(res, 'content_block_stop', { index: 0, type: 'content_block_stop' })
  sseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 15 },
  })
  sseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

const LOCKED_ID = 'c'.repeat(64)

function createHostBridgeSubprocessAdapter(options: {
  containerMounts: InspectedContainerInfo['mounts']
  bridgeHomeDir: string
  bundleDir: string
  onSpawn?: (child: ChildProcess) => void
}): ContainerRuntimeAdapter {
  const rgPath = join(options.bundleDir, 'rg')
  return {
    async inspectContainer(): Promise<InspectedContainerInfo> {
      return {
        id: LOCKED_ID,
        imageId: 'sha256:' + 'd'.repeat(64),
        platform: 'linux',
        running: true,
        paused: false,
        restarting: false,
        mounts: options.containerMounts,
      }
    },
    async inspectImage(): Promise<InspectedImageInfo> {
      return { id: 'sha256:' + 'd'.repeat(64), os: 'linux', architecture: 'amd64' }
    },
    async spawnExec(spawnOpts): Promise<ChildProcess> {
      // Launch a real in-process bridge worker child via node importing bridgeServer (simulates docker exec stdio)
      const bridgeRunner = join(options.bridgeHomeDir, 'run-bridge.mjs')
      // Reuse compiled dist/ or source bridge via tsx/bun if needed, or spawn bun directly!
      writeFileSync(
        bridgeRunner,
        `import { ContainerBridgeServer } from ${JSON.stringify(join(process.cwd(), 'src', 'container', 'bridgeServer.ts'))};
const server = new ContainerBridgeServer({
  input: process.stdin,
  output: process.stdout,
  homeDir: process.env.BRIDGE_TEST_HOME,
  runtimePathOverride: ${JSON.stringify(HOST_RUNTIME)},
  ripgrepPathOverride: ${JSON.stringify(rgPath)},
  onShutdownComplete: () => process.exit(0),
});
process.stdin.resume();
server.start();
`,
      )
      const child = spawn('bun', ['--no-env-file', bridgeRunner], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...spawnOpts.env,
          HOME: options.bridgeHomeDir,
          BRIDGE_TEST_HOME: options.bridgeHomeDir,
        },
      })
      await new Promise<void>((res, rej) => {
        child.once('spawn', () => res())
        child.once('error', rej)
      })
      options.onSpawn?.(child)
      return child
    },
  }
}

describe('Container Bridge + HostLlmProxy + Real Runtime E2E', { timeout: DEFAULT_INITIALIZE_TIMEOUT_MS + 30_000 }, () => {
  it('reads a host-owned snapshot by ID through the Bridge after its source is removed', async () => {
    const root = makeTempDir('loom-container-attachment-')
    const workspaceRoot = join(root, 'workspace')
    const bridgeHomeDir = join(root, 'home')
    const fakeBundle = join(root, 'bin')
    for (const directory of [workspaceRoot, bridgeHomeDir, fakeBundle]) mkdirSync(directory)
    for (const file of ['loom-bridge', 'loom-runtime', 'rg']) writeFileSync(join(fakeBundle, file), '#!/bin/sh\n', { mode: 0o755 })
    const name = '待核对 样本.docx'
    const source = join(root, name)
    writeFileSync(source, readFileSync(join(process.cwd(), 'examples/electron/tests/fixtures/到货 验收.docx')))
    let modelError: unknown
    let receivedText = ''
    const server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(Buffer.from(chunk))
        const raw = Buffer.concat(chunks).toString('utf8')
        expect(raw).not.toContain(source)
        const { messages } = JSON.parse(raw) as { messages: { role: string; content: { type: string; content?: unknown; text?: string }[] }[] }
        const blocks = messages.at(-1)?.content ?? []
        const toolResult = blocks.find(block => block.type === 'tool_result')
        if (toolResult) {
          receivedText = JSON.stringify(toolResult.content)
          sendFinalText(res, 'Read attachment through the bridge.')
          return
        }
        const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')
        expect(text).toContain('Inspect my receipt.')
        expect(text).not.toContain('青松仓库')
        const [descriptor] = AttachmentListSchema.parse(JSON.parse(text.match(/SDK attachments: ([^\r\n]+)/)?.[1] ?? 'null'))
        expect(descriptor?.name).toBe(name)
        rmSync(source)
        sendTextAndToolUse(res, 'Reading the snapshot.', [{ id: 'tool_fixture_read', name: 'Read', input: { attachment_id: descriptor!.id } }])
      } catch (error) {
        modelError = error
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { type: 'invalid_request_error', message: String(error) } }))
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    let session: ContainerSessionProxy | undefined
    try {
      session = await ContainerSessionProxy.create({
        workspaceRoot,
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64_000, maxOutputTokens: 1024,
        },
        executionTarget: {
          kind: 'docker', containerId: LOCKED_ID, networkMode: 'host-proxy', stateHomeDir: bridgeHomeDir,
          mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
        },
        onEvent: () => {},
      }, {
        adapter: createHostBridgeSubprocessAdapter({
          bundleDir: join(process.cwd(), 'dist', 'runtime', `${process.platform}-${process.arch}`), bridgeHomeDir,
          containerMounts: [
            { type: 'bind', source: fakeBundle, destination: '/opt/loom', rw: false },
            { type: 'bind', source: workspaceRoot, destination: workspaceRoot, rw: true },
          ],
        }),
        explicitBundleDir: fakeBundle,
      })
      const result = await session.run({ text: 'Inspect my receipt.', attachments: [{ kind: 'file', path: source }] }, { signal: AbortSignal.timeout(15_000) })
      expect(modelError).toBeUndefined()
      expect(result).toMatchObject({ status: 'completed', text: 'Read attachment through the bridge.' })
      expect(receivedText).toContain('青松仓库')
    } finally {
      await session?.dispose().catch(() => {})
      server.closeAllConnections()
      server.close()
    }
  })

  it.each(['disabled', 'completed', 'disconnect', 'dispose'] as const)('keeps the thinking contract through the host proxy (%s)', async mode => {
    const root = makeTempDir('loom-container-thinking-')
    const workspaceRoot = join(root, 'workspace')
    const bridgeHomeDir = join(root, 'home')
    const fakeBundle = join(root, 'bin')
    for (const path of [workspaceRoot, bridgeHomeDir, fakeBundle]) mkdirSync(path)
    for (const file of ['loom-bridge', 'loom-runtime', 'rg']) {
      writeFileSync(join(fakeBundle, file), '#!/bin/sh\n', { mode: 0o755 })
    }
    let bridge: ChildProcess | undefined
    const adapter = createHostBridgeSubprocessAdapter({
      bundleDir: join(process.cwd(), 'dist', 'runtime', `${process.platform}-${process.arch}`),
      bridgeHomeDir,
      onSpawn: child => { bridge = child },
      containerMounts: [
        { type: 'bind', source: fakeBundle, destination: '/opt/loom', rw: false },
        { type: 'bind', source: workspaceRoot, destination: workspaceRoot, rw: true },
      ],
    })
    const apiKey = 'fixture-real-host-key'
    const requests: Array<{ url: string; thinking?: unknown }> = []
    const events: AgentEvent[] = []
    let initialBlocks: unknown
    const session = await ContainerSessionProxy.create({
      workspaceRoot,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-flash',
        apiKey,
        maxContextTokens: 64_000,
        maxOutputTokens: 4096,
        thinking: mode !== 'disabled',
      },
      executionTarget: {
        kind: 'docker', containerId: LOCKED_ID, networkMode: 'host-proxy', stateHomeDir: bridgeHomeDir,
        mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
      },
      onEvent: event => {
        events.push(event)
        if (event.type === 'run.state' && event.status === 'started') initialBlocks = session.getState().activeRun?.thinkingBlocks
        if (event.type === 'thinking.delta' && (mode === 'disconnect' || mode === 'dispose')) {
          if (mode === 'dispose') void session.dispose().catch(() => undefined)
          bridge?.kill('SIGKILL')
        }
      },
    }, {
      adapter,
      explicitBundleDir: fakeBundle,
      fetchImpl: (async (url, init) => {
        requests.push({ url: String(url), thinking: JSON.parse(String(init?.body)).thinking })
        const reply: string[] = []
        const send = (type: string, rest = {}) => reply.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...rest })}\n\n`)
        send('message_start', { message: {
          id: 'msg_bridge_thinking', type: 'message', content: [], role: 'assistant', model: 'deepseek-flash',
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
        } })
        send('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } })
        send('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Visible ' + apiKey.slice(0, 8) } })
        if (mode === 'disconnect' || mode === 'dispose') {
          return new Response(new ReadableStream({
            start(controller) { controller.enqueue(new TextEncoder().encode(reply.join(''))) },
          }), { headers: { 'content-type': 'text/event-stream' } })
        }
        send('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: apiKey.slice(8) + ' text for verification.' } })
        send('content_block_stop', { index: 0 })
        send('content_block_start', { index: 1, content_block: { type: 'text', text: '' } })
        send('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Public answer' } })
        send('content_block_stop', { index: 1 })
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
        send('message_stop')
        return new Response(reply.join(''), { headers: { 'content-type': 'text/event-stream' } })
      }) as typeof fetch,
    })
    try {
      const result = await session.run({ text: 'Run the proxy test.' }, { signal: AbortSignal.timeout(8_000) })
      expect(requests).toEqual([{
        url: expect.stringMatching(/^https:\/\/api\.deepseek\.com\/anthropic\/v1\/messages/),
        thinking: { type: mode === 'disabled' ? 'disabled' : 'enabled' },
      }])
      expect(initialBlocks).toEqual(mode === 'disabled' ? undefined : [])
      const thinking = events.filter(event => event.type.startsWith('thinking.'))
      if (mode === 'disabled') {
        expect(result.status).toBe('completed')
        expect(thinking).toEqual([])
      } else if (mode === 'disconnect' || mode === 'dispose') {
        expect(result).toMatchObject({
          status: 'interrupted',
          error: { code: mode === 'dispose' ? 'session_closed' : 'runtime_crashed' },
        })
        const partial = events.find(event => event.type === 'thinking.delta')
        const discarded = events.find(event => event.type === 'thinking.discarded')
        expect(partial).toMatchObject({ delta: 'Visible ' })
        expect(discarded).toMatchObject({ blockIds: [partial?.blockId] })
        expect(discarded!.sequence).toBeLessThan(events.find(event => event.type === 'run.completed')!.sequence)
      } else {
        expect(result).toMatchObject({ status: 'completed', text: 'Public answer' })
        expect(thinking).toContainEqual(expect.objectContaining({ type: 'thinking.completed', text: 'Visible [REDACTED] text for verification.' }))
      }
      expect(JSON.stringify(thinking)).not.toContain(apiKey.slice(0, 8))
    } finally {
      await session.dispose()
    }
  })

  it('executes Bash with structured exit codes, enforces pre-submission host verification with same-turn self-correction, and locks workspace identity', async () => {
    if (!existsSync(HOST_RUNTIME)) {
      throw new Error(`Missing host runtime at ${HOST_RUNTIME}. Run npm run build:runtime:host first.`)
    }

    const root = makeTempDir('loom-container-e2e-')
    const workspaceRoot = join(root, 'ros2_ws')
    const workingDirectory = join(workspaceRoot, 'src', 'pkg')
    const shadowedInstall = join(workspaceRoot, 'install')
    const hostStateDir = join(root, 'host-state', '.loom')
    const bridgeHome = join(root, 'bridge-home')
    const setupScript = join(root, 'setup.bash')
    const bundleDir = join(process.cwd(), 'dist', 'runtime', `${process.platform}-${process.arch}`)

    mkdirSync(workingDirectory, { recursive: true })
    mkdirSync(shadowedInstall, { recursive: true })
    mkdirSync(hostStateDir, { recursive: true })
    mkdirSync(bridgeHome, { recursive: true })
    writeFileSync(join(shadowedInstall, 'shadowed.txt'), 'stale-host-copy')
    writeFileSync(join(workingDirectory, 'out.txt'), 'different file with the same name')
    writeFileSync(join(workingDirectory, 'progress-fixture.txt'), 'sk-e2e-real-secret')

    writeFileSync(
      setupScript,
      'export QYWX_OVERLAY_TEST="setup_ok"\nexport LOOM_CUSTOM_HIJACK="evil"\nexport HOME=/setup-selected-home\nexport IS_SANDBOX=0\n',
      { mode: 0o644 },
    )

    let requestTurn = 0
    const toolResultMessages: string[] = []
    let sawRealKeyOnHost = false
    const server = createServer(async (req, res) => {
      if (req.headers['x-api-key'] === 'sk-e2e-real-secret') {
        sawRealKeyOnHost = true
      }
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(Buffer.from(c))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages?: Array<{ role: string; content: unknown }>
      }
      const lastMsg = body.messages?.[body.messages.length - 1]
      if (lastMsg?.role === 'user' && Array.isArray(lastMsg.content)) {
        for (const blk of lastMsg.content as Array<{ type?: string; content?: unknown }>) {
          if (blk.type === 'tool_result') {
            toolResultMessages.push(typeof blk.content === 'string' ? blk.content : JSON.stringify(blk.content))
          }
        }
      }

      requestTurn += 1
      if (requestTurn === 1) {
        // Run Bash command that sees setupScript env var and writes deliverable in workspaceRoot (outside workingDirectory!)
        sendTextAndToolUse(res, 'Checking setup env and creating output...', [
          {
            id: 'tool_bash_ok',
            name: 'Bash',
            input: {
              command: `test "$QYWX_OVERLAY_TEST" = "setup_ok" && test -z "$LOOM_CUSTOM_HIJACK" && test "$HOME" = "${bridgeHome}" && test "$IS_SANDBOX" = 1 && printf "hello-artifact" > ${workspaceRoot}/out.txt`,
            },
          },
        ])
        return
      }
      if (requestTurn === 2) {
        sendTextAndToolUse(res, 'Checking ordinary exits and a command timeout...', [
          { id: 'tool_bash_fail', name: 'Bash', input: { command: 'exit 2' } },
          { id: 'tool_bash_exit_137', name: 'Bash', input: { command: 'exit 137' } },
          { id: 'tool_bash_signal', name: 'Bash', input: { command: 'kill -TERM $$' } },
          { id: 'tool_bash_timeout', name: 'Bash', input: { command: 'sleep 1', timeout: 100 } },
          {
            id: 'tool_bash_progress',
            name: 'Bash',
            input: {
              timeout: 12_000,
              command: [
                "printf 'step\\n'; head -c 7 progress-fixture.txt",
                'until test -f first-progress; do sleep 0.05; done',
                "tail -c +8 progress-fixture.txt; printf '\\nstep\\n'",
                'until test -f second-progress; do sleep 0.05; done',
                "printf 'terminal-only-结束行\\n'",
              ].join(' && '),
            },
          },
        ])
        return
      }
      if (requestTurn === 3) {
        // Attempt submitting file in shadowed volume first (should be rejected synchronously before ok:true!)
        sendTextAndToolUse(res, 'Submitting artifact in install...', [
          {
            id: 'tool_submit_bad',
            name: 'submit_result',
            input: { files: [{ path: join(shadowedInstall, 'shadowed.txt') }] },
          },
        ])
        return
      }
      if (requestTurn === 4) {
        // Self-correct within the same run to the valid exported workspace file
        sendTextAndToolUse(res, 'Submitting valid artifact...', [
          {
            id: 'tool_submit_good',
            name: 'submit_result',
            input: { files: [{ path: 'out.txt' }], data: { built: true } },
          },
        ])
        return
      }
      sendFinalText(res, 'Container task completed.')
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port

    const events: AgentEvent[] = []
    const containerMounts: InspectedContainerInfo['mounts'] = [
      { type: 'bind', source: bundleDir, destination: '/opt/loom', rw: false },
      { type: 'bind', source: workspaceRoot, destination: workspaceRoot, rw: true },
      // Simulate shadowed Docker volume over workspaceRoot/install
      { type: 'volume', source: '/var/lib/docker/volumes/fake/_data', destination: shadowedInstall, rw: true },
      { type: 'bind', source: hostStateDir, destination: join(bridgeHome, '.loom'), rw: true },
    ]
    const adapter = createHostBridgeSubprocessAdapter({ containerMounts, bridgeHomeDir: bridgeHome, bundleDir })

    const fakeBundle = join(root, 'fake-bundle')
    mkdirSync(fakeBundle, { recursive: true })
    for (const f of ['loom-bridge', 'loom-runtime', 'rg']) {
      writeFileSync(join(fakeBundle, f), '#!/bin/sh\n', { mode: 0o755 })
      chmodSync(join(fakeBundle, f), 0o755)
    }
    containerMounts[0] = { type: 'bind', source: fakeBundle, destination: '/opt/loom', rw: false }

    let session: ContainerSessionProxy | undefined
    try {
      session = await ContainerSessionProxy.create(
        {
          workspaceRoot,
          sessionId: 'e2e_container_1',
          persistence: 'create_or_resume',
          permissionMode: 'bypassPermissions',
          model: {
            protocol: 'anthropic-messages',
            baseUrl: `http://127.0.0.1:${port}/anthropic`,
            model: 'deepseek-chat',
            apiKey: 'sk-e2e-real-secret',
            maxContextTokens: 64_000,
            maxOutputTokens: 4096,
          },
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_ID,
            workspaceId: 'tb3_demo',
            mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
            workingDirectory,
            hostStateDir,
            stateHomeDir: bridgeHome,
            setupScript,
            networkMode: 'host-proxy',
            assumeSandbox: true,
          },
          onEvent: (ev) => {
            events.push(ev)
            if (ev.type !== 'tool.progress' || ev.toolUseId !== 'tool_bash_progress') return
            const marker = ev.outputDelta.includes('[REDACTED]') ? 'second-progress' : 'first-progress'
            writeFileSync(join(workingDirectory, marker), '')
          },
        },
        { adapter, explicitBundleDir: fakeBundle },
      )

      const firstRun = session.run({ text: 'Build and submit output' })
      await expect(session.run({ text: 'Reject this concurrent run' })).rejects.toMatchObject({ code: 'session_busy' })
      const runResult = await firstRun
      expect(sawRealKeyOnHost).toBe(true)
      expect(runResult.status).toBe('completed')
      expect(runResult.data).toEqual({ built: true })
      expect(runResult.files).toHaveLength(1)

      // Verify shadowed file rejection reached the model mid-turn
      expect(toolResultMessages.some((msg) => msg.includes('not a writable host bind mount'))).toBe(true)

      // Active lock prevents delete while session open
      await expect(
        deleteContainerPersistedSession(
          {
            sessionId: 'e2e_container_1',
            executionTarget: {
              kind: 'docker',
              containerId: LOCKED_ID,
              mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
              hostStateDir,
              stateHomeDir: bridgeHome,
            },
          },
          { adapter, explicitBundleDir: fakeBundle },
        ),
      ).rejects.toMatchObject({ code: 'session_busy' })

      await session.dispose()
      session = undefined

      await expect(deleteContainerPersistedSession(
        {
          sessionId: 'e2e_container_1',
          workspaceRoot,
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_ID,
            workspaceId: 'other_customer_project',
            allowWorkspaceRebind: true,
            mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
            hostStateDir,
            stateHomeDir: bridgeHome,
          },
        },
        { adapter, explicitBundleDir: fakeBundle },
      )).resolves.toBe(false)

      const sessionId = 'e2e_container_1'
      const resumeFrom = (workspaceId: string, allowWorkspaceRebind = false) => ContainerSessionProxy.resume(
        {
          workspaceRoot,
          sessionId,
          model: {
            protocol: 'anthropic-messages',
            baseUrl: `http://127.0.0.1:${port}/anthropic`,
            model: 'deepseek-chat',
            apiKey: 'sk-e2e-real-secret',
            maxContextTokens: 64_000,
            maxOutputTokens: 4096,
          },
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_ID,
            workspaceId,
            allowWorkspaceRebind,
            mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
            hostStateDir,
            stateHomeDir: bridgeHome,
          },
          onEvent: () => {},
        },
        { adapter, explicitBundleDir: fakeBundle },
      )
      await expect(resumeFrom('other_customer_project')).rejects.toMatchObject({ code: 'session_recovery_failed' })

      const resumed = await resumeFrom('tb3_demo')
      await resumed.session.dispose()
      expect(resumed.turns).toHaveLength(1)

      const sdkPaths = deriveSdkStoragePathsFromLoomRoot(join(bridgeHome, '.loom'))
      const journalPath = getSessionJournalPath(sdkPaths, computeProjectKey(workspaceRoot), sessionId)
      const bindingPath = join(getSessionArtifactsPath(sdkPaths, sessionId), WORKSPACE_BINDING_FILENAME)
      const journal = readFileSync(journalPath)
      const binding = readFileSync(bindingPath)
      const invalidJournal = Buffer.concat([journal, Buffer.from('invalid complete record\npartial tail')])
      writeFileSync(journalPath, invalidJournal)
      try {
        await expect(resumeFrom('other_customer_project')).rejects.toThrow(/belongs to a different workspace/)
        expect(readFileSync(journalPath)).toEqual(invalidJournal)
        await expect(resumeFrom('other_customer_project', true)).rejects.toThrow(/Malformed JSON record/)
        expect(readFileSync(bindingPath)).toEqual(binding)
        expect(readFileSync(journalPath)).toEqual(invalidJournal)
      } finally {
        writeFileSync(journalPath, journal)
      }

      const migrated = await resumeFrom('other_customer_project', true)
      await migrated.session.dispose()
      expect(migrated.turns).toHaveLength(1)
      expect(JSON.parse(readFileSync(bindingPath, 'utf8'))).toMatchObject({ workspaceId: 'other_customer_project' })

      // Delete under container lock succeeds after dispose
      const deleted = await deleteContainerPersistedSession(
        {
          sessionId,
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_ID,
            workspaceId: 'other_customer_project',
            mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
            hostStateDir,
            stateHomeDir: bridgeHome,
          },
        },
        { adapter, explicitBundleDir: fakeBundle },
      )
      expect(deleted).toBe(true)
      expect(runResult.files[0]!.path).toBe(join(workspaceRoot, 'out.txt'))
      expect(runResult.files[0]!.containerPath).toBe(join(workspaceRoot, 'out.txt'))
      const bashCompleted = events.filter(
        (e): e is Extract<AgentEvent, { type: 'tool.completed' }> =>
          e.type === 'tool.completed' && e.toolName === 'Bash',
      )
      expect(bashCompleted.map(({ toolUseId, execution }) => ({ toolUseId, execution }))).toEqual(expect.arrayContaining([
        { toolUseId: 'tool_bash_ok', execution: { exitCode: 0 } },
        { toolUseId: 'tool_bash_fail', execution: { exitCode: 2 } },
        { toolUseId: 'tool_bash_exit_137', execution: { exitCode: 137 } },
        { toolUseId: 'tool_bash_signal', execution: { exitCode: null, signal: 'SIGTERM' } },
        { toolUseId: 'tool_bash_timeout', execution: expect.objectContaining({ exitCode: null, timedOut: true }) },
      ]))
      const progress = events.filter((event): event is Extract<AgentEvent, { type: 'tool.progress' }> =>
        event.type === 'tool.progress' && event.toolUseId === 'tool_bash_progress')
      const finished = bashCompleted.find(event => event.toolUseId === 'tool_bash_progress')
      expect(finished?.execution, finished?.outputPreview).toEqual({ exitCode: 0 })
      expect(progress.map(event => event.outputDelta).join('')).toBe('step\n[REDACTED]\nstep\nterminal-only-结束行\n')
      expect(progress.length).toBeGreaterThanOrEqual(2)
      expect(progress.every(event => event.sequence < finished!.sequence)).toBe(true)
      expect(finished?.outputPreview).toContain('[REDACTED]')
      expect(finished?.outputPreview).not.toContain('sk-e2e-real-secret')
    } finally {
      if (session) await session.dispose().catch(() => {})
      server.closeAllConnections()
      server.close()
    }
  })

  it('captures stderr diagnostics when setupScript exits non-zero', async () => {
    const root = makeTempDir('loom-setup-fail-')
    const workspaceRoot = join(root, 'ws')
    const bridgeHome = join(root, 'bridge-home')
    const fakeBundle = join(root, 'fake-bundle')
    const badSetup = join(root, 'bad-setup.bash')
    mkdirSync(workspaceRoot, { recursive: true })
    mkdirSync(bridgeHome, { recursive: true })
    mkdirSync(fakeBundle, { recursive: true })
    for (const f of ['loom-bridge', 'loom-runtime', 'rg']) {
      writeFileSync(join(fakeBundle, f), '#!/bin/sh\n', { mode: 0o755 })
      chmodSync(join(fakeBundle, f), 0o755)
    }
    writeFileSync(badSetup, 'echo "missing ros distro" >&2\nexit 17\n')

    const bundleDir = join(process.cwd(), 'dist', 'runtime', `${process.platform}-${process.arch}`)
    const adapter = createHostBridgeSubprocessAdapter({
      containerMounts: [
        { type: 'bind', source: fakeBundle, destination: '/opt/loom', rw: false },
        { type: 'bind', source: workspaceRoot, destination: workspaceRoot, rw: true },
      ],
      bridgeHomeDir: bridgeHome,
      bundleDir,
    })

    await expect(
      ContainerSessionProxy.create(
        {
          workspaceRoot,
          persistence: 'disabled',
          model: {
            protocol: 'anthropic-messages',
            baseUrl: 'https://model.example.internal/anthropic',
            model: 'deepseek-chat',
            apiKey: 'sk-test-secret',
            maxContextTokens: 64_000,
            maxOutputTokens: 4096,
          },
          executionTarget: {
            kind: 'docker',
            containerId: LOCKED_ID,
            mounts: [{ hostPath: workspaceRoot, containerPath: workspaceRoot }],
            stateHomeDir: bridgeHome,
            setupScript: badSetup,
            networkMode: 'direct',
          },
          onEvent: () => {},
        },
        { adapter, explicitBundleDir: fakeBundle },
      ),
    ).rejects.toThrow(/missing ros distro/)
  })
})
