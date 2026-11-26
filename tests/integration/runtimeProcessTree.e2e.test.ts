import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

function processIdentity(pid: number): { state: string; parentPid: number; startTime: string } | undefined {
  try {
    const value = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = value.slice(value.lastIndexOf(')') + 2).split(' ')
    return { state: fields[0]!, parentPid: Number(fields[1]), startTime: fields[19]! }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function findGuardPid(runtimePid: number, shellPid: number): number | undefined {
  for (const name of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    const pid = Number(name)
    if (processIdentity(pid)?.parentPid !== runtimePid) continue
    try {
      const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')
      if (argv[1] === '--internal-shell-process-guard' && argv[2] === String(shellPid)) return pid
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

function isRunning(pid: number, startTime: string): boolean {
  const process = processIdentity(pid)
  return process?.startTime === startTime && process.state !== 'Z'
}

it.skipIf(process.platform !== 'linux').each([
  { name: 'SIGKILL during a Bash command', action: 'kill', waitForChild: true },
  { name: 'SIGKILL after Bash returned', action: 'kill', waitForChild: false },
  { name: 'dispose after Bash returned', action: 'dispose', waitForChild: false },
  { name: 'cancel during a Bash command', action: 'cancel', waitForChild: true },
])('reaps the owned Linux process session on $name', async ({ action, waitForChild }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-shell-guard-')))
  const workspace = join(root, 'workspace')
  const homeDir = join(root, 'home')
  mkdirSync(workspace)
  mkdirSync(homeDir)
  const marker = join(workspace, 'child-pids.txt')
  const command = `set -m; sleep 25 & printf '%s %s %s\\n' "$PPID" "$$" "$!" > child-pids.txt${waitForChild ? '; wait' : ''}`
  let requests = 0
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* Drain the request before sending SSE. */ }
    const useTool = ++requests === 1
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const write = (type: string, data: object = {}) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    write('message_start', { message: {
      id: `fixture-${requests}`, type: 'message', role: 'assistant', content: [], model: 'fixture',
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 },
    } })
    write('content_block_start', { index: 0, content_block: useTool
      ? { type: 'tool_use', id: 'start-test-child', name: 'Bash', input: {} }
      : { type: 'text', text: '' } })
    write('content_block_delta', { index: 0, delta: useTool
      ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'Start a finite test child' }) }
      : { type: 'text_delta', text: 'Command returned.' } })
    write('content_block_stop', { index: 0 })
    write('message_delta', { delta: { stop_reason: useTool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } })
    write('message_stop')
    res.end()
  })

  let session: AgentSession | undefined
  const owned = new Map<number, string>()
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Missing SSE fixture address')
    session = await SessionOwner.create({
      workspaceRoot: workspace, persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${address.port}`, model: 'fixture',
        apiKey: 'process-fixture-key', maxContextTokens: 64_000, maxOutputTokens: 8192, requestTimeoutMs: 5_000,
      },
      onEvent: event => {
        if (event.type === 'interaction.requested' && event.interaction.kind === 'approval') {
          void session!.respond({ kind: 'approval', interactionId: event.interaction.interactionId, decision: 'allow' })
        }
      },
    }, { homeDir, runtimePath: HOST_RUNTIME })

    const result = session.run({ text: 'Start the supervised shell fixture.' })
    let pids: number[] | undefined
    await expect.poll(() => {
      let content: string
      try {
        content = readFileSync(marker, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
        throw error
      }
      if (!/^\d+ \d+ \d+\n$/.test(content)) return false
      pids = content.trim().split(' ').map(Number)
      return true
    }, { timeout: 12_000 }).toBe(true)
    const [runtimePid, shellPid, childPid] = pids!
    const child = processIdentity(childPid!)!
    owned.set(childPid!, child.startTime)
    const shell = processIdentity(shellPid!)
    if (shell) owned.set(shellPid!, shell.startTime)
    expect(readlinkSync(`/proc/${runtimePid}/exe`)).toBe(realpathSync(HOST_RUNTIME))
    let guardPid: number | undefined
    await expect.poll(() => {
      guardPid = findGuardPid(runtimePid!, shellPid!)
      return guardPid !== undefined
    }).toBe(true)
    const guard = processIdentity(guardPid!)!
    owned.set(guardPid!, guard.startTime)
    expect(isRunning(childPid!, child.startTime)).toBe(true)
    if (!waitForChild) expect((await result).status).toBe('completed')

    if (action === 'kill') {
      process.kill(runtimePid!, 'SIGKILL')
      await expect.poll(() => isRunning(childPid!, child.startTime), { timeout: 4_000 }).toBe(false)
      if (waitForChild) expect((await result).status).toBe('interrupted')
    } else if (action === 'dispose') {
      await session.dispose()
    } else {
      await expect(session.cancel()).resolves.toMatchObject({ confirmed: true })
      expect((await result).status).toBe('cancelled')
    }
    expect(isRunning(childPid!, child.startTime)).toBe(false)
    if (shell) expect(isRunning(shellPid!, shell.startTime)).toBe(false)
    if (action !== 'kill') {
      await expect.poll(() => processIdentity(guardPid!)?.startTime).not.toBe(guard.startTime)
    }
  } finally {
    for (const [pid, startTime] of owned) {
      if (isRunning(pid, startTime)) process.kill(pid, 'SIGKILL')
    }
    await session?.dispose()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
}, 25_000)
