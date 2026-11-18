import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const icodeDir = fileURLToPath(new URL('../../../../', import.meta.url))
const script = `
  const { enableConfigs } = await import('./src/utils/config.ts');
  const { applySafeConfigEnvironmentVariables, applyConfigEnvironmentVariables } = await import('./src/utils/managedEnv.ts');
  const { wrapFetchWithLlmTunnel } = await import('./src/services/llmTunnel/tunnelFetch.ts');
  enableConfigs();
  applySafeConfigEnvironmentVariables();
  applyConfigEnvironmentVariables();
  let httpCalls = 0;
  const response = await wrapFetchWithLlmTunnel(async () => { httpCalls++; return new Response('legacy'); }, () => null)(
    'https://loom.example/worker/api/cline/openai_compatible/v1/messages',
    { method: 'POST', body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }) }
  );
  console.log(JSON.stringify({ status: response.status, httpCalls,
    required: process.env.LOOM_LLM_TUNNEL_REQUIRED,
    fallback: process.env.LOOM_LLM_TUNNEL_FALLBACK,
    disabled: process.env.LOOM_LLM_TUNNEL_DISABLE }));
`

describe('settings.env 不能覆盖宿主 ACP 策略', () => {
  test.each([[true, true], [false, true], [false, false]])('hostManaged=%s required=%s 的真实配置加载', async (hostManaged, required) => {
    const root = mkdtempSync(join(tmpdir(), 'loom-tunnel-settings-'))
    try {
      writeFileSync(join(root, 'settings.json'), JSON.stringify({ env: {
        LOOM_PROVIDER_MANAGED_BY_HOST: '0',
        LOOM_LLM_TUNNEL_REQUIRED: '0',
        LOOM_LLM_TUNNEL_FALLBACK: '1',
        LOOM_LLM_TUNNEL_DISABLE: '1',
      } }))
      const child = Bun.spawn([process.execPath, '-e', script], {
        cwd: icodeDir,
        env: { ...process.env, LOOM_CONFIG_DIR: root,
          LOOM_PROVIDER_MANAGED_BY_HOST: hostManaged ? '1' : '0',
          LOOM_LLM_TUNNEL_REQUIRED: required ? '1' : '0', LOOM_LLM_TUNNEL_FALLBACK: '0',
          LOOM_LLM_TUNNEL_DISABLE: '', LOOM_LLM_TUNNEL_ENDPOINT: '',
          LOOM_REQUIRE_AUTO_MODEL_ROUTING: '', LOOM_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        },
        stdout: 'pipe', stderr: 'pipe',
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ])
      expect(code, stderr).toBe(0)
      const result = JSON.parse(stdout.trim().split('\n').at(-1) ?? '')
      expect(result).toEqual(required
        ? { status: 400, httpCalls: 0, required: '1', fallback: '0', disabled: '' }
        : { status: 200, httpCalls: 1, required: '0', fallback: '1', disabled: '1' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
