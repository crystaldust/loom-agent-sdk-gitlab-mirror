import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { RunnerServer } from './runnerServer.js'
import { runRunnerAttach } from './runnerAttach.js'

export * from './taskJournal.js'
export * from './workspaceGit.js'
export * from './daemonSupervisor.js'
export * from './runnerServer.js'
export * from './runnerAttach.js'

export function parseRunnerArgs(argv: string[]): {
  subcommand: string
  accountKey: string
  rootDir: string
  idleExitMs?: number
  runnerNamespace: 'legacy' | 'directory-v1'
  maxActiveTasks?: number
} {
  const subcommand = argv[0] ?? ''
  let accountKey = ''
  let rootDir = process.env.LOOM_RUNNER_ROOT_DIR ?? join(homedir(), '.loom', 'runner')
  let explicitRoot = false
  let idleExitMs: number | undefined
  let runnerNamespace: 'legacy' | 'directory-v1' = 'legacy'
  let maxActiveTasks: number | undefined

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--namespace' && argv[i + 1]) {
      const value = argv[++i]
      if (value !== 'legacy' && value !== 'directory-v1') throw new Error('Unsupported Runner namespace')
      runnerNamespace = value
    } else if (arg === '--max-active-tasks' && argv[i + 1]) {
      maxActiveTasks = Number(argv[++i])
      if (!Number.isInteger(maxActiveTasks) || maxActiveTasks < 1) throw new Error('max-active-tasks must be a positive integer')
    } else if (arg === '--account-key' && argv[i + 1]) {
      accountKey = argv[++i]!
    } else if (arg.startsWith('--account-key=')) {
      accountKey = arg.slice('--account-key='.length)
    } else if (arg === '--root-dir' && argv[i + 1]) {
      rootDir = argv[++i]!
      explicitRoot = true
    } else if (arg.startsWith('--root-dir=')) {
      rootDir = arg.slice('--root-dir='.length)
      explicitRoot = true
    } else if (arg === '--idle-timeout-ms' && argv[i + 1]) {
      idleExitMs = Number.parseInt(argv[++i]!, 10)
    } else if (arg.startsWith('--idle-timeout-ms=')) {
      idleExitMs = Number.parseInt(arg.slice('--idle-timeout-ms='.length), 10)
    }
  }

  if (!accountKey) {
    throw new Error('Missing required --account-key <key>')
  }

  return {
    subcommand,
    accountKey,
    rootDir: runnerNamespace === 'directory-v1' && !explicitRoot ? join(rootDir, 'directory-v1') : rootDir,
    idleExitMs: Number.isFinite(idleExitMs) ? idleExitMs : undefined,
    runnerNamespace,
    maxActiveTasks,
  }
}

export async function runRunnerCli(argv: string[]): Promise<void> {
  const parsed = parseRunnerArgs(argv)

  if (parsed.subcommand === 'start') {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('runner start currently requires Windows x64')
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(parsed.accountKey)) throw new Error('Windows Runner account key must be a safe directory name')
    const { ensurePrivateRunnerDirectory, resolveRunnerEndpoint } = await import('./runnerEndpoint.js')
    const { startDetachedWindowsProcess, inspectWindowsProcess } = await import('./windowsProcess.js')
    const { readWindowsRunnerOwner } = await import('./windowsRunnerIdentity.js')
    const { ensureWindowsRunnerStarted } = await import('./windowsRunnerStart.js')
    const rootDir = resolve(parsed.rootDir)
    const accountDir = join(rootDir, parsed.accountKey)
    await ensurePrivateRunnerDirectory(accountDir)
    const endpoint = await resolveRunnerEndpoint(accountDir)
    if (endpoint.kind !== 'windows') throw new Error('Expected a Windows Runner endpoint')
    const args = ['runner', 'serve', '--root-dir', rootDir, '--account-key', parsed.accountKey,
      '--namespace', parsed.runnerNamespace]
    if (parsed.idleExitMs !== undefined) args.push('--idle-timeout-ms', String(parsed.idleExitMs))
    if (parsed.maxActiveTasks !== undefined) args.push('--max-active-tasks', String(parsed.maxActiveTasks))
    const result = await ensureWindowsRunnerStarted({
      readOwner: () => readWindowsRunnerOwner(accountDir, endpoint.userSid, inspectWindowsProcess),
      spawn: () => startDetachedWindowsProcess({ executable: process.execPath, args, cwd: accountDir,
        logPath: join(accountDir, 'runner.log') }),
    })
    // Process identity is not readiness. The SSH client must verify runner.hello.
    process.stdout.write(JSON.stringify(result) + '\n')
    return
  }

  if (parsed.subcommand === 'attach') {
    await runRunnerAttach({
      rootDir: parsed.rootDir,
      accountKey: parsed.accountKey,
    })
    process.exit(0)
    return
  }

  if (parsed.subcommand === 'serve') {
    const version =
      typeof MACRO !== 'undefined' && typeof MACRO.VERSION === 'string'
        ? MACRO.VERSION
        : '2.0.39'
    const server = new RunnerServer({
      rootDir: parsed.rootDir,
      accountKey: parsed.accountKey,
      runnerVersion: version,
      runnerNamespace: parsed.runnerNamespace,
      maxActiveTasks: parsed.maxActiveTasks,
      idleExitMs: parsed.idleExitMs,
      onIdleExit: () => {
        process.exit(0)
      },
    })
    await server.start()

    const shutdown = () => {
      void server.close().finally(() => {
        process.exit(0)
      })
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)

    // Keep process alive until shutdown or idle exit
    await new Promise<void>(() => {})
    return
  }

  throw new Error(`Unknown runner subcommand: ${parsed.subcommand} (expected 'serve', 'attach', or 'start')`)
}
