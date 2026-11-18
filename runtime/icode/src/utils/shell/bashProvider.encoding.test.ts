import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createBashShellProvider } from './bashProvider.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(process.platform !== 'win32')('Windows Bash output encoding', () => {
  test('encoding initialization failure stops before the user command', async () => {
    const dir = mkdtempSync(join(tmpdir(), "loom-missing-system-root '"))
    dirs.push(dir)
    const bash = process.env.LOOM_GIT_BASH_PATH || 'C:\\Program Files\\Git\\bin\\bash.exe'
    const provider = await createBashShellProvider(bash, { skipSnapshot: true })
    const systemRoot = process.env.SystemRoot
    let built: Awaited<ReturnType<typeof provider.buildExecCommand>>
    try {
      process.env.SystemRoot = dir
      built = await provider.buildExecCommand('echo LOOM_USER_COMMAND_MUST_NOT_RUN', {
        id: 'encoding-failure', useSandbox: false,
      })
    } finally {
      if (systemRoot === undefined) delete process.env.SystemRoot
      else process.env.SystemRoot = systemRoot
    }
    const result = spawnSync(bash, provider.getSpawnArgs(built!.commandString), {
      windowsHide: true, detached: provider.detached, encoding: 'utf8', timeout: 15000,
    })
    try {
      expect(result.error).toBeUndefined()
      expect(result.status).not.toBe(0)
      expect(result.stdout).not.toContain('LOOM_USER_COMMAND_MUST_NOT_RUN')
      expect(result.stderr).toContain('UTF-8')
    } finally {
      rmSync(built!.cwdFilePath, { force: true })
    }
  }, 20000)

  test('CMD and nested Node return Chinese UTF-8 through the real file output path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loom-bash-encoding-中文 '))
    dirs.push(dir)
    const script = join(dir, 'nested.cjs')
    writeFileSync(script, `
const { execFileSync } = require('child_process');
const options = { encoding: 'utf8' };
process.stdout.write(execFileSync('cmd.exe', ['/d', '/c', 'echo 中文输出'], options));
process.stderr.write(execFileSync('cmd.exe', ['/d', '/c', 'echo 中文错误'], options));
process.exitCode = 7;
`)
    const bash = process.env.LOOM_GIT_BASH_PATH || 'C:\\Program Files\\Git\\bin\\bash.exe'
    const provider = await createBashShellProvider(bash, { skipSnapshot: true })
    const { commandString, cwdFilePath } = await provider.buildExecCommand(
      `node '${script.replaceAll('\\', '/')}'`, { id: 'encoding-real-process', useSandbox: false },
    )
    const outputPath = join(dir, 'command.output')
    const fd = openSync(outputPath, 'w')
    try {
      const result = spawnSync(bash, provider.getSpawnArgs(commandString), {
        windowsHide: true, detached: provider.detached, stdio: ['pipe', fd, fd], timeout: 15000,
      })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(7)
      const raw = readFileSync(outputPath)
      expect(new TextDecoder('utf-8', { fatal: true }).decode(raw)).toBe('中文输出\r\n中文错误\r\n')
    } finally {
      closeSync(fd)
      rmSync(cwdFilePath, { force: true })
    }
  }, 20000)
})
