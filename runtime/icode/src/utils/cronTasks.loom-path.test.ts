import { afterEach, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { buildCronCreatePrompt } from '../tools/ScheduleCronTool/prompt.js'
import { getCronFilePath, readCronTasks, writeCronTasks } from './cronTasks.js'
import { releaseSchedulerLock, tryAcquireSchedulerLock } from './cronTasksLock.js'

ensureBootstrapMacro()

const previousDirname = process.env.LOOM_PROJECT_CONFIG_DIRNAME
const roots: string[] = []
afterEach(() => {
  if (previousDirname === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  else process.env.LOOM_PROJECT_CONFIG_DIRNAME = previousDirname
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('keeps durable tasks, lease, and tool guidance in the isolated project directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-cron-path-'))
  roots.push(root)
  process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
  const task = { id: 'task-1', cron: '* * * * *', prompt: 'ping', createdAt: Date.now() }

  await writeCronTasks([task], root)
  expect(existsSync(join(root, '.loom', 'scheduled_tasks.json'))).toBe(true)
  expect(await readCronTasks(root)).toHaveLength(1)
  expect(await tryAcquireSchedulerLock({ dir: root, lockIdentity: 'test-owner' })).toBe(true)
  expect(existsSync(join(root, '.loom', 'scheduled_tasks.lock'))).toBe(true)
  await releaseSchedulerLock({ dir: root, lockIdentity: 'test-owner' })
  expect(buildCronCreatePrompt(true)).toContain('.loom/scheduled_tasks.json')
  expect(buildCronCreatePrompt(true)).not.toContain('.claude/scheduled_tasks.json')
})

it('retains the legacy cron path for other hosts', () => {
  delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  expect(getCronFilePath('/tmp/project')).toBe(join('/tmp/project', '.loom', 'scheduled_tasks.json'))
  expect(buildCronCreatePrompt(true)).toContain('.claude/scheduled_tasks.json')
})
