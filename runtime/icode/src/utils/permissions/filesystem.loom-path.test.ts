import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { getOriginalCwd, setOriginalCwd } from '../../bootstrap/state.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import { checkPathSafetyForAutoEdit, checkWritePermissionForTool, getClaudeSkillScope } from './filesystem.js'

ensureBootstrapMacro()

const originalCwd = getOriginalCwd()
const originalConfigDir = process.env.LOOM_CONFIG_DIR
const originalProjectDir = process.env.LOOM_PROJECT_CONFIG_DIRNAME
afterEach(() => {
  setOriginalCwd(originalCwd)
  if (originalConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = originalConfigDir
  if (originalProjectDir === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  else process.env.LOOM_PROJECT_CONFIG_DIRNAME = originalProjectDir
})

describe('isolated project configuration edit safety', () => {
  it('requires approval for executable config in .loom directories', () => {
    for (const path of [
      '/tmp/another-project/.loom/settings.json',
      '/tmp/another-project/.loom/agents/reviewer.md',
      '/tmp/another-project/.loom/commands/deploy.md',
      '/tmp/another-project/.loom/skills/deploy/SKILL.md',
    ]) {
      expect(checkPathSafetyForAutoEdit(path, [path]).safe).toBe(false)
    }
  })

  it('keeps source files in managed worktrees editable', () => {
    const source = '/tmp/project/.loom/worktrees/feature/src/index.ts'
    const nestedConfig = '/tmp/project/.loom/worktrees/feature/.loom/settings.json'
    expect(checkPathSafetyForAutoEdit(source, [source]).safe).toBe(true)
    expect(checkPathSafetyForAutoEdit(nestedConfig, [nestedConfig]).safe).toBe(false)
  })

  it('suggests and accepts session-scoped permission for one project skill', () => {
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
    process.env.LOOM_CONFIG_DIR = join(homedir(), '.loom')
    setOriginalCwd('/tmp/project')
    const path = '/tmp/project/.loom/skills/reviewer/SKILL.md'
    expect(getClaudeSkillScope(path)).toEqual({
      skillName: 'reviewer',
      pattern: '/.loom/skills/reviewer/**',
    })
    const userPath = join(homedir(), '.loom', 'skills', 'reviewer', 'SKILL.md')
    expect(getClaudeSkillScope(userPath)?.pattern).toBe('~/.loom/skills/reviewer/**')

    const context = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: { session: ['Edit(/.loom/skills/reviewer/**)'] },
    }
    const tool = { name: 'Edit', getPath: () => path } as any
    expect(checkWritePermissionForTool(tool, {}, context, [path]).behavior).toBe('allow')
  })

  it('scopes a custom config home to that absolute directory', () => {
    process.env.LOOM_CONFIG_DIR = '/tmp/custom-loom-home'
    const path = '/tmp/custom-loom-home/skills/reviewer/SKILL.md'
    expect(getClaudeSkillScope(path)?.pattern).toBe('//tmp/custom-loom-home/skills/reviewer/**')
    const context = {
      ...getEmptyToolPermissionContext(),
      alwaysAllowRules: { session: ['Edit(//tmp/custom-loom-home/skills/reviewer/**)'] },
    }
    const tool = { name: 'Edit', getPath: () => path } as any
    expect(checkWritePermissionForTool(tool, {}, context, [path]).behavior).toBe('allow')
  })

  it('does not let a config-folder session grant follow a symlink into Git metadata', () => {
    const root = mkdtempSync(join(tmpdir(), 'loom-config-permission-'))
    try {
      mkdirSync(join(root, '.git'), { recursive: true })
      writeFileSync(join(root, '.git', 'config'), '[core]\n')
      setOriginalCwd(root)
      for (const dirname of ['.loom', '.loom']) {
        process.env.LOOM_PROJECT_CONFIG_DIRNAME = dirname
        const skillsDir = join(root, dirname, 'skills')
        mkdirSync(skillsDir, { recursive: true })
        const link = join(skillsDir, 'configlink')
        symlinkSync(join(root, '.git', 'config'), link)
        const context = {
          ...getEmptyToolPermissionContext(),
          alwaysAllowRules: { session: [`Edit(/${dirname}/**)`] },
        }
        const tool = { name: 'Edit', getPath: () => link } as any
        expect(checkWritePermissionForTool(tool, {}, context).behavior).toBe('ask')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
