// T2 · 工具/命令矩阵运行器
// 职责：启 mock API → 生成临时工作目录 → 跑每个 .test.ts → 汇总结果
import { spawn } from 'bun'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readdirSync } from 'node:fs'
import { stripDaemonIdentity } from '../../src/utils/subprocessEnv.js'

const MOCK_PORT = Number(process.env.MOCK_API_PORT ?? 18080)
const TIMEOUT_MS = Number(process.env.T2_TIMEOUT_MS ?? 60_000)
const ICODE_DIR = join(import.meta.dir, '..', '..')

async function waitForMock(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${MOCK_PORT}/health`)
      if (r.ok) return
    } catch {}
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('mock api did not start')
}

export type T2Context = {
  mockUrl: string
  workspace: string
  icodeDir: string
}

export type T2Case = {
  name: string
  run(ctx: T2Context): Promise<void>
}

async function loadCases(dir: string): Promise<T2Case[]> {
  const files = readdirSync(dir).filter(f => f.endsWith('.test.ts'))
  const cases: T2Case[] = []
  for (const f of files) {
    const mod = await import(join(dir, f))
    if (!mod.default) throw new Error(`${f} missing default export`)
    cases.push(mod.default as T2Case)
  }
  return cases
}

async function main() {
  const subdirs = (process.argv[2] ?? 'tools,commands,subsystems').split(',')
  const allCases: T2Case[] = []
  for (const sd of subdirs) {
    const dir = join(import.meta.dir, sd)
    try {
      allCases.push(...await loadCases(dir))
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        console.log(`  [skip] ${sd}: directory not found`)
      } else {
        console.log(`  [WARN] ${sd}: load failed: ${(e as Error).message}`)
      }
    }
  }

  // 启 mock server
  const mock = spawn(['bun', 'run', join(ICODE_DIR, 'smoke/mock-api/server.ts')], {
    // 防线 0：smoke 也不例外 —— 从 daemon 环境里跑 smoke 时，mock server 带着 daemon
    // 身份起来，它派生的任何 loom 调用都会进 daemon 分支并卡在 stdin 上。
    env: stripDaemonIdentity({ ...process.env, MOCK_API_PORT: String(MOCK_PORT) }),
    stdout: 'pipe', stderr: 'pipe',
  })

  // 监听 mock 意外退出（正常路径由 mock.kill() 收尾，这里只抓崩溃）
  let mockCrashed = false
  mock.exited.then(async code => {
    if (mockCrashed) return // 已处理
    if (code !== 0 && code !== null) {
      mockCrashed = true
      const stderr = await new Response(mock.stderr).text().catch(() => '')
      console.error(`[runner] mock server exited unexpectedly (code=${code}): ${stderr.slice(0, 500)}`)
    }
  })

  try {
    await waitForMock()
  } catch (e) {
    mock.kill()
    throw e
  }

  let pass = 0, fail = 0
  const failures: string[] = []

  for (const c of allCases) {
    if (mockCrashed) {
      fail++
      failures.push(`${c.name}: mock server crashed, aborting remaining cases`)
      console.log(`  [FAIL] ${c.name}: mock crashed`)
      break
    }
    const workspace = await mkdtemp(join(tmpdir(), 'icode-smoke-'))
    const ctx: T2Context = {
      mockUrl: `http://127.0.0.1:${MOCK_PORT}`,
      workspace,
      icodeDir: ICODE_DIR,
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout ${c.name}`)), TIMEOUT_MS)
      })
      await Promise.race([c.run(ctx), timeoutPromise])
      pass++
      console.log(`  [PASS] ${c.name}`)
    } catch (e) {
      fail++
      failures.push(`${c.name}: ${(e as Error).message}`)
      console.log(`  [FAIL] ${c.name}: ${(e as Error).message}`)
    } finally {
      if (timer) clearTimeout(timer)
      await rm(workspace, { recursive: true, force: true })
    }
  }

  mockCrashed = true // 阻止 mock.exited handler 重复报错
  mock.kill()
  console.log(`=== T2: pass=${pass}, fail=${fail} ===`)
  if (fail > 0) {
    console.log('\nFailures:'); failures.forEach(f => console.log('  - ' + f))
  }
  process.exit(fail)
}

if (import.meta.main) void main()
