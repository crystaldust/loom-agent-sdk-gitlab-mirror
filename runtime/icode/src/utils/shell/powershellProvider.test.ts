import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'child_process'
import {
  buildPowerShellArgs,
  buildPowerShellJobGuard,
  createPowerShellProvider,
  shouldDetachPowerShell,
} from './powershellProvider.js'

describe('PowerShell process ownership', () => {
  test('native Windows command installs a kill-on-close Job Object before user code', () => {
    const guard = buildPowerShellJobGuard('win32')

    expect(guard).toContain('CreateJobObject')
    expect(guard).toContain('AssignProcessToJobObject')
    expect(guard).toContain('JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE')
    expect(guard.indexOf('[LoomShellJob]::Initialize()')).toBeGreaterThan(-1)
    expect(guard).toContain("$ErrorActionPreference = 'Stop'")
    expect(guard).toContain('exit 1')
  })

  test.skipIf(process.platform !== 'win32')('Job Object 初始化失败时不执行用户命令', () => {
    const marker = 'LOOM_USER_COMMAND_MUST_NOT_RUN'
    const forcedFailure = buildPowerShellJobGuard('win32').replace(
      'if (!AssignProcessToJobObject(candidate, GetCurrentProcess())) {',
      'if (true) {',
    )
    const result = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `${forcedFailure}Write-Output '${marker}'`],
      { encoding: 'utf8', windowsHide: true },
    )

    expect(result.status).not.toBe(0)
    expect(result.stdout).not.toContain(marker)
  })

  test.skipIf(process.platform !== 'win32')('UTF-8 输出编码初始化失败时不执行用户命令', () => {
    const marker = 'LOOM_USER_COMMAND_MUST_NOT_RUN_AFTER_ENCODING_FAILURE'
    const args = buildPowerShellArgs(`Write-Output '${marker}'`, 'win32')
    const commandIndex = args.length - 1
    args[commandIndex] = args[commandIndex]!.replace(
      '$loomUtf8NoBom = [System.Text.UTF8Encoding]::new($false)',
      "throw 'forced encoding initialization failure'",
    )
    const result = spawnSync('powershell.exe', args, {
      encoding: 'utf8',
      windowsHide: true,
    })

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('forced encoding initialization failure')
    expect(result.stdout).not.toContain(marker)
  })

  test('Windows provider wires the guard before the user command', async () => {
    const provider = createPowerShellProvider('powershell.exe', 'win32')
    const { commandString } = await provider.buildExecCommand(
      `Write-Output 'user-command'`,
      { id: 'job-guard-order', useSandbox: false },
    )

    const commandArg = provider.getSpawnArgs(commandString).at(-1) ?? ''
    const guardIndex = commandArg.indexOf('[LoomShellJob]::Initialize()')
    expect(provider.detached).toBe(false)
    expect(guardIndex).toBeGreaterThanOrEqual(0)
    expect(guardIndex).toBeLessThan(
      commandArg.indexOf(`Write-Output 'user-command'`),
    )
  })

  test('shared hook args apply the same Windows Job Object guard', () => {
    const commandArg = buildPowerShellArgs(`Write-Output 'hook-command'`, 'win32').at(-1) ?? ''
    const guardIndex = commandArg.indexOf('[LoomShellJob]::Initialize()')

    expect(guardIndex).toBeGreaterThanOrEqual(0)
    expect(guardIndex).toBeLessThan(
      commandArg.indexOf(`Write-Output 'hook-command'`),
    )
  })

  test('initializes UTF-8 output encodings after the guard and before user code', () => {
    const commandArg = buildPowerShellArgs(
      `Write-Output 'utf8-user-command'`,
      'win32',
    ).at(-1) ?? ''
    const guardIndex = commandArg.indexOf('[LoomShellJob]::Initialize()')
    const consoleEncodingIndex = commandArg.indexOf('[Console]::OutputEncoding')
    const outputEncodingIndex = commandArg.indexOf('$global:OutputEncoding')
    const commandIndex = commandArg.indexOf(`Write-Output 'utf8-user-command'`)

    expect(consoleEncodingIndex).toBeGreaterThan(guardIndex)
    expect(outputEncodingIndex).toBeGreaterThan(consoleEncodingIndex)
    expect(commandIndex).toBeGreaterThan(outputEncodingIndex)
    expect(commandArg).toContain('[System.Text.UTF8Encoding]::new($false)')
  })

  test('non-Windows PowerShell uses a detached process group; Windows uses the Job Object', () => {
    expect(shouldDetachPowerShell('linux')).toBe(true)
    expect(shouldDetachPowerShell('darwin')).toBe(true)
    expect(shouldDetachPowerShell('win32')).toBe(false)
  })
})
