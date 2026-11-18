// T2 subsystems/skill-plugin
// 验证：通过 --plugin-dir 加载本地 plugin，plugin 的 skills/ 目录中的 SKILL.md 能被加载，
// 并出现在 system/init 消息的 slash_commands 里（source=plugin-skill）。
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
  name: 'subsystems/skill-plugin',
  async run(ctx: T2Context) {
    // 在 workspace 下创建最小 plugin 目录结构
    // Plugin 路径: workspace/smoke-plugin/
    //   .claude-plugin/plugin.json   <- plugin 元数据
    //   skills/smoke-plugin-skill/SKILL.md  <- plugin skill
    const pluginDir = join(ctx.workspace, 'smoke-plugin')
    const claudePluginDir = join(pluginDir, '.claude-plugin')
    const skillDir = join(pluginDir, 'skills', 'smoke-plugin-skill')

    await mkdir(claudePluginDir, { recursive: true })
    await mkdir(skillDir, { recursive: true })

    // Plugin 元数据
    await writeFile(
      join(claudePluginDir, 'plugin.json'),
      JSON.stringify({
        name: 'smoke-plugin',
        description: 'Smoke test plugin for T2 verification',
        author: { name: 'smoke-test' },
      }),
    )

    // Plugin skill
    await writeFile(
      join(skillDir, 'SKILL.md'),
      `---
name: smoke-plugin-skill
description: smoke plugin skill for T2 verification
---
hello from smoke-plugin-skill
`,
    )

    // 启动 CLI，用 --plugin-dir 加载本地 plugin
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--output-format', 'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      '--plugin-dir', pluginDir,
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

    child.exited.catch(() => {})

    // 验证 slash_commands 里包含 smoke-plugin:smoke-plugin-skill 或 smoke-plugin-skill
    const slashCommands = initMsg.slash_commands
    if (!Array.isArray(slashCommands)) {
      throw new Error(
        `init 消息中 slash_commands 不是数组: ${JSON.stringify(slashCommands)}`
      )
    }

    // plugin skill 的命名格式：<plugin-name>:<skill-name>
    const expectedName = 'smoke-plugin:smoke-plugin-skill'
    const found = slashCommands.some(
      (cmd: unknown) =>
        typeof cmd === 'object' &&
        cmd !== null &&
        (cmd as Record<string, unknown>).name === expectedName,
    )

    if (!found) {
      const names = slashCommands.map(
        (cmd: unknown) =>
          typeof cmd === 'object' && cmd !== null
            ? (cmd as Record<string, unknown>).name
            : cmd,
      )
      throw new Error(
        `slash_commands 中未找到 ${expectedName}。当前命令列表: ${JSON.stringify(names)}`
      )
    }

    // 验证 source 为 plugin-skill
    const pluginCmd = slashCommands.find(
      (cmd: unknown) =>
        typeof cmd === 'object' &&
        cmd !== null &&
        (cmd as Record<string, unknown>).name === expectedName,
    ) as Record<string, unknown>

    if (pluginCmd.source !== 'plugin-skill') {
      throw new Error(
        `${expectedName} 的 source 应为 plugin-skill，实际为 ${pluginCmd.source}`
      )
    }
  },
}

export default testCase
