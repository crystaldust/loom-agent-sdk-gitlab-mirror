// T3 · 端到端真实 API 场景
// 和 T2 的差别：不用 mock，直接打真实 ANTHROPIC_BASE_URL（需要 ANTHROPIC_API_KEY）
// 每个场景描述清楚步骤和预期，便于手工跟读
import { spawn } from 'bun'
import { stripDaemonIdentity } from '../../src/utils/subprocessEnv.js'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Scenario = {
  name: string
  run(workspace: string): Promise<void>
}

const scenarios: Scenario[] = [
  {
    name: 'scenario-1-create-file-and-grep',
    async run(workspace) {
      const child = spawn([
        'bun', 'run', join(import.meta.dir, '..', '..', 'src/bootstrap-entry.ts'),
        '--print',
        '--dangerously-skip-permissions',
        '创建一个名为 smoke.txt 的文件，内容是 hello-t3，然后 grep 查找 hello-t3',
      ], {
        env: stripDaemonIdentity({ ...process.env }), cwd: workspace, stdout: 'pipe', stderr: 'pipe',
      })
      const out = await new Response(child.stdout).text()
      await child.exited
      if (!out.includes('hello-t3')) throw new Error('scenario 1: hello-t3 not in output')
    },
  },
  {
    name: 'scenario-2-todo-and-task',
    async run(workspace) {
      // 真实调用，验证 TodoWrite 和可能的 Task 工具调用
      const child = spawn([
        'bun', 'run', join(import.meta.dir, '..', '..', 'src/bootstrap-entry.ts'),
        '--print', '--dangerously-skip-permissions',
        '用 TodoWrite 创建 3 个任务项：调研、实现、验证',
      ], { env: stripDaemonIdentity({ ...process.env }), cwd: workspace, stdout: 'pipe', stderr: 'pipe' })
      const out = await new Response(child.stdout).text()
      await child.exited
      if (!/todo|任务/i.test(out)) throw new Error('scenario 2: todo keyword not found')
    },
  },
  {
    name: 'scenario-3-skill-load',
    async run(workspace) {
      // 准备一个最小 Loom skill，验证 /skills 能识别
      const skillDir = join(workspace, '.loom/skills/smoke')
      await mkdir(skillDir, { recursive: true })
      await writeFile(join(skillDir, 'SKILL.md'), `---
name: smoke-skill
description: T3 smoke 验证用
---
你好 smoke
`)
      const child = spawn([
        'bun', 'run', join(import.meta.dir, '..', '..', 'src/bootstrap-entry.ts'),
        '--print', '--dangerously-skip-permissions', '列出所有 skill',
      ], { env: stripDaemonIdentity({ ...process.env }), cwd: workspace, stdout: 'pipe', stderr: 'pipe' })
      const out = await new Response(child.stdout).text()
      await child.exited
      if (!out.includes('smoke-skill')) throw new Error('scenario 3: smoke-skill not listed')
    },
  },
]

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY required for T3')
    process.exit(1)
  }
  let pass = 0, fail = 0
  for (const s of scenarios) {
    const ws = await mkdtemp(join(tmpdir(), 'icode-t3-'))
    try {
      await s.run(ws); pass++
      console.log(`  [PASS] ${s.name}`)
    } catch (e) {
      fail++; console.log(`  [FAIL] ${s.name}: ${(e as Error).message}`)
    } finally {
      await rm(ws, { recursive: true, force: true })
    }
  }
  console.log(`=== T3: pass=${pass}, fail=${fail} ===`)
  process.exit(fail)
}

if (import.meta.main) void main()
