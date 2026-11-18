import { afterEach, expect, it } from 'bun:test'
import { homedir } from 'os'
import { join } from 'path'
import { getOriginalCwd, setOriginalCwd } from '../../../bootstrap/state.js'
import { isInClaudeFolder, isInGlobalClaudeFolder } from './permissionOptions.js'

const originalCwd = getOriginalCwd()
const originalProjectDir = process.env.LOOM_PROJECT_CONFIG_DIRNAME
const originalConfigDir = process.env.LOOM_CONFIG_DIR
afterEach(() => {
  setOriginalCwd(originalCwd)
  if (originalProjectDir === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  else process.env.LOOM_PROJECT_CONFIG_DIRNAME = originalProjectDir
  if (originalConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = originalConfigDir
})

it('recognizes isolated project and user config folders for session permission options', () => {
  process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
  process.env.LOOM_CONFIG_DIR = join(homedir(), '.loom')
  setOriginalCwd('/tmp/project')

  expect(isInClaudeFolder('/tmp/project/.loom/skills/reviewer/SKILL.md')).toBe(true)
  expect(isInGlobalClaudeFolder(join(homedir(), '.loom', 'skills', 'reviewer', 'SKILL.md'))).toBe(true)
  expect(isInClaudeFolder('/tmp/project/.loom/settings.json')).toBe(false)
})
