// T2 subsystems/subagent-routing
// 验证：Task 工具启动 subagent 后，subagent 的 assistant/user stream 消息
// 携带正确的 parent_tool_use_id（= 主 agent 的 Task tool_use.id）。
// 这是 loom-vscode 扩展层折叠 subagent 消息的关键字段。
//
// 与 tools/task-agent 的区别：
//   task-agent 验证 Task 工具能运行并返回 "task-smoke-ok"（--print 文本模式）
//   本测试验证 --output-format stream-json 输出的 subagent 消息带正确的路由字段
import { spawn } from 'bun'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/subagent-routing',
  async run(ctx: T2Context) {
    // 用 --output-format stream-json --verbose，每行一个 JSON event
    // 这正是 loom-vscode 扩展层（cliManager.ts）接收 CLI 输出的模式
    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--output-format', 'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-subagent-routing',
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

    const decoder = new TextDecoder()
    const reader = child.stdout.getReader()
    let lineBuffer = ''
    let allOut = ''

    // 收集所有 JSON 行
    const allMessages: Array<Record<string, unknown>> = []

    while (true) {
      const { value, done } = await reader.read()
      if (value) {
        const chunk = decoder.decode(value, { stream: !done })
        allOut += chunk
        lineBuffer += chunk

        const lines = lineBuffer.split('\n')
        lineBuffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const msg = JSON.parse(line) as Record<string, unknown>
            allMessages.push(msg)
          } catch {
            // 非 JSON 行（例如 debug 输出），跳过
          }
        }
      }
      if (done) break
    }

    const err = await new Response(child.stderr).text()
    await child.exited

    // 1. 找主 agent 的 Task tool_use：assistant 消息中含 tool_use id
    //    格式：{ type: 'assistant', message: { content: [{ type: 'tool_use', id, name }] } }
    let taskToolUseId: string | undefined
    for (const msg of allMessages) {
      if (msg.type !== 'assistant') continue
      // parent_tool_use_id 为 null 时是主 agent 消息
      if (msg.parent_tool_use_id != null) continue
      const message = msg.message as Record<string, unknown> | undefined
      const content = message?.content
      if (!Array.isArray(content)) continue
      for (const block of content) {
        if (
          block &&
          typeof block === 'object' &&
          (block as Record<string, unknown>).type === 'tool_use' &&
          (
            (block as Record<string, unknown>).name === 'Task' ||
            (block as Record<string, unknown>).name === 'Agent'
          )
        ) {
          taskToolUseId = (block as Record<string, unknown>).id as string
          break
        }
      }
      if (taskToolUseId) break
    }

    if (!taskToolUseId) {
      throw new Error(
        `未找到主 agent 的 Task tool_use 消息。` +
        `allMessages.length=${allMessages.length}\n` +
        `stdout=${allOut.slice(0, 1000)}\nstderr=${err.slice(0, 500)}`
      )
    }

    // 2. 找带 parent_tool_use_id 的 subagent 消息（assistant 或 user）
    //    这些消息由 queryHelpers.normalizeMessage() 的 agent_progress 分支生成
    const subagentMessages = allMessages.filter(
      msg =>
        (msg.type === 'assistant' || msg.type === 'user') &&
        typeof msg.parent_tool_use_id === 'string' &&
        msg.parent_tool_use_id.length > 0
    )

    if (subagentMessages.length === 0) {
      throw new Error(
        `未找到任何带 parent_tool_use_id 的 subagent 消息。` +
        `Task tool_use_id=${taskToolUseId}\n` +
        `allMessages 类型分布: ${
          Object.entries(
            allMessages.reduce((acc: Record<string, number>, m) => {
              const t = String(m.type ?? 'unknown')
              acc[t] = (acc[t] ?? 0) + 1
              return acc
            }, {})
          ).map(([k, v]) => `${k}:${v}`).join(', ')
        }\nstderr=${err.slice(0, 500)}`
      )
    }

    // 3. 断言所有 subagent 消息的 parent_tool_use_id 指向 Task tool_use_id
    //    （或其子 agent 链路中的某个 id，但本 smoke 只有单层 subagent）
    for (const msg of subagentMessages) {
      const parentId = msg.parent_tool_use_id as string
      if (parentId !== taskToolUseId) {
        throw new Error(
          `subagent 消息的 parent_tool_use_id="${parentId}" 不等于预期的 Task id="${taskToolUseId}"。` +
          `msg.type=${msg.type}`
        )
      }
    }

    // 4. 验证主 agent 最终输出包含 routing-smoke-ok（说明完整流程走通）
    if (!allOut.includes('routing-smoke-ok')) {
      throw new Error(
        `stdout 未包含 routing-smoke-ok，Task 工具流程未正常完成。` +
        `stdout=${allOut.slice(0, 1000)}\nstderr=${err.slice(0, 500)}`
      )
    }
  },
}

export default testCase
