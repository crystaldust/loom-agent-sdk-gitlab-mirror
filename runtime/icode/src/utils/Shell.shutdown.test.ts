import { afterEach, describe, expect, test } from 'bun:test'
import { spawn } from 'child_process'
import { runCleanupFunctions } from './cleanupRegistry.js'
import { registerShellCommandForShutdown } from './Shell.js'
import { wrapSpawn } from './ShellCommand.js'
import { createPowerShellProvider } from './shell/powershellProvider.js'
import { TaskOutput } from './task/TaskOutput.js'

const isPosix = process.platform !== 'win32'
const isWindows = process.platform === 'win32'

describe.skipIf(!isPosix)('Shell graceful shutdown ownership', () => {
  let groupPid = 0

  afterEach(() => {
    if (groupPid > 0) {
      try {
        process.kill(-groupPid, 'SIGKILL')
      } catch {
        // already gone
      }
      groupPid = 0
    }
  })

  test('spawn 后即使尚未注册前台任务，退出清理也会等待进程组清空', async () => {
    const child = spawn(
      '/bin/sh',
      ['-c', `trap '' TERM; sleep 300 & echo $!; wait`],
      {
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
    groupPid = child.pid ?? 0
    const grandchildPidPromise = new Promise<number>(resolve => {
      child.stdout!.setEncoding('utf8')
      child.stdout!.once('data', chunk => resolve(Number(String(chunk).trim())))
    })
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('shell-shutdown-ownership', null, false),
      false,
      undefined,
      undefined,
      true,
    )
    registerShellCommandForShutdown(command, groupPid)
    const grandchildPid = await grandchildPidPromise

    await runCleanupFunctions()

    expect(() => process.kill(grandchildPid, 0)).toThrow()
    expect(() => process.kill(-groupPid, 0)).toThrow()
    groupPid = 0
  })

  test('shell leader 先退出不等于进程组已清空，退出清理仍会收掉后代', async () => {
    const child = spawn('/bin/sh', ['-c', `sleep 300 & echo $!`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    groupPid = child.pid ?? 0
    const grandchildPidPromise = new Promise<number>(resolve => {
      child.stdout!.setEncoding('utf8')
      child.stdout!.once('data', chunk => resolve(Number(String(chunk).trim())))
    })
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('shell-shutdown-late-descendant', null, false),
      false,
      undefined,
      undefined,
      true,
    )
    registerShellCommandForShutdown(command, groupPid)
    // Match production: install the exit observer before yielding to stdout.
    // The short-lived leader can otherwise exit before wrapSpawn subscribes.
    const grandchildPid = await grandchildPidPromise
    await command.result
    await new Promise(resolve => setTimeout(resolve, 100))

    expect(() => process.kill(grandchildPid, 0)).not.toThrow()
    expect(() => process.kill(-groupPid, 0)).not.toThrow()

    await runCleanupFunctions()

    expect(() => process.kill(grandchildPid, 0)).toThrow()
    expect(() => process.kill(-groupPid, 0)).toThrow()
    groupPid = 0
  })
})

describe.skipIf(!isWindows)('PowerShell graceful shutdown ownership', () => {
  let descendantPid = 0

  afterEach(() => {
    if (descendantPid > 0) {
      try {
        process.kill(descendantPid, 'SIGKILL')
      } catch {
        // already gone
      }
      descendantPid = 0
    }
  })

  test('Start-Process 子进程不会在 pwsh leader 退出后逃逸', async () => {
    const provider = createPowerShellProvider('powershell.exe')
    const { commandString } = await provider.buildExecCommand(
      `$selfPath = (Get-Process -Id $PID).Path; $child = Start-Process -FilePath $selfPath -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 300') -PassThru; Write-Output $child.Id`,
      { id: 'powershell-shutdown-owner', useSandbox: false },
    )
    const child = spawn(provider.shellPath, provider.getSpawnArgs(commandString), {
      detached: provider.detached,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', chunk => {
      stdout += String(chunk)
    })
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('powershell-shutdown-owner', null, false),
      false,
      undefined,
      undefined,
      provider.detached,
    )
    registerShellCommandForShutdown(command)

    await command.result
    descendantPid = Number(stdout.trim().split(/\s+/).at(-1))
    expect(descendantPid).toBeGreaterThan(0)

    await runCleanupFunctions()

    expect(() => process.kill(descendantPid, 0)).toThrow()
    descendantPid = 0
  }, 30_000)
})
