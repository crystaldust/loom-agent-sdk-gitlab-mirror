// T2 subsystems/hook-pre-compact
// 验证：PreCompact hook 在 /compact 触发时执行，写入 marker 文件。
//
// 触发策略：local 类型的 /compact 命令在 --print 模式下可用（type='local',
// supportsNonInteractive=true，与 local-jsx 不同），但 compact 需要至少
// 一条历史消息，否则会抛 "No messages to compact" 在 PreCompact hook 之前
// 短路。所以这里分两步跑：
//   step1: --print "hello-smoke" 走 hello.json fixture，留下一轮 user/assistant；
//   step2: --print --continue "/compact" 恢复上一轮、然后触发 PreCompact hook
//          后调用 compact 流程。step2 的 model 调用没有 fixture 也无所谓——
//          hook 在调用模型 *之前* 就已经 fire（见 services/compact/compact.ts
//          executePreCompactHooks 调用顺序）。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-pre-compact',
  async run(ctx: T2Context) {
    // 在 workspace 下创建 .claude/settings.json，配置 PreCompact hook
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-precompact.log')
    const settings = {
      hooks: {
        PreCompact: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_PRECOMPACT_FIRED >> "${logFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(join(claudeDir, 'settings.json'), JSON.stringify(settings, null, 2))

    const env = {
      ...process.env,
      HOME: ctx.workspace,
      ICODE_PROXY_URL: ctx.mockUrl,
      ANTHROPIC_API_KEY: 'smoke-key',
    }

    // Step 1: 跑一次 hello-smoke，留下一轮历史，让 /compact 有内容可压缩
    const primer = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      'hello-smoke',
    ], {
      env,
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const primerOut = await new Response(primer.stdout).text()
    const primerErr = await new Response(primer.stderr).text()
    await primer.exited

    if (!primerOut.includes('hello-smoke-ok')) {
      throw new Error(
        `primer step did not return hello-smoke-ok.\nstdout=${primerOut.slice(0, 800)}\nstderr=${primerErr.slice(0, 500)}`
      )
    }

    // hook 不应在 SessionStart 阶段被错误触发（确认隔离）
    if (existsSync(logFile)) {
      const earlyContent = await readFile(logFile, 'utf-8')
      throw new Error(
        `hook-precompact.log appeared after primer (before /compact ran). content=${earlyContent}`
      )
    }

    // Step 2: --continue 恢复历史，发 /compact 触发 PreCompact hook
    const compactRun = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--continue',
      '/compact',
    ], {
      env,
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const compactOut = await new Response(compactRun.stdout).text()
    const compactErr = await new Response(compactRun.stderr).text()
    await compactRun.exited

    // 验证 PreCompact hook 已触发并写入文件
    if (!existsSync(logFile)) {
      throw new Error(
        `hook-precompact.log not found — PreCompact hook did not fire.\nstdout=${compactOut.slice(0, 800)}\nstderr=${compactErr.slice(0, 800)}`
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_PRECOMPACT_FIRED')) {
      throw new Error(
        `hook-precompact.log exists but missing HOOK_PRECOMPACT_FIRED marker. content=${content}`
      )
    }
  },
}

export default testCase
