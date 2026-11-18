// T2 subsystems/settings-layered
// 验证：project settings (.claude/settings.json) 和 user settings (~/.claude/settings.json)
// 都被加载并合并。
//
// 策略：两层各配一个 SessionStart hook，project hook 写 PROJECT_MARKER，user hook 写
// USER_MARKER。hooks 是数组合并，两者都会运行。通过两个 marker 都出现来证明分层加载正确。
//
// 此外，用 hooks 验证 project 覆盖 user 的 scalar 字段无法直接观察，但两层都触发已足够
// 证明 project + user 分层加载均正确工作。
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/settings-layered',
  async run(ctx: T2Context) {
    // 1. 创建 fake HOME，放置 user settings（有 SessionStart hook 写 USER_MARKER）
    const fakeHome = join(ctx.workspace, 'fake-home')
    const userClaudeDir = join(fakeHome, '.claude')
    await mkdir(userClaudeDir, { recursive: true })

    const userLogFile = join(ctx.workspace, 'user-layer.log')
    const userSettings = {
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo USER_MARKER >> "${userLogFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(
      join(userClaudeDir, 'settings.json'),
      JSON.stringify(userSettings, null, 2),
    )

    // 2. 创建 project settings（有 SessionStart hook 写 PROJECT_MARKER）
    const projectClaudeDir = join(ctx.workspace, '.claude')
    await mkdir(projectClaudeDir, { recursive: true })

    const projectLogFile = join(ctx.workspace, 'project-layer.log')
    const projectSettings = {
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo PROJECT_MARKER >> "${projectLogFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(
      join(projectClaudeDir, 'settings.json'),
      JSON.stringify(projectSettings, null, 2),
    )

    // 3. 启动 CLI（通过 HOME override 隔离用户目录）
    const child = spawn(
      [
        'bun',
        'run',
        join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
        '--print',
        '--dangerously-skip-permissions',
        'hello-smoke',
      ],
      {
        env: {
          ...process.env,
          HOME: fakeHome,
          ICODE_PROXY_URL: ctx.mockUrl,
          ANTHROPIC_API_KEY: 'smoke-key',
        },
        cwd: ctx.workspace,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    // 4. 验证 CLI 正常完成
    if (!out.includes('hello-smoke-ok')) {
      throw new Error(
        `stdout 未包含 hello-smoke-ok。\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    // 5. 验证 user settings 的 hook 触发（user layer 被加载）
    if (!existsSync(userLogFile)) {
      throw new Error(
        `user-layer.log 未生成 — user settings SessionStart hook 未触发。\nstdout=${out.slice(0, 400)}\nstderr=${err.slice(0, 400)}`,
      )
    }
    const userContent = await readFile(userLogFile, 'utf-8')
    if (!userContent.includes('USER_MARKER')) {
      throw new Error(
        `user-layer.log 不含 USER_MARKER。content=${userContent}`,
      )
    }

    // 6. 验证 project settings 的 hook 触发（project layer 被加载）
    if (!existsSync(projectLogFile)) {
      throw new Error(
        `project-layer.log 未生成 — project settings SessionStart hook 未触发。\nstdout=${out.slice(0, 400)}\nstderr=${err.slice(0, 400)}`,
      )
    }
    const projectContent = await readFile(projectLogFile, 'utf-8')
    if (!projectContent.includes('PROJECT_MARKER')) {
      throw new Error(
        `project-layer.log 不含 PROJECT_MARKER。content=${projectContent}`,
      )
    }
  },
}

export default testCase
