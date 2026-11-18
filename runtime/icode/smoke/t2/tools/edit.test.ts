import { spawn } from 'bun'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'tools/edit',
  async run(ctx: T2Context) {
    // 在工作区创建要编辑的目标文件
    await writeFile(join(ctx.workspace, 'smoke-edit.txt'), 'old-value\n')

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-edit-file',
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

    if (!out.includes('edit-smoke-ok')) {
      throw new Error(`stdout did not include edit-smoke-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }

    // 验证文件内容已被修改
    const content = await readFile(join(ctx.workspace, 'smoke-edit.txt'), 'utf-8')
    if (!content.includes('new-value-smoke-ok')) {
      throw new Error(`file content did not include new-value-smoke-ok. content=${content}`)
    }
  },
}

export default testCase
