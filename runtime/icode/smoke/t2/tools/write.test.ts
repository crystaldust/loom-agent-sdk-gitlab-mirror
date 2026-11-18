import { spawn } from 'bun'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'tools/write',
  async run(ctx: T2Context) {
    // smoke-write.txt 不预先创建，由 Write 工具创建

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-write-file',
    ], {
      env: {
        ...process.env,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
      },
      cwd: ctx.workspace,
      stdout: 'pipe', stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('write-smoke-ok')) {
      throw new Error(`stdout did not include write-smoke-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }

    // 验证文件已被创建且内容正确
    const content = await readFile(join(ctx.workspace, 'smoke-write.txt'), 'utf-8')
    if (!content.includes('write-smoke-ok')) {
      throw new Error(`file content did not include write-smoke-ok. content=${content}`)
    }
  },
}

export default testCase
