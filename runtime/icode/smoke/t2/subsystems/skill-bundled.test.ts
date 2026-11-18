// T2 subsystems/skill-bundled
// 验证：icode 内置 bundled skill 能加载，并出现在 system/init 消息的 slash_commands 里。
// 不需要创建任何 skill 文件，直接验证 'remember' / 'verify' / 'debug' 等始终注册的 bundled skill。
import { spawn } from 'bun'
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

// 始终通过 initBundledSkills() 注册（不受 feature flag 或环境变量限制）的 bundled skill
// - debug: 无 isEnabled，无 availability，无 USER_TYPE 判断（只影响 description 文案）
// - simplify: 无任何条件限制
// - batch: 无任何条件限制
// - update-config: 无任何条件限制（来自 registerUpdateConfigSkill）
// 排除：remember（需 isAutoMemoryEnabled()），verify（需 USER_TYPE=ant）
const ALWAYS_BUNDLED_SKILLS = ['debug', 'simplify', 'batch', 'update-config']

const testCase: T2Case = {
  name: 'subsystems/skill-bundled',
  async run(ctx: T2Context) {
    // 直接启动 CLI，无需任何 skill 文件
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
        .filter(
          (cmd: unknown) => typeof cmd === 'object' && cmd !== null,
        )
        .map((cmd: unknown) => (cmd as Record<string, unknown>).name as string),
    )

    // 断言每个期望的 bundled skill 都出现在列表中，且 source 为 bundled
    for (const skillName of ALWAYS_BUNDLED_SKILLS) {
      if (!commandNames.has(skillName)) {
        throw new Error(
          `bundled skill '${skillName}' 未出现在 slash_commands 中。` +
          `所有命令: ${JSON.stringify([...commandNames])}`
        )
      }

      const cmd = slashCommands.find(
        (c: unknown) =>
          typeof c === 'object' &&
          c !== null &&
          (c as Record<string, unknown>).name === skillName,
      ) as Record<string, unknown>

      if (cmd.source !== 'bundled') {
        throw new Error(
          `bundled skill '${skillName}' 的 source 应为 bundled，实际为 ${cmd.source}`
        )
      }
    }
  },
}

export default testCase
