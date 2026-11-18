import { afterEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { existsSync, mkdtempSync, rmSync, utimesSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { runWithCwdOverride } from './cwd.js'
import { cleanupStaleAgentWorktrees, createAgentWorktree } from './worktree.js'

ensureBootstrapMacro()

const roots: string[] = []
const previousConfigDirname = process.env.LOOM_PROJECT_CONFIG_DIRNAME

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  if (previousConfigDirname === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  else process.env.LOOM_PROJECT_CONFIG_DIRNAME = previousConfigDirname
})

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'loom-worktree-path-'))
  roots.push(root)
  execFileSync('git', ['init', '-q', '-b', 'main', root])
  execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'initial'])
  return root
}

describe('managed worktree path', () => {
  it('creates LoomX worktrees under .loom/worktrees', async () => {
    const root = repo()
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'

    const created = await runWithCwdOverride(root, () => createAgentWorktree('new'))

    expect(created.worktreePath).toBe(join(root, '.loom', 'worktrees', 'new'))
  })

  it('creates independent same-named worktrees for LoomX and the default mode', async () => {
    const root = repo()
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
    const loom = await runWithCwdOverride(root, () => createAgentWorktree('shared'))

    delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
    const standard = await runWithCwdOverride(root, () => createAgentWorktree('shared'))

    expect(loom.worktreePath).toBe(join(root, '.loom', 'worktrees', 'shared'))
    expect(standard.worktreePath).toBe(join(root, '.loom', 'worktrees', 'shared'))
    expect(loom.worktreeBranch).toBe('loom-worktree-shared')
    expect(standard.worktreeBranch).toBe('worktree-shared')
  })

  it('reuses an existing .claude/worktrees checkout with the same name', async () => {
    const root = repo()
    const oldPath = join(root, '.loom', 'worktrees', 'existing')
    execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'worktree-existing', oldPath])
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'

    const resumed = await runWithCwdOverride(root, () => createAgentWorktree('existing'))

    expect(resumed.worktreePath).toBe(oldPath)
    expect(resumed.worktreeBranch).toBe('worktree-existing')
  })

  it('reports the actual branch of a worktree created in .loom by the earlier version', async () => {
    const root = repo()
    const oldPath = join(root, '.loom', 'worktrees', 'existing')
    execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', 'worktree-existing', oldPath])
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'

    const resumed = await runWithCwdOverride(root, () => createAgentWorktree('existing'))

    expect(resumed.worktreePath).toBe(oldPath)
    expect(resumed.worktreeBranch).toBe('worktree-existing')
  })

  it('cleans stale agent worktrees in both managed directories', async () => {
    const root = repo()
    const remote = mkdtempSync(join(tmpdir(), 'loom-worktree-remote-'))
    roots.push(remote)
    execFileSync('git', ['init', '-q', '--bare', remote])
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', remote])
    execFileSync('git', ['-C', root, 'push', '-q', 'origin', 'main'])
    const slug = 'agent-a1234567'
    const paths = [
      join(root, '.loom', 'worktrees', slug),
      join(root, '.loom', 'worktrees', slug),
    ]
    for (const [index, path] of paths.entries()) {
      const branch = index === 0 ? `loom-worktree-${slug}` : `worktree-${slug}`
      execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', branch, path])
      utimesSync(path, new Date(0), new Date(0))
    }
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'

    const removed = await runWithCwdOverride(root, () => cleanupStaleAgentWorktrees(new Date()))

    expect(removed).toBe(2)
    for (const path of paths) expect(existsSync(path)).toBe(false)
    const branches = execFileSync('git', ['-C', root, 'branch', '--list'], { encoding: 'utf8' })
    expect(branches).not.toContain(`loom-worktree-${slug}`)
    expect(branches).not.toContain(`worktree-${slug}`)
  })

  it('cleans an older .loom worktree without deleting an unrelated new-name branch', async () => {
    const root = repo()
    const remote = mkdtempSync(join(tmpdir(), 'loom-worktree-remote-'))
    roots.push(remote)
    execFileSync('git', ['init', '-q', '--bare', remote])
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', remote])
    execFileSync('git', ['-C', root, 'push', '-q', 'origin', 'main'])
    const slug = 'agent-a7654321'
    const path = join(root, '.loom', 'worktrees', slug)
    const oldBranch = `worktree-${slug}`
    const unrelatedBranch = `loom-worktree-${slug}`
    execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '-b', oldBranch, path])
    execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'unrelated'])
    execFileSync('git', ['-C', root, 'branch', unrelatedBranch])
    const unrelatedHead = execFileSync('git', ['-C', root, 'rev-parse', unrelatedBranch], { encoding: 'utf8' }).trim()
    utimesSync(path, new Date(0), new Date(0))
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'

    const removed = await runWithCwdOverride(root, () => cleanupStaleAgentWorktrees(new Date()))

    expect(removed).toBe(1)
    expect(existsSync(path)).toBe(false)
    const oldBranchListing = execFileSync('git', ['-C', root, 'branch', '--list', oldBranch], { encoding: 'utf8' })
    expect(oldBranchListing.trim()).toBe('')
    expect(execFileSync('git', ['-C', root, 'rev-parse', unrelatedBranch], { encoding: 'utf8' }).trim()).toBe(unrelatedHead)
  })
})
