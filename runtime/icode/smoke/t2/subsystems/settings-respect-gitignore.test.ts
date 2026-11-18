// T2 subsystems/settings-respect-gitignore
// 验证：`respectGitignore` 配置项能被正确解析，且不影响 CLI 正常启动。
//
// 注意：respectGitignore 主要影响 fileSuggestions（React UI 的 @file 补全），
// 不暴露在 CLI stream-json 输出中，无法通过工具执行结果直接观察。
//
// 降级策略：
//   1. 将 respectGitignore: false 写入 project .claude/settings.json
//   2. 将 respectGitignore: true 写入 user ~/.claude/settings.json（覆盖测试）
//   3. 通过 stream-json + --verbose 读取 system/init 消息验证 CLI 正常初始化
//   4. init 消息出现即说明 settings（含 respectGitignore 配置）schema 验证通过，CLI 无 crash
//
// 此 smoke 主要保证：settings.json 中的 respectGitignore 字段可被 schema 解析
// 且分层加载不 crash。
import { spawn } from 'bun'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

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
        setTimeout(
          () => reject(new Error('timeout reading init message')),
          remaining,
        ),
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
  name: 'subsystems/settings-respect-gitignore',
  async run(ctx: T2Context) {
    // 1. 在 workspace 创建测试文件结构
    await writeFile(join(ctx.workspace, 'visible.txt'), 'visible content\n')
    await writeFile(join(ctx.workspace, 'ignored.txt'), 'ignored content\n')
    await writeFile(join(ctx.workspace, '.gitignore'), 'ignored.txt\n')

    // 2. project settings：设置 respectGitignore: false（明确关闭 gitignore）
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })
    await writeFile(
      join(claudeDir, 'settings.json'),
      JSON.stringify({ respectGitignore: false }, null, 2),
    )

    // 3. user settings：设置 respectGitignore: true（project 应覆盖 user 中 scalar 字段，
    //    但由于是 deep merge，project 后合并，其 false 值会覆盖 user 的 true）
    const fakeHome = join(ctx.workspace, 'fake-home')
    const userClaudeDir = join(fakeHome, '.claude')
    await mkdir(userClaudeDir, { recursive: true })
    await writeFile(
      join(userClaudeDir, 'settings.json'),
      JSON.stringify({ respectGitignore: true }, null, 2),
    )

    // 4. 启动 CLI，通过 stream-json 读取 init 消息验证 CLI 正常初始化
    const child = spawn(
      [
        'bun',
        'run',
        join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
        '--print',
        '--output-format',
        'stream-json',
        '--verbose',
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

    let initMsg: Record<string, unknown>
    try {
      initMsg = await readInitMessage(child.stdout)
    } catch (e) {
      const err = await new Response(child.stderr).text()
      child.kill()
      throw new Error(
        `读取 init 消息失败（含 respectGitignore 配置的 settings 导致 CLI 崩溃）: ${(e as Error).message}\nstderr=${err.slice(0, 500)}`,
      )
    }

    child.exited.catch(() => {})

    // 5. 验证 init 消息存在且类型正确（证明 settings 加载无 crash）
    if (initMsg.type !== 'system' || initMsg.subtype !== 'init') {
      throw new Error(
        `init 消息格式不正确: ${JSON.stringify(initMsg).slice(0, 200)}`,
      )
    }

    // 6. 验证 cwd 正确（确认 CLI 在正确工作目录初始化）
    // 注：macOS 下 /var/folders 是 /private/var/folders 的软链接，用 endsWith 兼容两种形式
    const initCwd = String(initMsg.cwd ?? '')
    const expectedSuffix = ctx.workspace.replace(/^\/private/, '')
    if (!initCwd.endsWith(expectedSuffix) && initCwd !== ctx.workspace) {
      throw new Error(
        `init.cwd 不匹配: 期望 ${ctx.workspace}，实际 ${initMsg.cwd}`,
      )
    }
  },
}

export default testCase
