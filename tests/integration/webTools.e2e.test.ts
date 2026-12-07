import { execFileSync } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createAgentSession, getContainerMountSpecs, type AgentEvent, type AgentSession, type DockerExecutionTarget } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

const sourceUrl = 'https://gazebosim.org/docs/harmonic/'
const dockerContext = process.env.LOOM_WEB_TEST_DOCKER_CONTEXT
const dockerArgs = ['--context', dockerContext ?? 'default']

function reply(res: ServerResponse, step: { id: string; name: string; input: object } | string) {
  const tool = typeof step !== 'string'
  const event = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  event('message_start', { message: {
    id: `msg_${tool ? step.id : 'done'}`, type: 'message', role: 'assistant', content: [],
    model: 'deepseek-chat', stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
  } })
  event('content_block_start', { index: 0, content_block: tool
    ? { type: 'tool_use', id: step.id, name: step.name, input: {} }
    : { type: 'text', text: '' } })
  event('content_block_delta', { index: 0, delta: tool
    ? { type: 'input_json_delta', partial_json: JSON.stringify(step.input) }
    : { type: 'text_delta', text: step } })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 6 } })
  event('message_stop', {})
  res.end()
}

async function exercise(inDocker: boolean, enabled: boolean, cancelInFlight = false) {
  const fixtureParent = inDocker ? homedir() : tmpdir()
  const probeRoot = realpathSync(mkdtempSync(join(fixtureParent, 'loom-web-tools-test-')))
  const workspace = join(probeRoot, 'workspace')
  const homeDir = join(probeRoot, 'home')
  mkdirSync(workspace)
  mkdirSync(homeDir)
  const calls = [
    { id: 'search', name: 'WebSearch', input: { query: 'Gazebo Harmonic docs', limit: 2 } },
    { id: 'denied', name: 'WebFetch', input: { url: 'https://example.com/other' } },
    { id: 'fetch', name: 'WebFetch', input: { url: sourceUrl } },
  ]
  const requests: Array<{ tools?: Array<{ name: string }>; messages?: unknown }> = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (req.url?.endsWith('/count_tokens')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"input_tokens":20}')
      return
    }
    requests.push(JSON.parse(body))
    reply(res, (enabled && calls[requests.length - 1]) || 'web-tools-done')
  })
  const events: AgentEvent[] = []
  let searchStarted!: (signal: AbortSignal) => void
  const activeSearch = new Promise<AbortSignal>(resolve => { searchStarted = resolve })
  const search = vi.fn(async (_input: { query: string }, signal: AbortSignal) => {
    if (!cancelInFlight) return [{ title: 'Gazebo', url: sourceUrl, snippet: 'Harmonic documentation' }]
    searchStarted(signal)
    return new Promise<never>(() => {})
  })
  const fetch = vi.fn(async () => ({ url: sourceUrl, content: 'GAZEBO_DOC_SENTINEL' }))
  let session: AgentSession | undefined
  let containerId: string | undefined
  const priorContext = process.env.DOCKER_CONTEXT
  try {
    let executionTarget: DockerExecutionTarget | undefined
    if (inDocker) {
      process.env.DOCKER_CONTEXT = dockerContext
      const bundle = getContainerMountSpecs({ targetArch: 'x64' })[0]!
      containerId = execFileSync('docker', [...dockerArgs, 'run', '-d', '--pull=never', '--platform', 'linux/amd64',
        '--network', 'none', '--user', `${process.getuid?.() ?? 501}:${process.getgid?.() ?? 20}`,
        '--mount', `type=bind,src=${workspace},dst=/workspace`,
        '--mount', `type=bind,src=${homeDir},dst=/var/loom-home`,
        '--mount', `type=bind,src=${bundle.source},dst=${bundle.target},readonly`,
        'agent_platform_runtime:1.2.0', 'sleep', 'infinity'], { encoding: 'utf8', timeout: 20_000 }).trim()
      expect(execFileSync('docker', [...dockerArgs, 'inspect', '--format', '{{.HostConfig.NetworkMode}}', containerId], { encoding: 'utf8' }).trim()).toBe('none')
      executionTarget = { kind: 'docker', containerId, mounts: [{ hostPath: workspace, containerPath: '/workspace' }] }
    }
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const options = {
      workspaceRoot: inDocker ? '/workspace' : workspace,
      persistence: 'disabled' as const,
      model: {
        protocol: 'anthropic-messages' as const,
        baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        model: 'deepseek-chat', apiKey: 'test-key', maxContextTokens: 64_000, maxOutputTokens: 4096,
      },
      ...(enabled && { webTools: { search, fetch } }),
      onEvent: (event: AgentEvent) => {
        events.push(event)
      },
    }
    session = executionTarget
      ? await createAgentSession({ ...options, executionTarget })
      : await SessionOwner.create(options, { homeDir, runtimePath: HOST_RUNTIME })
    const pending = session.run({ text: 'Find and read the Gazebo Harmonic documentation.' })
    if (cancelInFlight) {
      const signal = await activeSearch
      await session.cancel()
      await expect(pending).resolves.toMatchObject({ status: 'cancelled' })
      expect(signal.aborted).toBe(true)
      expect(fetch).not.toHaveBeenCalled()
      return
    }
    const result = await pending
    expect(result.status, JSON.stringify(result.error)).toBe('completed')
    expect(JSON.stringify(result)).toContain('web-tools-done')
    const advertised = requests[0]?.tools?.map(tool => tool.name)
    if (enabled) {
      expect(advertised).toEqual(expect.arrayContaining(['WebSearch', 'WebFetch']))
      expect(search).toHaveBeenCalledWith({ query: 'Gazebo Harmonic docs', limit: 2 }, expect.any(AbortSignal))
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith({ url: sourceUrl }, expect.any(AbortSignal))
      const transcript = JSON.stringify(requests.at(-1)?.messages)
      expect(transcript).toContain('Harmonic documentation')
      expect(transcript).toContain('not_allowed')
      expect(transcript).toContain('GAZEBO_DOC_SENTINEL')
      expect(events.filter(event => event.type === 'tool.started').map(event => event.toolName)).toEqual(['WebSearch', 'WebFetch', 'WebFetch'])
    } else {
      expect(advertised).not.toContain('WebSearch')
      expect(advertised).not.toContain('WebFetch')
      expect(search).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    }
  } finally {
    try {
      await session?.dispose()
    } finally {
      if (containerId) execFileSync('docker', [...dockerArgs, 'rm', '-f', containerId], { timeout: 20_000 })
      if (priorContext === undefined) delete process.env.DOCKER_CONTEXT
      else process.env.DOCKER_CONTEXT = priorContext
      server.closeAllConnections()
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
      rmSync(probeRoot, { recursive: true, force: true })
    }
  }
}

describe('host web tools with the real Runtime', () => {
  it('leaves the legacy tool list unchanged by default', () => exercise(false, false), 30_000)
  it('returns search and fetch to a single run and rejects a URL outside its search results', () => exercise(false, true), 30_000)
  it.skipIf(!dockerContext)('runs the same tool loop through a network-none container', () => exercise(true, true), 120_000)
  it.skipIf(!dockerContext)('cancels an in-flight host search through the container Bridge', () => exercise(true, true, true), 90_000)
})
