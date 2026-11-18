import { spawn } from 'bun'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'tools/web-fetch-html',
  async run(ctx: T2Context) {
    // 创建 .claude/settings.local.json 跳过 WebFetch 的 domain blocklist preflight
    await mkdir(join(ctx.workspace, '.claude'), { recursive: true })
    await writeFile(
      join(ctx.workspace, '.claude', 'settings.local.json'),
      JSON.stringify({ skipWebFetchPreflight: true }),
    )

    const child = spawn([
      'bun', 'run', join(ctx.icodeDir, 'src/bootstrap-entry.ts'),
      '--print',
      '--dangerously-skip-permissions',
      '--permission-prompt-tool', 'stdio',
      'smoke-fetch-html-page',
    ], {
      env: {
        ...process.env,
        ANTHROPIC_BASE_URL: ctx.mockUrl,
        ANTHROPIC_API_KEY: 'smoke-key',
        // 跳过自签名证书验证（仅 smoke test 专用）
        NODE_TLS_REJECT_UNAUTHORIZED: '0',
      },
      cwd: ctx.workspace,
      stdout: 'pipe', stderr: 'pipe',
    })

    const out = await new Response(child.stdout).text()
    const err = await new Response(child.stderr).text()
    await child.exited

    if (!out.includes('fetch-smoke-ok')) {
      throw new Error(`HTML web-fetch did not reach fetch-smoke-ok (turndown likely failed). stdout=${out.slice(0, 500)} stderr=${err.slice(0, 500)}`)
    }
  },
}

export default testCase
