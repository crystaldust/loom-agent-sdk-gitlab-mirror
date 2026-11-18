import { spawn } from 'bun'
import { writeFile, mkdtemp, rm, chmod, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { T2Case, T2Context } from '../runner.ts'

// Glob/Grep 工具依赖 ripgrep，在 icode 源码模式下 node_modules 里的 rg 没有执行位
// 在临时目录创建可执行的 rg wrapper 并注入 PATH
async function prepareRgBin(icodeDir: string): Promise<string> {
  const platformKey = `${process.arch}-${process.platform}`
  const srcRg = join(icodeDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'vendor', 'ripgrep', platformKey, 'rg')
  const tmpBin = await mkdtemp(join(tmpdir(), 'smoke-rg-'))
  const destRg = join(tmpBin, 'rg')
  await copyFile(srcRg, destRg)
  await chmod(destRg, 0o755)
  return tmpBin
}

const testCase: T2Case = {
  name: 'tools/glob',
  async run(ctx: T2Context) {
    // 在工作区创建 Glob 工具需要匹配的文件
    await writeFile(join(ctx.workspace, 'glob-a.txt'), 'glob test file a\n')
    await writeFile(join(ctx.workspace, 'glob-b.ts'), 'glob test file b\n')

    const rgBinDir = await prepareRgBin(ctx.icodeDir)
    try {
      const child = spawn([
        'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
        '--print',
        '--dangerously-skip-permissions',
        '--permission-prompt-tool', 'stdio',
        'smoke-glob-files',
      ], {
        env: {
          ...process.env,
          PATH: `${rgBinDir}:${process.env.PATH ?? ''}`,
          USE_BUILTIN_RIPGREP: '0',
          ICODE_PROXY_URL: ctx.mockUrl,
          ANTHROPIC_API_KEY: 'smoke-key',
        },
        cwd: ctx.workspace,
        stdout: 'pipe', stderr: 'pipe',
      })

      const out = await new Response(child.stdout).text()
      const err = await new Response(child.stderr).text()
      await child.exited

      if (!out.includes('glob-smoke-ok')) {
        throw new Error(`stdout did not include glob-smoke-ok. stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
      }
    } finally {
      await rm(rgBinDir, { recursive: true, force: true })
    }
  },
}

export default testCase
