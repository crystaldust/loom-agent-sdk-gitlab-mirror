import { spawn } from 'bun'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const LSP_TARGET = '/tmp/lsp-smoke-target.ts'

const testCase: T2Case = {
  name: 'tools/lsp',
  async run(ctx: T2Context) {
    // 创建 LSP 工具会访问的目标文件（validateInput 检查文件存在性）
    await writeFile(LSP_TARGET, 'export const hello = "world"\n')

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-lsp-symbol',
    ], {
      env: {
        ...process.env,
        ICODE_PROXY_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
        // ENABLE_LSP_TOOL=1 将 LSPTool 加入候选工具列表（tools.ts 的环境变量门禁）
        // SMOKE_LSP=1 让 isLspConnected() 返回 true，使 LSP 工具通过 isEnabled() 检查
        ENABLE_LSP_TOOL: '1',
        SMOKE_LSP: '1',
      },
      cwd: ctx.workspace,
      stdout: 'pipe', stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('lsp-smoke-ok')) {
      throw new Error(`stdout did not include lsp-smoke-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }
  },
}

export default testCase
