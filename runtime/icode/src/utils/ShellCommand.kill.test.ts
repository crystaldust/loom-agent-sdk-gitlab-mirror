import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { EventEmitter } from 'events'
import { spawn, type ChildProcess } from 'child_process'
import { TaskOutput } from './task/TaskOutput.js'
import { wrapSpawn } from './ShellCommand.js'

const isPosix = process.platform !== 'win32'

describe.skipIf(!isPosix)('ShellCommand.kill process group completion', () => {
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

  test('await kill 后 detached Bash 进程组已清空，并发 kill 共享 promise', async () => {
    const child = spawn('/bin/sh', ['-c', `trap '' TERM; sleep 300 & echo $!; wait`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    groupPid = child.pid ?? 0
    const grandchildPid = await new Promise<number>(resolve => {
      child.stdout!.setEncoding('utf8')
      child.stdout!.once('data', chunk => resolve(Number(String(chunk).trim())))
    })
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('shell-kill-completion', null, false),
      false,
      undefined,
      undefined,
      true,
    )

    const first = command.kill()
    const second = command.kill()
    expect(first).toBe(second)
    await first

    expect(() => process.kill(grandchildPid, 0)).toThrow()
    expect(() => process.kill(-groupPid, 0)).toThrow()
    groupPid = 0
  })

  test('组杀失败时 result 保持 pending、保留句柄并允许重试', async () => {
    const pid = 424242
    const child = new EventEmitter() as ChildProcess
    Object.assign(child, {
      pid,
      exitCode: null,
      signalCode: null,
      stdout: null,
      stderr: null,
    })
    let failKill = true
    let groupAlive = true
    const killSpy = spyOn(process, 'kill').mockImplementation(((target: number, signal?: NodeJS.Signals | 0) => {
      if (target !== -pid) return true
      if (signal === 0) {
        if (groupAlive) return true
        const error = new Error('no such process') as NodeJS.ErrnoException
        error.code = 'ESRCH'
        throw error
      }
      if (failKill) {
        const error = new Error('operation not permitted') as NodeJS.ErrnoException
        error.code = 'EPERM'
        throw error
      }
      groupAlive = false
      return true
    }) as typeof process.kill)
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('shell-kill-retry', null, false),
      false,
      undefined,
      undefined,
      true,
    )

    try {
      await expect(command.kill()).rejects.toThrow('operation not permitted')
      // The leader can report exit/error after the kill promise has already
      // rejected. Neither event proves that the owned group is empty.
      child.emit('exit', 1, null)
      child.emit('error', new Error('leader exited after failed group kill'))
      const stateAfterFailure = await Promise.race([
        command.result.then(() => 'resolved' as const),
        new Promise<'pending'>(resolve => setTimeout(() => resolve('pending'), 20)),
      ])
      expect(stateAfterFailure).toBe('pending')

      failKill = false
      await expect(command.kill()).resolves.toBeUndefined()
      await expect(command.result).resolves.toMatchObject({ code: 137, interrupted: true })
    } finally {
      command.cleanup()
      killSpy.mockRestore()
    }
  })

  test('signal-0 探活后组已消失的 ESRCH 竞态按成功收敛', async () => {
    const pid = 434343
    const child = new EventEmitter() as ChildProcess
    Object.assign(child, {
      pid,
      exitCode: null,
      signalCode: null,
      stdout: null,
      stderr: null,
    })
    const killSpy = spyOn(process, 'kill').mockImplementation(((target: number, signal?: NodeJS.Signals | 0) => {
      if (target === -pid && signal === 0) return true
      if (target === -pid && signal === 'SIGKILL') {
        const error = new Error('no such process') as NodeJS.ErrnoException
        error.code = 'ESRCH'
        throw error
      }
      return true
    }) as typeof process.kill)
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('shell-kill-esrch', null, false),
      false,
      undefined,
      undefined,
      true,
    )

    try {
      await expect(command.kill()).resolves.toBeUndefined()
      await expect(command.result).resolves.toMatchObject({ code: 137, interrupted: true })
    } finally {
      command.cleanup()
      killSpy.mockRestore()
    }
  })
})

describe('ShellCommand.kill tree-kill failure semantics', () => {
  test('tree-kill 报错时不把 leader fallback 退出冒充整树清理成功', async () => {
    const child = new EventEmitter() as ChildProcess
    const killLeader = mock(() => {
      ;(child as ChildProcess & { exitCode: number | null }).exitCode = 137
      return true
    })
    Object.assign(child, {
      pid: 444444,
      exitCode: null,
      signalCode: null,
      stdout: null,
      stderr: null,
      kill: killLeader,
    })
    const treeKillFailure = mock(
      (_pid: number, _signal: string | number, callback: (error?: Error) => void) => {
        // tree-kill can partially mutate the tree before reporting a later
        // descendant error. Model the worst case: leader is already gone, so
        // retry can no longer rediscover any surviving orphan descendants.
        ;(child as ChildProcess & { exitCode: number | null }).exitCode = 1
        callback(new Error('taskkill denied'))
      },
    )
    const command = wrapSpawn(
      child,
      new AbortController().signal,
      30_000,
      new TaskOutput('shell-tree-kill-failure', null, false),
      false,
      undefined,
      undefined,
      false,
      treeKillFailure,
    )

    try {
      await expect(command.kill()).rejects.toThrow('taskkill denied')
      expect(killLeader).not.toHaveBeenCalled()
      await expect(command.kill()).rejects.toThrow('taskkill denied')
      expect(treeKillFailure).toHaveBeenCalledTimes(1)
      const stateAfterFailure = await Promise.race([
        command.result.then(() => 'resolved' as const),
        new Promise<'pending'>(resolve => setTimeout(() => resolve('pending'), 20)),
      ])
      expect(stateAfterFailure).toBe('pending')
    } finally {
      command.cleanup()
    }
  })
})
