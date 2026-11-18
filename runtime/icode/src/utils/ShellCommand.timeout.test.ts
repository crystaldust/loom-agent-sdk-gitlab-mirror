import { describe, expect, test } from 'bun:test'
import { spawn } from 'child_process'
import { TaskOutput } from './task/TaskOutput.js'
import { wrapSpawn } from './ShellCommand.js'

// LOOM PATCH 守护（2026-07-15 客户 P0 第二问题）：Bash/PowerShell 工具超时走
// auto-background 分支时，#handleTimeout 把唯一收敛机会交给跨层回调链
// （startBackgrounding → spawnShellTask → background()）。客户 Windows 实锤：
// 该链路静默失败后无人再杀进程或 resolve result，慢盘递归 grep 卡满 12 分钟
// 直到用户手动取消。以下测试钉死 fail-closed 后备：回调链失效时结果必须在
// 宽限期内强制收敛。

function spawnSleeper() {
  // 独立于测试宿主平台的长命命令；win32 CI 不在 bun test 矩阵内（test:icode
  // 跑 mac/linux），统一用 /bin/sh
  return spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' })
}

function makeTaskOutput(): TaskOutput {
  // 文件模式 + 无实际输出文件：getStdout 走 fail-soft 诊断分支，本测试只断言
  // code / stderr / 时序
  return new TaskOutput(`test-shell-timeout-${Math.random().toString(16).slice(2)}`, null, true)
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('ShellCommand 超时收敛（fail-closed）', () => {
  test(
    '非 auto-background：超时即杀即返回',
    async () => {
      const child = spawnSleeper()
      const cmd = wrapSpawn(child, new AbortController().signal, 200, makeTaskOutput(), false)
      const t0 = Date.now()
      const result = await cmd.result
      expect(Date.now() - t0).toBeLessThan(3000)
      expect(result.stderr).toContain('timed out')
      cmd.cleanup()
    },
    { timeout: 5000 },
  )

  test(
    'auto-background 回调链静默失败：后备定时器必须强制收敛（客户卡死形态）',
    async () => {
      const child = spawnSleeper()
      const cmd = wrapSpawn(
        child,
        new AbortController().signal,
        200,
        makeTaskOutput(),
        true, // shouldAutoBackground
        undefined,
        300, // autoBackgroundFallbackMs（测试注入，生产默认 10s）
      )
      // 模拟 BashTool.startBackgrounding 内部失败：注册了 onTimeout 但 backgroundFn
      // 永远不被调用（对应 spawnShellTask 抛错 / .then 链静默死亡）
      cmd.onTimeout?.(() => {
        /* 故意不调用 backgroundFn */
      })
      const t0 = Date.now()
      const result = await cmd.result
      expect(Date.now() - t0).toBeLessThan(3000) // 200ms 超时 + 300ms 后备 + 斜率
      expect(result.stderr).toContain('timed out')
      // 进程本体也必须被杀（不能只 resolve 结果留僵尸）
      if (child.pid) {
        await new Promise(r => setTimeout(r, 500))
        expect(processAlive(child.pid)).toBe(false)
      }
      cmd.cleanup()
    },
    { timeout: 5000 },
  )

  test(
    'auto-background 回调同步抛错：不崩进程且后备定时器仍收敛',
    async () => {
      const child = spawnSleeper()
      const cmd = wrapSpawn(
        child,
        new AbortController().signal,
        200,
        makeTaskOutput(),
        true,
        undefined,
        300,
      )
      // 回调链在 timer 回调里同步抛错——未捕获会直接崩 CLI 进程；捕获后仍须
      // 由宽限期强杀收敛（「回调链异常」正是设计要覆盖的路径）
      cmd.onTimeout?.(() => {
        throw new Error('boom from startBackgrounding')
      })
      const t0 = Date.now()
      const result = await cmd.result
      expect(Date.now() - t0).toBeLessThan(3000)
      expect(result.stderr).toContain('timed out')
      if (child.pid) {
        await new Promise(r => setTimeout(r, 500))
        expect(processAlive(child.pid)).toBe(false)
      }
      cmd.cleanup()
    },
    { timeout: 5000 },
  )

  test(
    'auto-background 成功：后备定时器被清除，命令继续后台运行不被误杀',
    async () => {
      const child = spawnSleeper()
      const cmd = wrapSpawn(
        child,
        new AbortController().signal,
        200,
        makeTaskOutput(),
        true,
        undefined,
        300,
      )
      cmd.onTimeout?.(backgroundFn => {
        backgroundFn('test-bg-task')
      })
      // 等超时 + 后备窗口都过去：status 应为 backgrounded，进程仍活，result 未 resolve
      await new Promise(r => setTimeout(r, 1200))
      expect(cmd.status).toBe('backgrounded')
      expect(child.pid && processAlive(child.pid)).toBe(true)
      let resolved = false
      void cmd.result.then(() => {
        resolved = true
      })
      await new Promise(r => setTimeout(r, 50))
      expect(resolved).toBe(false)
      await cmd.kill()
      await cmd.result
      cmd.cleanup()
    },
    { timeout: 5000 },
  )
})
