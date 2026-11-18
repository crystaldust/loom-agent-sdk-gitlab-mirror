// T2 subsystems/hook-notification
// 验证：Notification hook 在 MCP elicitation completion 通知到达时触发，写入 marker 文件。
//
// CLI 行为依据：
//   - resources/icode/src/utils/hooks.ts:3570  executeNotificationHooks
//   - resources/icode/src/cli/print.ts:1359-1380
//     setNotificationHandler(ElicitationCompleteNotificationSchema, ...)
//     收到 notifications/elicitation/complete 时无条件调用 executeNotificationHooks。
//
// 触发路径选型：
//   Notification hook 的所有 sendNotification 入口都在 REPL 路径下（idle prompt、
//   OS notify、inbox poller、OAuth flow），--print 模式不可达。MCP elicitation
//   completion notification 是唯一的 --print 可达入口：不需要真实的 elicitation
//   request，也不需要 SDK control consumer，server 直接 push notification 即可。
//
// 时序约束：
//   notification handler 是在每轮开始时（print.ts:1973 registerElicitationHandlers）
//   注册的；MCP server 必须在 handler 注册之后再 push notification，否则被 SDK
//   静默丢弃（@modelcontextprotocol/sdk/dist/esm/shared/protocol.js:276）。
//   做法：让 mock LBS 让模型调一次 mcp tool，server 在 tools/call handler 里
//   push notification（此时 handler 必已注册），随后再返回 tool result。
//
// fixtures：
//   smoke-hook-notification → 模型先调 mcp__smoke-notify__smoke_noop
//   tool result smoke-notify-noop-ok → 模型回 hook-notification-ok
import { spawn } from 'bun'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/hook-notification',
  async run(ctx: T2Context) {
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })

    const logFile = join(ctx.workspace, 'hook-notification.log')
    // 必须开启 enableAllProjectMcpServers 让 .mcp.json 里的 server 被自动 approve
    // —— HOME=ctx.workspace 时没有缓存的 trust 状态，否则 server 会被跳过。
    const settings = {
      enableAllProjectMcpServers: true,
      hooks: {
        Notification: [
          {
            hooks: [
              {
                type: 'command',
                command: `echo HOOK_NOTIFICATION_FIRED >> "${logFile}"`,
              },
            ],
          },
        ],
      },
    }
    await writeFile(
      join(claudeDir, 'settings.json'),
      JSON.stringify(settings, null, 2),
    )

    // 配置 MCP server，让它周期性发 elicitation completion notification
    const notifyServerPath = join(
      ctx.icodeDir,
      'smoke/mock-mcp/notify-server.ts',
    )
    await writeFile(
      join(ctx.workspace, '.mcp.json'),
      JSON.stringify(
        {
          mcpServers: {
            'smoke-notify': {
              command: 'bun',
              args: ['run', notifyServerPath],
            },
          },
        },
        null,
        2,
      ),
    )

    const env = {
      ...process.env,
      HOME: ctx.workspace,
      ICODE_PROXY_URL: ctx.mockUrl,
      ANTHROPIC_API_KEY: 'smoke-key',
    }

    // 触发词 smoke-hook-notification 命中 hook-notification-mcp-call.json：
    // 模型调 mcp__smoke-notify__smoke_noop → server 在 tools/call handler push
    // notification → CLI handler fire executeNotificationHooks → tool result
    // smoke-notify-noop-ok → hook-notification-final.json 命中 → 最终输出
    // hook-notification-ok。
    const child = spawn(
      [
        'bun',
        'run',
        join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
        '--print',
        '--dangerously-skip-permissions',
        'smoke-hook-notification',
      ],
      {
        env,
        cwd: ctx.workspace,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('hook-notification-ok')) {
      throw new Error(
        `stdout did not include hook-notification-ok. stdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    // hook 命令是 echo（同步），但 notification 是 fire-and-forget；
    // 如果偶发尚未落盘，给 500ms 缓冲再判定。
    if (!existsSync(logFile)) {
      await new Promise(r => setTimeout(r, 500))
    }

    if (!existsSync(logFile)) {
      throw new Error(
        `hook-notification.log not found — Notification hook did not fire.\nstdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`,
      )
    }

    const content = await readFile(logFile, 'utf-8')
    if (!content.includes('HOOK_NOTIFICATION_FIRED')) {
      throw new Error(
        `hook-notification.log exists but missing HOOK_NOTIFICATION_FIRED marker. content=${content}`,
      )
    }
  },
}

export default testCase
