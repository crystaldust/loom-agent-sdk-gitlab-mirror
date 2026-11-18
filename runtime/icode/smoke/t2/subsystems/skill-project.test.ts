// T2 subsystems/skill-project
// 验证：项目级 .loom/skills/<name>/SKILL.md 能被加载，并出现在 system/init 消息的 slash_commands 里。
// 用 --output-format stream-json 启动 CLI，读 init 消息验证 skill name。
import { spawn } from 'bun'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

/**
 * 读取 CLI stdout 的第一个有效 JSON 行（即 system/init 消息）。
 * 设置超时以防 CLI 挂起。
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
          // 找到 system/init 消息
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
  name: 'subsystems/skill-project',
  async run(ctx: T2Context) {
    // 在 workspace 下创建 .loom/skills/smoke-proj/SKILL.md（项目级 skill）
    const skillDir = join(ctx.workspace, '.loom', 'skills', 'smoke-proj')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      `---
name: smoke-proj
description: smoke project skill for T2 verification
---
hello from smoke-proj
`,
    )

    // 启动 CLI，用 stream-json 输出模式读取 init 消息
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

    // 等待进程结束（可忽略结果）
    child.exited.catch(() => {})

    // 验证 slash_commands 里包含 smoke-proj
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
        (cmd as Record<string, unknown>).name === 'smoke-proj',
    )

    if (!found) {
      const names = slashCommands.map(
        (cmd: unknown) =>
          typeof cmd === 'object' && cmd !== null
            ? (cmd as Record<string, unknown>).name
            : cmd,
      )
      throw new Error(
        `slash_commands 中未找到 smoke-proj。当前命令列表: ${JSON.stringify(names)}`
      )
    }

    // 验证 source 为 loom-skill
    const projCmd = slashCommands.find(
      (cmd: unknown) =>
        typeof cmd === 'object' &&
        cmd !== null &&
        (cmd as Record<string, unknown>).name === 'smoke-proj',
    ) as Record<string, unknown>

    if (projCmd.source !== 'loom-skill') {
      throw new Error(
        `smoke-proj 的 source 应为 loom-skill，实际为 ${projCmd.source}`
      )
    }
  },
}

export default testCase
