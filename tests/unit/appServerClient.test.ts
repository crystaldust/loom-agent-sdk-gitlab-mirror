import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppServerClient } from '../../src/appServerClient.js'
import { AgentSdkError } from '../../src/errors.js'

const createdDirs: string[] = []
const createdClients: AppServerClient[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function createScript(dir: string, name: string, body: string): string {
  const file = join(dir, name)
  writeFileSync(file, `#!/usr/bin/env node\n${body}\n`)
  chmodSync(file, 0o755)
  return file
}

afterEach(async () => {
  while (createdClients.length > 0) {
    await createdClients.pop()!.dispose().catch(() => {})
  }
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

// Uses POSIX executable shebang stubs directly as runtimePath.
describe.skipIf(process.platform === 'win32')('AppServerClient startup diagnostics', () => {
  it('attaches scrubbed bounded stderrTail when initialize times out', async () => {
    const dir = makeTempDir('sdk-client-timeout-')
    const apiKey = 'sk-timeout-secret-key-9999'
    const runtimePath = createScript(
      dir,
      'hang-with-stderr.mjs',
      `
      const prefix = 'X'.repeat(1500)
      process.stderr.write(prefix + ' boot failed with key ' + ${JSON.stringify(apiKey)} + '\\n')
      process.stdin.resume()
      process.stdin.on('end', () => process.exit(0))
      `,
    )
    const client = new AppServerClient({
      runtimePath,
      cwd: dir,
      env: process.env,
      apiKeyForRedaction: apiKey,
      initializeTimeoutMs: 1200,
      onEvent: () => {},
      onExit: () => {},
    })
    createdClients.push(client)

    let caught: unknown
    try {
      await client.start()
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(AgentSdkError)
    const err = caught as AgentSdkError
    expect(err.code).toBe('model_timeout')
    expect(err.timeout).toMatchObject({ phase: 'initialize', budgetMs: 1200, elapsedMs: expect.any(Number) })
    expect(err.message).toContain('RPC initialize timed out after 1200ms')
    expect(err.message).toContain('(runtime stderr:')
    expect(err.message).toContain('boot failed with key [REDACTED]')
    expect(err.message).not.toContain(apiKey)
    const stderrSlice = err.message.slice(err.message.indexOf('(runtime stderr: ') + '(runtime stderr: '.length, -1)
    expect(stderrSlice.length).toBeLessThanOrEqual(1024)
  })

  it('scrubs custom apiKey split across multiple stderr chunks before exposing diagnostics', async () => {
    const dir = makeTempDir('sdk-client-split-secret-')
    const apiKey = 'custom-prod-secret-token-4242'
    const firstHalf = apiKey.slice(0, 12)
    const secondHalf = apiKey.slice(12)
    const runtimePath = createScript(
      dir,
      'hang-split-stderr.mjs',
      `
      process.stderr.write('auth failed: ' + ${JSON.stringify(firstHalf)})
      setTimeout(() => {
        process.stderr.write(${JSON.stringify(secondHalf)} + ' end\\n')
      }, 40)
      process.stdin.resume()
      process.stdin.on('end', () => process.exit(0))
      `,
    )
    const client = new AppServerClient({
      runtimePath,
      cwd: dir,
      env: process.env,
      apiKeyForRedaction: apiKey,
      initializeTimeoutMs: 1200,
      onEvent: () => {},
      onExit: () => {},
    })
    createdClients.push(client)

    let caught: unknown
    try {
      await client.start()
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(AgentSdkError)
    const err = caught as AgentSdkError
    expect(err.code).toBe('model_timeout')
    expect(err.message).toContain('auth failed: [REDACTED] end')
    expect(err.message).not.toContain(apiKey)
  })

  it('keeps timeout message clean when runtime produces no stderr', async () => {
    const dir = makeTempDir('sdk-client-silent-timeout-')
    const runtimePath = createScript(
      dir,
      'hang-silent.mjs',
      `
      process.stdin.resume()
      process.stdin.on('end', () => process.exit(0))
      `,
    )
    const client = new AppServerClient({
      runtimePath,
      cwd: dir,
      env: process.env,
      initializeTimeoutMs: 500,
      onEvent: () => {},
      onExit: () => {},
    })
    createdClients.push(client)

    await expect(client.start()).rejects.toMatchObject({
      code: 'model_timeout',
      message: 'RPC initialize timed out after 500ms',
    })
  })

  it('attaches scrubbed stderrTail when runtime exits before initialize completes', async () => {
    const dir = makeTempDir('sdk-client-early-exit-')
    const apiKey = 'sk-crash-secret-key-7777'
    const runtimePath = createScript(
      dir,
      'crash-early.mjs',
      `
      process.stderr.write('fatal startup error token=' + ${JSON.stringify(apiKey)} + '\\n')
      process.exit(2)
      `,
    )
    const client = new AppServerClient({
      runtimePath,
      cwd: dir,
      env: process.env,
      apiKeyForRedaction: apiKey,
      initializeTimeoutMs: 2000,
      onEvent: () => {},
      onExit: () => {},
    })
    createdClients.push(client)

    let caught: unknown
    try {
      await client.start()
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(AgentSdkError)
    const err = caught as AgentSdkError
    expect(err.code).toBe('runtime_crashed')
    expect(err.message).toContain('Runtime exited unexpectedly (code=2, signal=null)')
    expect(err.message).toContain('fatal startup error token=[REDACTED]')
    expect(err.message).not.toContain(apiKey)
  })
})
