// T2 subsystems/skill-shell
// 验证：SKILL.md 中有 !`command` shell 块的 skill 能正确加载，
// 并出现在 system/init 消息的 slash_commands 里（source=loom-skill）。
// shell 块在 getPromptForCommand() 被调用时执行（即被 AI 实际调用时），
// 而非加载时执行，所以 smoke 只验证加载和注册阶段。
//
// 附加验证：通过直接调用 getPromptForCommand 验证 shell 块展开（不走 mock API）。
// 需要 CLI 入口支持，因此用 bun run + --print 触发 skill 调用，
// 通过 mock API 返回 /smoke-shell 调用来验证 shell 展开后的 prompt 内容。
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
  name: 'subsystems/skill-shell',
  async run(ctx: T2Context) {
    // 创建有 shell: bash + !`command` 块的 Loom skill
    // !`echo shell-smoke-ok` 这个 shell 块在 getPromptForCommand 调用时展开
    const skillDir = join(ctx.workspace, '.loom', 'skills', 'smoke-shell')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      `---
name: smoke-shell
description: smoke shell skill with inline shell execution
shell: bash
---
The shell result is: !\`echo shell-smoke-ok\`
`,
    )

    // 启动 CLI，读 init 消息验证 skill 注册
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

    // 断言1：smoke-shell 出现在 slash_commands 中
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
        (cmd as Record<string, unknown>).name === 'smoke-shell',
    )

    if (!found) {
      const names = slashCommands.map(
        (cmd: unknown) =>
          typeof cmd === 'object' && cmd !== null
            ? (cmd as Record<string, unknown>).name
            : cmd,
      )
      throw new Error(
        `slash_commands 中未找到 smoke-shell。当前命令列表: ${JSON.stringify(names)}`
      )
    }

    // 断言2：source 正确为 loom-skill
    const shellCmd = slashCommands.find(
      (cmd: unknown) =>
        typeof cmd === 'object' &&
        cmd !== null &&
        (cmd as Record<string, unknown>).name === 'smoke-shell',
    ) as Record<string, unknown>

    if (shellCmd.source !== 'loom-skill') {
      throw new Error(
        `smoke-shell 的 source 应为 loom-skill，实际为 ${shellCmd.source}`
      )
    }

    // 断言3：直接验证 shell 展开：使用独立 bun 脚本调用 getLoomSkillCommands 和 getPromptForCommand
    // 这验证了 executeShellCommandsInPrompt 的实际执行路径
    const shellVerifyScript = `
import { getLoomSkillCommands } from '${join(ctx.icodeDir, 'src/skills/loadLoomSkills.ts')}';
import { setCwdState } from '${join(ctx.icodeDir, 'src/bootstrap/state.ts')}';
import { randomUUID } from 'crypto';

// 初始化必要的 state
setCwdState('${ctx.workspace}', randomUUID());

const commands = await getLoomSkillCommands('${ctx.workspace}');
const skill = commands.find(c => c.name === 'smoke-shell');
if (!skill) {
  console.error('ERROR: smoke-shell not found in loom skill commands');
  process.exit(1);
}

// 模拟 ToolUseContext（只需 getAppState 用于权限检查）
const fakeCtx = {
  getAppState: () => ({
    toolPermissionContext: {
      alwaysAllowRules: { command: [] },
      mode: 'bypassPermissions',
    },
  }),
  options: {},
  abortSignal: new AbortController().signal,
};

const blocks = await skill.getPromptForCommand('', fakeCtx);
const text = blocks[0]?.text ?? '';
if (!text.includes('shell-smoke-ok')) {
  console.error('ERROR: shell execution did not produce expected output. Got:', text.slice(0, 500));
  process.exit(1);
}
console.log('SHELL_VERIFY_OK');
`

    const verifyScript = join(ctx.workspace, 'verify-shell.ts')
    await writeFile(verifyScript, shellVerifyScript)

    const verifyChild = spawn([
      'bun', 'run', verifyScript,
    ], {
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })

    const verifyOut = await new Response(verifyChild.stdout).text()
    const verifyErr = await new Response(verifyChild.stderr).text()
    await verifyChild.exited

    if (!verifyOut.includes('SHELL_VERIFY_OK')) {
      throw new Error(
        `shell 展开验证失败：!command 块未正确执行。` +
        `stdout=${verifyOut.slice(0, 500)}\nstderr=${verifyErr.slice(0, 500)}`
      )
    }
  },
}

export default testCase
