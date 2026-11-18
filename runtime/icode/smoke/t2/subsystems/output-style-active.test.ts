// T2 subsystems/output-style-active
// 验证：settings.json 配 outputStyle: 'Explanatory' 后，CLI init 消息正确反映：
//   1) 顶层 output_style = 'Explanatory'
//   2) output_styles 数组包含 Explanatory 项（active 状态由顶层 output_style 派生，item 上不再重复 isActive）
//   3) default 项有显式 description，避免下游靠 name==='default' 兜底
import { spawn } from 'bun'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/output-style-active',
  async run(ctx: T2Context) {
    const claudeDir = join(ctx.workspace, '.claude')
    await mkdir(claudeDir, { recursive: true })
    await writeFile(
      join(claudeDir, 'settings.json'),
      JSON.stringify({ outputStyle: 'Explanatory' }, null, 2),
    )

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--output-format=stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      'hello-smoke',
    ], {
      env: {
        ...process.env,
        HOME: ctx.workspace,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    const lines = out.split('\n').filter(l => l.trim().startsWith('{'))
    const initLine = lines.find(l => {
      try {
        const obj = JSON.parse(l)
        return obj.type === 'system' && obj.subtype === 'init'
      } catch { return false }
    })
    if (!initLine) {
      throw new Error(`没找到 init 行。stdout=${out.slice(0, 800)}\nstderr=${err.slice(0, 500)}`)
    }
    const init = JSON.parse(initLine) as {
      output_style?: string
      output_styles?: Array<{ name: string; description?: string }>
    }
    if (init.output_style !== 'Explanatory') {
      throw new Error(`output_style 字段不是 Explanatory: 实际 ${init.output_style}`)
    }
    if (!Array.isArray(init.output_styles)) {
      throw new Error(`output_styles 不是数组: ${JSON.stringify(init.output_styles)}`)
    }
    const explanatory = init.output_styles.find(s => s.name === 'Explanatory')
    if (!explanatory) {
      throw new Error(`output_styles 里没找到 Explanatory: ${JSON.stringify(init.output_styles)}`)
    }
    const def = init.output_styles.find(s => s.name === 'default')
    if (!def || !def.description) {
      throw new Error(`default 项缺少 description: ${JSON.stringify(def)}`)
    }
  },
}

export default testCase
