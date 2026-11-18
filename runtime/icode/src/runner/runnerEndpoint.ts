import { createHash } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { join, win32 } from 'node:path'
import type { Duplex } from 'node:stream'

export type RunnerEndpoint =
  | { kind: 'unix'; path: string }
  | { kind: 'windows'; path: string; userSid: string }

export interface RunnerEndpointListener {
  /** Stop accepting connections. The caller owns and closes accepted streams. */
  close(): Promise<void>
}

export function buildWindowsRunnerPipeName(input: { accountDir: string; userSid: string }): string {
  if (!/^S-1-\d+(?:-\d+)+$/.test(input.userSid)) throw new Error('Runner user SID is invalid')
  if (!win32.isAbsolute(input.accountDir) || input.accountDir.includes('\0')) {
    throw new Error('Runner account directory must be absolute')
  }
  const canonical = win32.normalize(input.accountDir)
  const hash = createHash('sha256').update(JSON.stringify([input.userSid, canonical])).digest('hex')
  return `\\\\.\\pipe\\loom-runner-${hash}`
}

export async function resolveRunnerEndpoint(accountDir: string): Promise<RunnerEndpoint> {
  if (process.platform !== 'win32') return { kind: 'unix', path: join(accountDir, 'runner.sock') }
  const { currentWindowsUserSid } = await import('./windowsNamedPipe.js')
  const userSid = currentWindowsUserSid()
  return { kind: 'windows', path: buildWindowsRunnerPipeName({ accountDir: await realpath(accountDir), userSid }), userSid }
}

export async function ensurePrivateRunnerDirectory(accountDir: string, options?: { recursive?: boolean }): Promise<void> {
  if (process.platform !== 'win32') return
  const windows = await import('./windowsNamedPipe.js')
  await windows.ensurePrivateRunnerDirectory(accountDir, options)
}

export async function listenRunnerEndpoint(
  endpoint: RunnerEndpoint,
  onConnection: (stream: Duplex) => void,
  onError: (error: Error) => void,
): Promise<RunnerEndpointListener> {
  if (endpoint.kind === 'windows') {
    const { listenWindowsNamedPipe } = await import('./windowsNamedPipe.js')
    return listenWindowsNamedPipe({ ...endpoint, onConnection, onError })
  }
  const server = createServer(onConnection)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(endpoint.path, () => {
      server.removeListener('error', reject)
      server.on('error', onError)
      try { chmodSync(endpoint.path, 0o600) } catch { /* Preserve Unix behavior on unsupported filesystems. */ }
      resolve()
    })
  })
  let closing: Promise<void> | undefined
  return {
    close() {
      return closing ??= new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
      })
    },
  }
}

export async function connectRunnerEndpoint(endpoint: RunnerEndpoint): Promise<Duplex> {
  if (endpoint.kind === 'windows') {
    const { connectWindowsNamedPipe } = await import('./windowsNamedPipe.js')
    return connectWindowsNamedPipe(endpoint)
  }
  const stream = connect(endpoint.path)
  await new Promise<void>((resolve, reject) => {
    stream.once('error', reject)
    stream.once('connect', () => { stream.removeListener('error', reject); resolve() })
  })
  return stream
}
