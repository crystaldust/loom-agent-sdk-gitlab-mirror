import { spawn } from 'bun'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

// Minimal valid Jupyter notebook with one code cell
const SMOKE_NOTEBOOK = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {
    kernelspec: {
      display_name: 'Python 3',
      language: 'python',
      name: 'python3',
    },
    language_info: {
      name: 'python',
      version: '3.9.0',
    },
  },
  cells: [
    {
      cell_type: 'code',
      id: 'nb-cell-smoke',
      source: 'old_code()',
      metadata: {},
      execution_count: null,
      outputs: [],
    },
  ],
}

const testCase: T2Case = {
  name: 'tools/notebook-edit',
  async run(ctx: T2Context) {
    // 在工作区创建 notebook 文件
    await writeFile(
      join(ctx.workspace, 'smoke.ipynb'),
      JSON.stringify(SMOKE_NOTEBOOK, null, 1),
    )

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-notebook-edit',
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

    if (!out.includes('notebook-smoke-ok')) {
      throw new Error(`stdout did not include notebook-smoke-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }

    // 验证 notebook 内容已被修改
    const raw = await readFile(join(ctx.workspace, 'smoke.ipynb'), 'utf-8')
    const nb = JSON.parse(raw)
    const cell = nb.cells.find((c: { id: string }) => c.id === 'nb-cell-smoke')
    if (!cell || cell.source !== 'new_code()') {
      throw new Error(`notebook cell source was not updated. cell=${JSON.stringify(cell)}`)
    }
  },
}

export default testCase
