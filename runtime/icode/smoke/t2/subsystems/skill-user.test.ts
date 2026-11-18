// T2 subsystems/skill-user
// 验证：用户级 ~/.loom/skills/<name>/SKILL.md 能被加载，并出现在 system/init 消息的 slash_commands 里。
// 通过设置 HOME=<fake-home> 隔离用户 home 目录。
import { spawn } from 'bun'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

/**
 * 读取 CLI stdout 的第一个 system/init JSON 消息。
 */
async function readInitMessage(
  stdout: ReadableStream<Uint8Array>,
  timeoutMs = 15000,
): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder()
  const reader = stdout.getReader()
  let lineBuffer = ''

  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    const remaining = deadline - Date.now()
    const readResult = await Promise.race([
      reader.read(),
      new Promise<{ value: undefined; done: true }>((_resolve, reject) =>
        setTimeout(() => reject(new Error('timeout reading init message')), remaining),
      ),
    ])

    if (readResult.value) {
      const chunk = decoder.decode(readResult.value, { stream: !readResult.done })
      lineBuffer += chunk

      const lines = lineBuffer.split('\n')
      lineBuffer = lines.pop() ?? ''

      for (const line of lines) {
        if (!line.trim()) continue
        try {
          const msg = JSON.parse(line) as Record<string, unknown>
          if (msg.type === 'system' && msg.subtype === 'init') {
            reader.cancel()
            return msg
          }
        } catch {
          // 非 JSON 行，跳过
        }
      }
    }

    if (readResult.done) break
  }

  reader.cancel()
  throw new Error('未找到 system/init 消息（timeout 或 EOF）')
}

const testCase: T2Case = {
  name: 'subsystems/skill-user',
  async run(ctx: T2Context) {
    // 在 workspace 下创建伪造的 home 目录，并放置用户级 skill
    const fakeHome = join(ctx.workspace, 'fake-home')
    const skillDir = join(fakeHome, '.loom', 'skills', 'smoke-user')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      `---
name: smoke-user
description: smoke user-level skill for T2 verification
---
hello from smoke-user
`,
    )

    // 启动 CLI，覆盖 HOME 为 fakeHome，以便加载用户级 .loom/skills
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--output-format', 'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      'hello-smoke',
    ], {
      env: {
        ...process.env,
        HOME: fakeHome,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    let initMsg: Record<string, unknown>
    try {
      initMsg = await readInitMessage(child.stdout)
    } catch (e) {
      const err = await new Response(child.stderr).text()
      child.kill()
      throw new Error(
        `读取 init 消息失败: ${(e as Error).message}\nstderr=${err.slice(0, 500)}`
      )
    }

    child.exited.catch(() => {})

    // 验证 slash_commands 里包含 smoke-user
    const slashCommands = initMsg.slash_commands
    if (!Array.isArray(slashCommands)) {
      throw new Error(
        `init 消息中 slash_commands 不是数组: ${JSON.stringify(slashCommands)}`
      )
    }

    const found = slashCommands.some(
      (cmd: unknown) =>
        typeof cmd === 'object' &&
        cmd !== null &&
        (cmd as Record<string, unknown>).name === 'smoke-user',
    )

    if (!found) {
      const names = slashCommands.map(
        (cmd: unknown) =>
          typeof cmd === 'object' && cmd !== null
            ? (cmd as Record<string, unknown>).name
            : cmd,
      )
      throw new Error(
        `slash_commands 中未找到 smoke-user。当前命令列表: ${JSON.stringify(names)}`
      )
    }

    // 验证 source 为 loom-skill，scope 为 user
    const userCmd = slashCommands.find(
      (cmd: unknown) =>
        typeof cmd === 'object' &&
        cmd !== null &&
        (cmd as Record<string, unknown>).name === 'smoke-user',
    ) as Record<string, unknown>

    if (userCmd.source !== 'loom-skill') {
      throw new Error(
        `smoke-user 的 source 应为 loom-skill，实际为 ${userCmd.source}`
      )
    }

    if (userCmd.scope !== 'user') {
      throw new Error(
        `smoke-user 的 scope 应为 user，实际为 ${userCmd.scope}`
      )
    }
  },
}

export default testCase
