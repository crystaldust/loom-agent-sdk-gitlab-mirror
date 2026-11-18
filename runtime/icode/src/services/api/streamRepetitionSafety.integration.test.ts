import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { getIsInteractive, resetCostState, setIsInteractive } from '../../bootstrap/state.js'
import { getDefaultAppState } from '../../state/AppStateStore.js'
import { createUserMessage } from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { queryModelWithStreaming } from './claude.js'

ensureBootstrapMacro()
const keys = ['LOOM_API_API_KEY', 'LOOM_API_BASE_URL', 'LOOM_LLM_TUNNEL_DISABLE',
  'LOOM_TEST_FIXTURES_ROOT', 'VCR_RECORD', 'LOOM_ENABLE_STREAM_REPETITION_GUARD',
  'LOOM_STREAM_REPETITION_MAX_RETRIES'] as const
const original = Object.fromEntries(keys.map(key => [key, process.env[key]]))
const originalInteractive = getIsInteractive()
let fixtureDir: string
let runSequence = 0

beforeEach(() => {
  process.env.LOOM_API_API_KEY = 'test-key'
  process.env.LOOM_API_BASE_URL = 'https://api.example'
  process.env.LOOM_LLM_TUNNEL_DISABLE = '1'
  fixtureDir = mkdtempSync(join(tmpdir(), 'loom-repetition-safety-'))
  process.env.LOOM_TEST_FIXTURES_ROOT = fixtureDir
  process.env.VCR_RECORD = '1'
  delete process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD
  process.env.LOOM_STREAM_REPETITION_MAX_RETRIES = '1'
  setIsInteractive(false)
  resetCostState()
})

afterEach(() => {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key]
    else process.env[key] = original[key]
  }
  setIsInteractive(originalInteractive)
  resetCostState()
  rmSync(fixtureDir, { recursive: true, force: true })
})

type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string } |
  { type: 'tool_use' | 'mcp_tool_use'; name: string; input: Record<string, unknown> }

function response(blocks: Block[], id: number, model: string): Response {
  const events: Record<string, unknown>[] = [{ type: 'message_start', message: {
    id: `msg_${id}`, type: 'message', role: 'assistant', model, content: [],
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 0 },
  } }]
  blocks.forEach((block, index) => {
    if (block.type === 'mcp_tool_use') {
      events.push({ type: 'content_block_start', index, content_block: {
        ...block, id: `mcp_${id}_${index}`, server_name: 'test-server',
      } })
      events.push({ type: 'content_block_stop', index })
      return
    }
    const start = block.type === 'tool_use'
      ? { type: block.type, id: `tool_${id}_${index}`, name: block.name, input: {} }
      : block.type === 'thinking' ? { type: block.type, thinking: '', signature: '' } : { type: block.type, text: '' }
    events.push({ type: 'content_block_start', index, content_block: start })
    const text = block.type === 'tool_use' ? JSON.stringify(block.input) : block.type === 'text' ? block.text : block.thinking
    for (let offset = 0; offset < text.length; offset += 256) {
      const value = text.slice(offset, offset + 256)
      const delta = block.type === 'tool_use' ? { type: 'input_json_delta', partial_json: value }
        : block.type === 'thinking' ? { type: 'thinking_delta', thinking: value } : { type: 'text_delta', text: value }
      events.push({ type: 'content_block_delta', index, delta })
    }
    if (block.type === 'thinking') events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'test-signature' } })
    events.push({ type: 'content_block_stop', index })
  })
  events.push({ type: 'message_delta', delta: { stop_reason: blocks.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 100 } })
  events.push({ type: 'message_stop' })
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

async function run(blocks: (attempt: number) => Block[], model = 'test-model', querySource = 'sdk',
  getEditFileContent?: (filePath: string) => string | undefined) {
  const requests: boolean[] = []
  let fallbacks = 0
  const fetchOverride = (async (_input: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).stream === true)
    return response(blocks(requests.length), requests.length, model)
  }) as typeof fetch
  const frames = []
  for await (const frame of queryModelWithStreaming({
    // 同一用例中的两次调用也使用不同输入，避免第二次命中第一轮 VCR 录制。
    messages: [createUserMessage({ content: `exercise repetition boundaries ${++runSequence}` })],
    systemPrompt: asSystemPrompt(['test']), thinkingConfig: { type: 'disabled' }, tools: [],
    signal: new AbortController().signal,
    options: { getToolPermissionContext: async () => getDefaultAppState().toolPermissionContext,
      model, querySource, isNonInteractiveSession: true, agents: [], hasAppendSystemPrompt: false,
      mcpTools: [], fetchOverride, getEditFileContent, onStreamingFallback: () => { fallbacks++ } },
  })) frames.push(frame)
  return { requests, fallbacks, assistants: frames.filter(f => f.type === 'assistant') }
}

const repeated = '检查'.repeat(6000)

describe('actual model stream compatibility', () => {
  it('runs the source CLI against a local SSE server and exits after the configured budget', async () => {
    const requests: boolean[] = []
    const server = Bun.serve({ port: 0, async fetch(request) {
      if (request.method !== 'POST') return new Response(null, { status: 200 })
      const body = await request.json() as { stream?: boolean }
      requests.push(body.stream === true)
      return response([{ type: 'text', text: repeated }], requests.length, 'test-model')
    } })
    const { NODE_ENV: _nodeEnv, CI: _ci, ...environment } = process.env
    const proc = Bun.spawn({
      cmd: [process.execPath, 'run', new URL('../../bootstrap-entry.ts', import.meta.url).pathname,
        '-p', 'reply briefly', '--model', 'test-model', '--max-turns', '1'],
      cwd: fixtureDir,
      env: { ...environment, LOOM_API_BASE_URL: `http://127.0.0.1:${server.port}`,
        LOOM_CONFIG_DIR: fixtureDir,
        LOOM_STREAM_REPETITION_MAX_RETRIES: '0',
        LOOM_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
        NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    })
    const timeout = setTimeout(() => proc.kill('SIGKILL'), 40_000)
    try {
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ])
      expect(proc.signalCode).not.toBe('SIGKILL')
      expect(requests).toEqual([true])
      expect(stdout + stderr).toContain('模型出现重复生成')
    } finally {
      clearTimeout(timeout)
      if (proc.exitCode === null) proc.kill('SIGKILL')
      server.stop(true)
    }
  }, 45_000)

  it.each(['claude-sonnet-4-5', 'hosted_vllm-glm5_3_flash-100', 'gpt-4.1', 'custom-model'])('protects %s by default while preserving normal output', async model => {
    const normal = await run(() => [{ type: 'text', text: '正常响应。' }], model)
    expect(normal.requests).toEqual([true])
    const result = await run(attempt => [{ type: 'text', text: attempt === 1 ? repeated : 'Recovered.' }], model)
    expect(result.requests).toEqual([true, true])
    expect(result.assistants[0]!.message.content[0]).toMatchObject({ text: 'Recovered.' })
  })

  it('honors explicit opt-out for text and Edit replacements', async () => {
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '0'
    const result = await run(() => [{ type: 'text', text: repeated }])
    expect(result.requests).toEqual([true])
    expect(result.assistants[0]!.message.content[0]).toMatchObject({ text: repeated })
    const toolResult = await run(() => [{ type: 'tool_use', name: 'Edit', input: {
      file_path: '/a.ino', old_string: 'void loop() {}', new_string: 'vTaskDelay(0);\n'.repeat(3000),
    } }])
    expect(toolResult.requests).toEqual([true])
    expect(toolResult.assistants[0]!.message.content[0].type).toBe('tool_use')
  })

  it('aborts a runaway Edit before exposing tool_use and retries without a nonstreaming fallback', async () => {
    const result = await run(attempt => attempt === 1 ? [{ type: 'tool_use', name: 'Edit', input: {
      file_path: '/a.ino', old_string: 'void loop() {}',
      new_string: '/* compact + merge */\n' + '    vTaskDelay(0);\n'.repeat(3000) + 'Delay'.repeat(12000),
    } }] : [{ type: 'text', text: 'Recovered without executing the aborted edit.' }],
      'test-model', 'sdk', path => path === '/a.ino' ? 'void loop() {}' : undefined)
    expect(result.requests).toEqual([true, true])
    expect(result.assistants).toHaveLength(1)
    expect(result.assistants[0]!.message.content[0].type).toBe('text')
  })

  it('does not replay an earlier completed tool when a later Edit repeats', async () => {
    const result = await run(() => [
      { type: 'tool_use', name: 'Edit', input: { file_path: '/first.c', old_string: 'x', new_string: 'y' } },
      { type: 'tool_use', name: 'Edit', input: {
        file_path: '/second.ino', old_string: 'void loop() {}', new_string: 'vTaskDelay(0);\n'.repeat(3000),
      } },
    ], 'test-model', 'sdk', path => path === '/second.ino' ? 'void loop() {}' : 'x')
    expect(result.requests).toEqual([true])
    expect(result.fallbacks).toBe(0)
  })

  it.each([
    ['comment', '/*\nplaceholder\n*/\nint main() {}'],
    ['template', 'const fixture = `\nplaceholder\n`;'],
    ['unknown', undefined],
  ])('preserves a partial Edit in %s context through the real stream', async (_kind, source) => {
    const input = { file_path: '/fixture.ts', old_string: 'placeholder', new_string: 'step();\n'.repeat(4096) }
    const result = await run(() => [{ type: 'tool_use', name: 'Edit', input }],
      'test-model', 'sdk', () => source)
    expect(result.requests).toEqual([true])
    expect(result.fallbacks).toBe(0)
    expect(result.assistants[0]!.message.content[0]).toMatchObject({ type: 'tool_use', input })
  })

  it.each(['compact', 'session_memory', 'tool_use_summary', 'away_summary'])('excludes %s even when enabled', async source => {
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '1'
    const result = await run(() => [{ type: 'text', text: repeated }], 'test-model', source)
    expect(result.requests).toEqual([true])
    expect(result.assistants[0]!.isApiErrorMessage).not.toBe(true)
  })

  it('retries text repetition once as a stream and retains the successful response', async () => {
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '1'
    const result = await run(attempt => [{ type: 'text', text: attempt === 1 ? repeated : 'Recovered.' }])
    expect(result.requests).toEqual([true, true])
    expect(result.fallbacks).toBe(1)
    expect(result.assistants).toHaveLength(1)
    expect(result.assistants[0]!.message.content[0]).toMatchObject({ text: 'Recovered.' })
  })

  it.each([0, 1])('exhausts the %s repetition retry budget without nonstreaming fallback', async retries => {
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '1'
    process.env.LOOM_STREAM_REPETITION_MAX_RETRIES = String(retries)
    const result = await run(() => [{ type: 'thinking', thinking: repeated }])
    expect(result.requests).toEqual(Array(retries + 1).fill(true))
    expect(result.assistants.at(-1)).toMatchObject({ isApiErrorMessage: true, apiError: 'stream_repetition' })
  })

  it('preserves arbitrary tool JSON and never retries after a tool block', async () => {
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '1'
    const input = { old_string: 'vTaskDelay(0);\n'.repeat(1200), new_string: 'abcde'.repeat(4000) }
    const result = await run(() => [{ type: 'tool_use', name: 'Edit', input }, { type: 'text', text: repeated }])
    expect(result.requests).toEqual([true])
    expect(result.fallbacks).toBe(0)
    expect(result.assistants[0]!.message.content[0]).toMatchObject({ type: 'tool_use', input })
    expect(result.assistants.at(-1)!.isApiErrorMessage).not.toBe(true)
  })

  it('never replays a response after a provider-managed MCP tool block', async () => {
    process.env.LOOM_ENABLE_STREAM_REPETITION_GUARD = '1'
    const result = await run(() => [
      { type: 'mcp_tool_use', name: 'save', input: { content: 'data' } },
      { type: 'text', text: repeated },
    ])
    expect(result.requests).toEqual([true])
    expect(result.fallbacks).toBe(0)
    expect(result.assistants.at(-1)!.message.content[0]).toMatchObject({ text: repeated })
  })
})
