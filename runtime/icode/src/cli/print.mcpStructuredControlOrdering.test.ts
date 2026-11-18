import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

type JsonMessage = Record<string, any>

const icodeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const entry = join(icodeRoot, 'src', 'bootstrap-entry.ts')
const running: Array<{ proc: ReturnType<typeof Bun.spawn>; configDir: string }> = []

afterEach(async () => {
  for (const { proc, configDir } of running.splice(0)) {
    proc.kill('SIGKILL')
    await proc.exited.catch(() => {})
    rmSync(configDir, { recursive: true, force: true })
  }
})

function startCli({
  productionConfig = false,
  mcpOverrides = undefined as Record<string, unknown> | undefined,
  strictMcpConfig = false,
  managedSettings = undefined as Record<string, unknown> | undefined,
} = {}) {
  const configDir = mkdtempSync(join(tmpdir(), 'loom-mcp-ordering-'))
  const managedSettingsPath = join(configDir, 'managed-settings.json')
  if (managedSettings) writeFileSync(managedSettingsPath, JSON.stringify(managedSettings))
  const overridePath = join(configDir, 'session-mcp.json')
  if (mcpOverrides) {
    writeFileSync(overridePath, JSON.stringify({ mcpServers: mcpOverrides }), {
      mode: 0o600,
    })
  }
  const proc = Bun.spawn({
    cmd: [
      process.execPath,
      'run',
      entry,
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-prompt-tool',
      'stdio',
      ...(mcpOverrides ? ['--mcp-config', overridePath] : []),
      ...(strictMcpConfig ? ['--strict-mcp-config'] : []),
    ],
    cwd: icodeRoot,
    env: {
      ...process.env,
      ...(productionConfig ? { NODE_ENV: 'production' } : {}),
      ...(managedSettings ? {
        USER_TYPE: 'ant',
        LOOM_MANAGED_SETTINGS_PATH: configDir,
      } : {}),
      LOOM_API_API_KEY: 'test',
      LOOM_CONFIG_DIR: configDir,
      LOOM_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      ENABLE_TOOL_SEARCH: 'true',
    },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  running.push({ proc, configDir })

  const messages: JsonMessage[] = []
  const waiters = new Set<() => void>()
  let stderrText = ''
  void (async () => {
    const decoder = new TextDecoder()
    let buffered = ''
    for await (const chunk of proc.stdout) {
      buffered += decoder.decode(chunk, { stream: true })
      for (;;) {
        const newline = buffered.indexOf('\n')
        if (newline < 0) break
        const line = buffered.slice(0, newline)
        buffered = buffered.slice(newline + 1)
        if (!line.trim()) continue
        messages.push(JSON.parse(line) as JsonMessage)
        for (const wake of [...waiters]) wake()
      }
    }
  })()
  void (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of proc.stderr) {
      stderrText += decoder.decode(chunk, { stream: true })
    }
    stderrText += decoder.decode()
  })()

  const send = (message: JsonMessage) => {
    proc.stdin.write(`${JSON.stringify(message)}\n`)
    proc.stdin.flush()
  }

  const waitFor = async (
    predicate: (message: JsonMessage) => boolean,
    start = 0,
    timeoutMs = 15_000,
  ): Promise<{ message: JsonMessage; index: number }> => {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const relative = messages.slice(start).findIndex(predicate)
      if (relative >= 0) {
        const index = start + relative
        return { message: messages[index]!, index }
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `Timed out waiting for CLI message; stdout=${JSON.stringify(messages)} stderr=${stderrText}`,
        )
      }
      await new Promise<void>(resolve => {
        const wake = () => {
          waiters.delete(wake)
          resolve()
        }
        waiters.add(wake)
        setTimeout(wake, Math.min(50, Math.max(1, deadline - Date.now())))
      })
    }
  }

  return {
    proc,
    messages,
    send,
    waitFor,
    configPath: join(configDir, '.loom.json'),
    managedSettingsPath,
  }
}

async function initializeSdkServer(
  harness: ReturnType<typeof startCli>,
  sdkMcpServers: string[] = ['sdk-a'],
) {
  harness.send({
    type: 'control_request',
    request_id: 'initialize-sdk',
    request: { subtype: 'initialize', sdkMcpServers },
  })
  await harness.waitFor(
    message =>
      message.type === 'control_response' &&
      message.response?.request_id === 'initialize-sdk',
  )
}

function isNestedMcpMessage(message: JsonMessage): boolean {
  return (
    message.type === 'control_request' &&
    message.request?.subtype === 'mcp_message' &&
    message.request?.server_name === 'sdk-a'
  )
}

function terminalConnectedStatus(message: JsonMessage): boolean {
  return (
    message.type === 'mcp_status_update' &&
    message.servers?.some(
      (server: JsonMessage) =>
        server.name === 'sdk-a' && server.status === 'connected',
    )
  )
}

function pendingStatus(message: JsonMessage): boolean {
  return (
    message.type === 'mcp_status_update' &&
    message.servers?.some(
      (server: JsonMessage) =>
        server.name === 'sdk-a' && server.status === 'pending',
    )
  )
}

function replyToNestedMcpMessage(
  harness: ReturnType<typeof startCli>,
  nested: JsonMessage,
): void {
  const rpc = nested.request.message as JsonMessage
  const mcpResponse =
    rpc.method === 'initialize'
      ? {
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 'test-sdk', version: '1.0.0' },
          },
        }
      : 'id' in rpc
        ? { jsonrpc: '2.0', id: rpc.id, result: {} }
        : { jsonrpc: '2.0', id: 0, result: {} }
  harness.send({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: nested.request_id,
      response: { mcp_response: mcpResponse },
    },
  })
}

async function completeSdkTransition(
  harness: ReturnType<typeof startCli>,
  start: number,
  timeoutMs = 15_000,
): Promise<{ nestedIndex: number; terminalIndex: number }> {
  let cursor = start
  let nestedIndex = -1
  for (;;) {
    const next = await harness.waitFor(
      message => isNestedMcpMessage(message) || terminalConnectedStatus(message),
      cursor,
      timeoutMs,
    )
    if (terminalConnectedStatus(next.message)) {
      expect(nestedIndex).toBeGreaterThanOrEqual(0)
      return { nestedIndex, terminalIndex: next.index }
    }
    if (nestedIndex < 0) nestedIndex = next.index
    replyToNestedMcpMessage(harness, next.message)
    cursor = next.index + 1
  }
}

async function assertStdinStillAdvances(
  harness: ReturnType<typeof startCli>,
  requestId: string,
): Promise<void> {
  harness.send({
    type: 'control_request',
    request_id: requestId,
    request: { subtype: 'mcp_status' },
  })
  const response = await harness.waitFor(
    message =>
      message.type === 'control_response' &&
      message.response?.request_id === requestId,
  )
  expect(response.message.response?.subtype).toBe('success')
}

describe('print SDK MCP control ordering (real StructuredIO)', () => {
  it.each([false, true])(
    'removes CLI process MCP overrides when managed policy becomes plugin-only (strict: %s)',
    async strictMcpConfig => {
      const harness = startCli({
        productionConfig: true,
        strictMcpConfig,
        managedSettings: {},
        mcpOverrides: { 'session-env': {
          type: 'stdio', command: process.execPath,
          args: ['run', join(icodeRoot, 'smoke/mock-mcp/stdio-server.ts')],
        } },
      })
      await initializeSdkServer(harness, [])
      await harness.waitFor(message => message.type === 'mcp_status_update' && message.servers?.some(
        (server: JsonMessage) => server.name === 'session-env' && server.status === 'connected',
      ))
      writeFileSync(harness.managedSettingsPath, JSON.stringify({ strictPluginOnlyCustomization: ['mcp'] }))
      // Observe the new policy through the public settings control, without racing the file watcher.
      harness.send({ type: 'control_request', request_id: 'refresh-policy', request: { subtype: 'apply_flag_settings', settings: {} } })
      const refreshed = await harness.waitFor(message => message.type === 'control_response' && message.response?.request_id === 'refresh-policy')
      expect(refreshed.message.response?.subtype).toBe('success')
      harness.send({ type: 'control_request', request_id: 'reload-policy', request: { subtype: 'reload_plugins' } })
      const reloaded = await harness.waitFor(message => message.type === 'control_response' && message.response?.request_id === 'reload-policy')
      expect(reloaded.message.response?.subtype).toBe('success')
      expect(reloaded.message.response?.response?.mcpServers.some((server: JsonMessage) => server.name === 'session-env')).toBe(false)
      harness.send({ type: 'control_request', request_id: 'reconnect-blocked', request: { subtype: 'mcp_reconnect', serverName: 'session-env' } })
      const reconnected = await harness.waitFor(message => message.type === 'control_response' && message.response?.request_id === 'reconnect-blocked')
      expect(reconnected.message.response?.subtype).toBe('error')
    },
    30_000,
  )

  it('blocks CLI process MCP overrides at startup under plugin-only managed policy', async () => {
    const harness = startCli({
      productionConfig: true,
      managedSettings: { strictPluginOnlyCustomization: true },
      mcpOverrides: { 'session-env': {
        type: 'stdio', command: process.execPath,
        args: ['run', join(icodeRoot, 'smoke/mock-mcp/stdio-server.ts')],
      } },
    })
    await initializeSdkServer(harness, [])
    harness.send({ type: 'control_request', request_id: 'status-policy', request: { subtype: 'mcp_status' } })
    const status = await harness.waitFor(message => message.type === 'control_response' && message.response?.request_id === 'status-policy')
    expect(status.message.response?.response?.mcpServers.some((server: JsonMessage) => server.name === 'session-env')).toBe(false)
  }, 30_000)

  it.each([false, true])(
    'preserves CLI MCP overrides through reload and reconnect, including same-name disk entries (strict: %s)',
    async strictMcpConfig => {
      const command = process.execPath
      const args = ['run', join(icodeRoot, 'smoke/mock-mcp/stdio-server.ts')]
      const harness = startCli({
        productionConfig: true,
        strictMcpConfig,
        mcpOverrides: { 'session-env': { type: 'stdio', command, args } },
      })
      await initializeSdkServer(harness, [])
      await harness.waitFor(
        message => message.type === 'mcp_status_update' && message.servers?.some(
          (server: JsonMessage) => server.name === 'session-env' && server.status === 'connected',
        ),
      )
      // This is an isolated config directory, never the user's global settings.
      writeFileSync(harness.configPath, JSON.stringify({ mcpServers: {
        'session-env': { type: 'stdio', command: '/no/such/session-mcp-command', args: [] },
        'disk-only': { type: 'stdio', command, args },
      } }))
      harness.send({
        type: 'control_request', request_id: 'reload-session-env',
        request: { subtype: 'reload_plugins' },
      })
      const reloaded = await harness.waitFor(
        message => message.type === 'control_response' && message.response?.request_id === 'reload-session-env',
      )
      expect(reloaded.message.response?.subtype).toBe('success')
      const servers = reloaded.message.response?.response?.mcpServers
      expect(servers.find((server: JsonMessage) => server.name === 'session-env')).toMatchObject({
        status: 'connected', tools: [{ name: 'smoke_echo' }],
      })
      expect(servers.some((server: JsonMessage) => server.name === 'disk-only')).toBe(!strictMcpConfig)
      harness.send({
        type: 'control_request', request_id: 'reconnect-session-env',
        request: { subtype: 'mcp_reconnect', serverName: 'session-env' },
      })
      const reconnected = await harness.waitFor(
        message => message.type === 'control_response' && message.response?.request_id === 'reconnect-session-env',
      )
      expect(reconnected.message.response?.subtype).toBe('success')
      harness.send({
        type: 'control_request', request_id: 'status-session-env',
        request: { subtype: 'mcp_status' },
      })
      const status = await harness.waitFor(
        message => message.type === 'control_response' && message.response?.request_id === 'status-session-env',
      )
      expect(status.message.response?.response?.mcpServers.find(
        (server: JsonMessage) => server.name === 'session-env',
      )).toMatchObject({ status: 'connected', tools: [{ name: 'smoke_echo' }] })
    },
    30_000,
  )

  it('SDK reconnect 先回复原 control_response，再发 nested mcp_message', async () => {
    const harness = startCli()
    await initializeSdkServer(harness)
    const start = harness.messages.length

    harness.send({
      type: 'control_request',
      request_id: 'sdk-reconnect',
      request: { subtype: 'mcp_reconnect', serverName: 'sdk-a' },
    })

    const first = await harness.waitFor(
      message =>
        isNestedMcpMessage(message) ||
        (message.type === 'control_response' &&
          message.response?.request_id === 'sdk-reconnect'),
      start,
    )
    expect(first.message.type).toBe('control_response')
    expect(first.message.response?.subtype).toBe('success')
    const completed = await completeSdkTransition(harness, first.index + 1)
    expect(first.index).toBeLessThan(completed.nestedIndex)
    expect(completed.nestedIndex).toBeLessThan(completed.terminalIndex)
    await assertStdinStillAdvances(harness, 'after-sdk-reconnect')
  }, 20_000)

  it('SDK toggle-on 先回复原 control_response，再发 nested mcp_message', async () => {
    const harness = startCli()
    await initializeSdkServer(harness)
    harness.send({
      type: 'control_request',
      request_id: 'sdk-toggle-off',
      request: { subtype: 'mcp_toggle', serverName: 'sdk-a', enabled: false },
    })
    await harness.waitFor(
      message =>
        message.type === 'control_response' &&
        message.response?.request_id === 'sdk-toggle-off',
    )
    const start = harness.messages.length

    harness.send({
      type: 'control_request',
      request_id: 'sdk-toggle-on',
      request: { subtype: 'mcp_toggle', serverName: 'sdk-a', enabled: true },
    })

    const first = await harness.waitFor(
      message =>
        isNestedMcpMessage(message) ||
        (message.type === 'control_response' &&
          message.response?.request_id === 'sdk-toggle-on'),
      start,
    )
    expect(first.message.type).toBe('control_response')
    expect(first.message.response?.subtype).toBe('success')
    const completed = await completeSdkTransition(harness, first.index + 1)
    expect(first.index).toBeLessThan(completed.nestedIndex)
    expect(completed.nestedIndex).toBeLessThan(completed.terminalIndex)
    await assertStdinStillAdvances(harness, 'after-sdk-toggle-on')
  }, 20_000)

  it('mcp_set_servers SDK refresh 在 pending 后继续发 terminal status', async () => {
    const harness = startCli()
    await initializeSdkServer(harness, [])
    const start = harness.messages.length

    harness.send({
      type: 'control_request',
      request_id: 'set-sdk-server',
      request: {
        subtype: 'mcp_set_servers',
        servers: { 'sdk-a': { type: 'sdk', name: 'sdk-a' } },
      },
    })

    const first = await harness.waitFor(
      message =>
        isNestedMcpMessage(message) ||
        (message.type === 'control_response' &&
          message.response?.request_id === 'set-sdk-server'),
      start,
    )
    expect(first.message.type).toBe('control_response')
    expect(first.message.response?.subtype).toBe('success')
    const pending = await harness.waitFor(pendingStatus, first.index + 1, 3_000)
    const completed = await completeSdkTransition(
      harness,
      pending.index + 1,
      3_000,
    )
    expect(first.index).toBeLessThan(pending.index)
    expect(pending.index).toBeLessThan(completed.nestedIndex)
    expect(completed.nestedIndex).toBeLessThan(completed.terminalIndex)
    await assertStdinStillAdvances(harness, 'after-set-sdk-server')
  }, 10_000)

  it('reload_plugins SDK diff 先回复 reload，再调度 nested mcp_message', async () => {
    const harness = startCli({ productionConfig: true })
    await initializeSdkServer(harness, [])
    writeFileSync(
      harness.configPath,
      JSON.stringify({
        mcpServers: { 'sdk-a': { type: 'sdk', name: 'sdk-a' } },
      }),
    )
    const start = harness.messages.length

    harness.send({
      type: 'control_request',
      request_id: 'reload-with-sdk',
      request: { subtype: 'reload_plugins' },
    })

    const first = await harness.waitFor(
      message =>
        isNestedMcpMessage(message) ||
        (message.type === 'control_response' &&
          message.response?.request_id === 'reload-with-sdk'),
      start,
      20_000,
    )
    expect(first.message.type).toBe('control_response')
    expect(first.message.response?.subtype).toBe('success')
    const completed = await completeSdkTransition(harness, first.index + 1)
    expect(first.index).toBeLessThan(completed.nestedIndex)
    expect(completed.nestedIndex).toBeLessThan(completed.terminalIndex)
    await assertStdinStillAdvances(harness, 'after-reload-sdk')
  }, 30_000)
})
