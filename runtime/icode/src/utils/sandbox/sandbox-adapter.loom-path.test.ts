import { afterEach, expect, it } from 'bun:test'
import { resolve } from 'path'
import {
  getCwdState,
  getOriginalCwd,
  setCwdState,
  setOriginalCwd,
} from '../../bootstrap/state.js'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { convertToSandboxRuntimeConfig } from './sandbox-adapter.js'

ensureBootstrapMacro()

const originalCwd = getOriginalCwd()
const cwdState = getCwdState()
const originalDirname = process.env.LOOM_PROJECT_CONFIG_DIRNAME
const originalConfigHome = process.env.LOOM_CONFIG_DIR

afterEach(() => {
  setOriginalCwd(originalCwd)
  setCwdState(cwdState)
  if (originalDirname === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  else process.env.LOOM_PROJECT_CONFIG_DIRNAME = originalDirname
  if (originalConfigHome === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = originalConfigHome
})

it('protects isolated config paths in original and switched projects without blocking managed worktrees', () => {
  process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
  process.env.LOOM_CONFIG_DIR = '/tmp/loom-user-home'
  setOriginalCwd('/tmp/loom-original')
  setCwdState('/tmp/loom-switched')

  const deny = convertToSandboxRuntimeConfig({}).filesystem?.denyWrite ?? []

  for (const root of ['/tmp/loom-original', '/tmp/loom-switched']) {
    for (const relative of [
      '.loom/settings.json',
      '.loom/settings.local.json',
      '.loom/skills',
      '.loom/agents',
      '.loom/commands',
      '.loom/rules',
      '.loom/hooks',
      '.loom/plugins',
      '.loom/agent-memory',
      '.loom/agent-memory-local',
      '.loom/agent-memory-snapshots',
      '.loom/scheduled_tasks.json',
      '.loom/scheduled_tasks.lock',
    ]) {
      expect(deny).toContain(resolve(root, relative))
    }
    expect(deny).not.toContain(resolve(root, '.loom/worktrees'))
    expect(deny).not.toContain(resolve(root, '.loom'))
  }
  for (const name of ['skills', 'agents', 'commands', 'rules', 'hooks', 'plugins', 'agent-memory']) {
    expect(deny).toContain(resolve('/tmp/loom-user-home', name))
  }
})
