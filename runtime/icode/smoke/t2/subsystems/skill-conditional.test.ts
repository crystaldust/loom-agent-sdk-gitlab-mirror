// T2 subsystems/skill-conditional
// 验证：有 paths frontmatter 的 Loom skill 在初始化时被正确分类为 conditional skill，
// 不出现在 system/init 的 slash_commands 中（等待 path 条件激活），
// 而同目录下无 paths 的 skill 正常出现。
//
// 设计决策：
//   - conditional skill 只在文件操作触发 activateConditionalSkillsForPaths() 后才出现
//   - init 消息中缺席恰好证明了分类机制正确
//   - 同时验证无 paths 的 sibling skill 正常加载（排除 skill 文件本身的问题）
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
  name: 'subsystems/skill-conditional',
  async run(ctx: T2Context) {
    // 创建两个 Loom skill：
    // 1. smoke-unconditional: 无 paths，应出现在 slash_commands 中
    // 2. smoke-conditional: 有 paths: ["src/**/*.ts"]，初始时不应出现
    const loomSkillsBase = join(ctx.workspace, '.loom', 'skills')

    const unconditionalDir = join(loomSkillsBase, 'smoke-unconditional')
    await mkdir(unconditionalDir, { recursive: true })
    await writeFile(
      join(unconditionalDir, 'SKILL.md'),
      `---
name: smoke-unconditional
description: unconditional smoke skill - always available
---
hello from smoke-unconditional
`,
    )

    const conditionalDir = join(loomSkillsBase, 'smoke-conditional')
    await mkdir(conditionalDir, { recursive: true })
    await writeFile(
      join(conditionalDir, 'SKILL.md'),
      `---
name: smoke-conditional
description: conditional smoke skill - only active for src/**/*.ts files
paths:
  - src/**/*.ts
---
hello from smoke-conditional
`,
    )

    // 启动 CLI，读 init 消息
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

    child.exited.catch(() => {})

    const slashCommands = initMsg.slash_commands
    if (!Array.isArray(slashCommands)) {
      throw new Error(
        `init 消息中 slash_commands 不是数组: ${JSON.stringify(slashCommands)}`
      )
    }

    const commandNames = new Set(
      slashCommands
        .filter((cmd: unknown) => typeof cmd === 'object' && cmd !== null)
        .map((cmd: unknown) => (cmd as Record<string, unknown>).name as string),
    )

    // 断言1：无 paths 的 skill 出现在 slash_commands 中
    if (!commandNames.has('smoke-unconditional')) {
      throw new Error(
        `smoke-unconditional（无 paths）应出现在 slash_commands 中，但未找到。` +
        `所有命令: ${JSON.stringify([...commandNames])}`
      )
    }

    // 断言2：有 paths 的 conditional skill 初始时不在 slash_commands 中
    if (commandNames.has('smoke-conditional')) {
      throw new Error(
        `smoke-conditional（有 paths frontmatter）不应在初始 slash_commands 中出现，` +
        `但它出现了。说明 conditional skill 分类机制失效。`
      )
    }
  },
}

export default testCase
