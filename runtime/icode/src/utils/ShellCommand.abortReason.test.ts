import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { spawn } from 'child_process'
import { TaskOutput } from './task/TaskOutput.js'
import { isAppServerDaemon } from './envUtils.js'
import { wrapSpawn } from './ShellCommand.js'

/**
 * spec docs/specs/2026-08-14-background-task-intent-and-stop-entry-design.md。
 *
 * 这里守的是**比特 B**：一次 abort 到来时，正在跑的 bash 子进程是杀还是留给调用方后台化。
 * 判据只认 `reason === 'interrupt'`（转向：用户提交了新消息，没喊停），其余一律杀。
 *
 * 用例**成对**存在，缺一条这组就失去意义：
 *   - 只有「'stop' ⇒ 杀」，那么把 #abortHandler 改成无条件 kill 也全绿 —— 那会悄悄改掉
 *     TUI（loom-cli）与所有转向路径的交互语义（用户还要回 /tasks 读输出）。
 *   - 只有「'interrupt' ⇒ 留」，那么改成无条件 return 也全绿 —— 用户点停止将杀不掉命令。
 *
 * ⚠️ 历史（别再走一遍）：2026-08-14 当天这条判据上曾叠过一个 `hostHasNoBackgroundTaskSurface()`
 * （env LOOM_NO_BACKGROUND_TASK_SURFACE），论据是「四个 GUI 宿主都没有后台任务面」。该论据被
 * 实测推翻——四个宿主都消费 task_notification。整条 env 链已删，判据回到上游原样，「这次要停」
 * 改由产出点传 reason 'stop' 表达。本文件最后一个 describe 就是那条链路已删干净的回归守护。
 */

function spawnSleeper() {
  // 与 ShellCommand.timeout.test.ts 同口径：win32 不在 test:icode 矩阵内，统一 /bin/sh。
  return spawn('/bin/sh', ['-c', 'sleep 30'], { stdio: 'ignore' })
}

function makeTaskOutput(): TaskOutput {
  return new TaskOutput(`test-abort-reason-${Math.random().toString(16).slice(2)}`, null, true)
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForDeath(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!processAlive(pid)) return true
    await new Promise(r => setTimeout(r, 50))
  }
  return !processAlive(pid)
}

/** 起一个 sleeper、按给定 reason abort，返回 pid 与 cleanup。 */
function abortWith(reason?: unknown) {
  const child = spawnSleeper()
  const pid = child.pid!
  const ac = new AbortController()
  const cmd = wrapSpawn(child, ac.signal, 60000, makeTaskOutput(), false)
  if (reason === undefined) ac.abort()
  else ac.abort(reason)
  return {
    pid,
    finish: () => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* 已死 */
      }
      cmd.cleanup()
    },
  }
}

describe('比特 B：abort reason 决定 bash 子进程杀还是后台化', () => {
  test("'interrupt'（转向）：保留进程供调用方后台化", async () => {
    const { pid, finish } = abortWith('interrupt')
    // 给与「被杀」用例同样量级的观察窗口，确认是真没杀、而不是还没来得及杀
    await new Promise(r => setTimeout(r, 500))
    expect(processAlive(pid)).toBe(true)
    finish()
  }, 15000)

  test("'stop'（用户点停止 / 宿主拆 thread）：直接杀进程", async () => {
    const { pid, finish } = abortWith('stop')
    expect(await waitForDeath(pid, 5000)).toBe(true)
    finish()
  }, 15000)

  test('无参 abort()（reason 是 DOMException）：直接杀进程', async () => {
    const { pid, finish } = abortWith(undefined)
    expect(await waitForDeath(pid, 5000)).toBe(true)
    finish()
  }, 15000)

  test('其它 reason（超时杀等）：直接杀进程，判据不能宽到把它们当转向', async () => {
    const { pid, finish } = abortWith('timeout')
    expect(await waitForDeath(pid, 5000)).toBe(true)
    finish()
  }, 15000)

  test('转向后的后台登记失败：宽限期内必须杀进程并结束结果', async () => {
    const child = spawnSleeper()
    const pid = child.pid!
    const abortController = new AbortController()
    // 将生产宽限期注入为 300ms，模拟 Bash/PowerShell 的后台登记委托链失败。
    const command = wrapSpawn(
      child,
      abortController.signal,
      60_000,
      makeTaskOutput(),
      false,
      undefined,
      300,
    )

    abortController.abort('interrupt')

    const settled = await Promise.race([
      command.result.then(() => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1_500)),
    ])
    expect(settled).toBe(true)
    expect(await waitForDeath(pid, 1_000)).toBe(true)
    command.cleanup()
  }, 5_000)
})

/**
 * 回归守护：宿主身份 env 不再参与比特 B（整条链路已删）。
 *
 * 这条不是多余的——它钉的是「删干净了」。只要有人把 hostHasNoBackgroundTaskSurface 那类
 * 判据重新叠回 #abortHandler，'interrupt' 在 daemon env 下就会变成杀，这条立刻红。
 */
describe('宿主身份 env 不再影响比特 B', () => {
  let saved: string | undefined
  beforeEach(() => {
    saved = process.env.LOOM_APP_SERVER
    process.env.LOOM_APP_SERVER = '1'
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.LOOM_APP_SERVER
    else process.env.LOOM_APP_SERVER = saved
  })

  test("LOOM_APP_SERVER=1 下 'interrupt' 仍然保留进程（宿主能力不再是判据）", async () => {
    expect(isAppServerDaemon()).toBe(true)
    const { pid, finish } = abortWith('interrupt')
    await new Promise(r => setTimeout(r, 500))
    expect(processAlive(pid)).toBe(true)
    finish()
  }, 15000)

  test("LOOM_APP_SERVER=1 下 'stop' 仍然杀（对偶面）", async () => {
    const { pid, finish } = abortWith('stop')
    expect(await waitForDeath(pid, 5000)).toBe(true)
    finish()
  }, 15000)
})

/**
 * isAppServerDaemon 与权威入口同宽（L7-6，从 ShellCommand.daemonInterrupt.test.ts 迁来）。
 *
 * 它现在只服务 daemon 入口判定，不再兼职表达别的语义，但宽度约束仍然成立：
 * entrypoints/cli.tsx 的 daemon 分支用严格 '1'，这里必须同宽。
 */
describe('isAppServerDaemon 与权威入口同宽（L7-6）', () => {
  let saved: string | undefined
  beforeEach(() => {
    saved = process.env.LOOM_APP_SERVER
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.LOOM_APP_SERVER
    else process.env.LOOM_APP_SERVER = saved
  })

  test("严格 '1' 算 daemon", () => {
    process.env.LOOM_APP_SERVER = '1'
    expect(isAppServerDaemon()).toBe(true)
  })

  // 逐值独立断言而不是 for 循环：循环里任一值失败只报一次，看不出是哪个值挂的。
  test.each(['true', 'yes', 'on', 'TRUE', ' 1 ', '0', 'false', ''])(
    "%p 不算 daemon（与权威入口 entrypoints/cli.tsx 同宽）",
    (v) => {
      process.env.LOOM_APP_SERVER = v
      expect(isAppServerDaemon()).toBe(false)
    },
  )

  test('未设置时不算 daemon', () => {
    delete process.env.LOOM_APP_SERVER
    expect(isAppServerDaemon()).toBe(false)
  })
})
