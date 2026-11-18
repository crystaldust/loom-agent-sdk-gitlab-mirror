import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { WorkspaceGitManager, computeFileSha256 } from '../workspaceGit.js'

describe('WorkspaceGitManager collection', () => {
  let root: string
  let worktreePath: string
  let baseCommit: string
  let manager: WorkspaceGitManager

  function git(args: string[], cwd = worktreePath): string {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'loom-runner-collect-'))
    const repo = join(root, 'repo')
    mkdirSync(repo)
    git(['init', '-b', 'main'], repo)
    git(['config', 'user.email', 'runner-test@example.com'], repo)
    git(['config', 'user.name', 'Runner Test'], repo)
    writeFileSync(join(repo, 'tracked.txt'), 'base\n')
    writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n')
    git(['add', '.'], repo)
    git(['commit', '-m', 'base'], repo)
    baseCommit = git(['rev-parse', 'HEAD'], repo)
    worktreePath = join(root, 'worktree')
    git(['worktree', 'add', '--detach', worktreePath, baseCommit], repo)
    manager = new WorkspaceGitManager(join(root, 'account'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it.each([false, true])('preserves staged contents and intent-to-add entries with split index=%s', async (splitIndex) => {
    writeFileSync(join(worktreePath, 'tracked.txt'), 'staged\n')
    git(['add', 'tracked.txt'])
    writeFileSync(join(worktreePath, 'tracked.txt'), 'working\n')
    writeFileSync(join(worktreePath, 'intent.txt'), 'intent to add\n')
    git(['add', '-N', 'intent.txt'])
    writeFileSync(join(worktreePath, 'untracked.txt'), 'new untracked\n')
    writeFileSync(join(worktreePath, 'ignored.txt'), 'explicitly staged ignored file\n')
    git(['add', '-f', 'ignored.txt'])
    if (splitIndex) git(['update-index', '--split-index'])
    const indexPath = resolve(worktreePath, git(['rev-parse', '--git-path', 'index']))
    const indexBefore = readFileSync(indexPath)

    const result = await manager.collectWorkspace(
      join(root, 'artifacts'), worktreePath, 'task-1', baseCommit,
    )

    expect(readFileSync(indexPath)).toEqual(indexBefore)
    expect(git(['show', ':tracked.txt'])).toBe('staged')
    expect(result.patchPath).toBeDefined()
    const patch = readFileSync(result.patchPath!, 'utf8')
    expect(patch).toContain('+working\n')
    expect(patch).toContain('+intent to add\n')
    expect(patch).toContain('+new untracked\n')
    expect(patch).toContain('+explicitly staged ignored file\n')
    expect(readdirSync(join(root, 'artifacts')).some((name) => name.startsWith('.collect-index-'))).toBe(false)
  })

  it('does not create a real index when the worktree has no index file', async () => {
    const indexPath = resolve(worktreePath, git(['rev-parse', '--git-path', 'index']))
    rmSync(indexPath)
    writeFileSync(join(worktreePath, 'tracked.txt'), 'working without an index\n')

    const result = await manager.collectWorkspace(
      join(root, 'artifacts'), worktreePath, 'task-1', baseCommit,
    )

    expect(existsSync(indexPath)).toBe(false)
    expect(result.patchPath).toBeDefined()
    expect(readFileSync(result.patchPath!, 'utf8')).toContain('+working without an index\n')
  })

  it('collects the entire repository root when the task runs in a project subdirectory', async () => {
    mkdirSync(join(worktreePath, 'sub'))
    mkdirSync(join(worktreePath, 'sibling'))
    writeFileSync(join(worktreePath, 'root-new.txt'), 'new root file\n')
    writeFileSync(join(worktreePath, 'sub', 'child-new.txt'), 'new child file\n')
    writeFileSync(join(worktreePath, 'sibling', 'new.txt'), 'new sibling file\n')
    writeFileSync(join(worktreePath, 'tracked.txt'), 'staged root\n')
    git(['add', 'tracked.txt'])
    writeFileSync(join(worktreePath, 'tracked.txt'), 'working root\n')
    const indexPath = resolve(worktreePath, git(['rev-parse', '--git-path', 'index']))
    const indexBefore = readFileSync(indexPath)

    const result = await manager.collectWorkspace(
      join(root, 'artifacts'), join(worktreePath, 'sub'), 'task-subdir', baseCommit,
    )

    expect(readFileSync(indexPath)).toEqual(indexBefore)
    expect(git(['show', ':tracked.txt'])).toBe('staged root')
    const patch = readFileSync(result.patchPath!, 'utf8')
    expect(patch).toContain('+new root file\n')
    expect(patch).toContain('+new child file\n')
    expect(patch).toContain('+new sibling file\n')
    const recovered = join(root, 'recovered')
    git(['clone', join(root, 'repo'), recovered])
    git(['apply', result.patchPath!], recovered)
    expect(readFileSync(join(recovered, 'root-new.txt'), 'utf8')).toBe('new root file\n')
    expect(readFileSync(join(recovered, 'sub', 'child-new.txt'), 'utf8')).toBe('new child file\n')
    expect(readFileSync(join(recovered, 'sibling', 'new.txt'), 'utf8')).toBe('new sibling file\n')
    expect(readFileSync(join(recovered, 'tracked.txt'), 'utf8')).toBe('working root\n')
    expect(readdirSync(join(root, 'artifacts')).some((name) => name.startsWith('.collect-index-'))).toBe(false)
  })

  it('keeps earlier patch and bundle artifacts unchanged after a later collection', async () => {
    writeFileSync(join(worktreePath, 'tracked.txt'), 'first commit\n')
    git(['add', 'tracked.txt'])
    git(['commit', '-m', 'first result'])
    writeFileSync(join(worktreePath, 'tracked.txt'), 'first dirty result\n')
    const first = await manager.collectWorkspace(
      join(root, 'artifacts'), worktreePath, 'task-1', baseCommit,
    )
    expect(first.patchPath).toBeDefined()
    expect(first.bundlePath).toBeDefined()
    const firstPatch = readFileSync(first.patchPath!)
    const firstBundle = readFileSync(first.bundlePath!)

    git(['add', 'tracked.txt'])
    git(['commit', '-m', 'second result'])
    writeFileSync(join(worktreePath, 'tracked.txt'), 'second dirty result\n')
    const second = await manager.collectWorkspace(
      join(root, 'artifacts'), worktreePath, 'task-1', baseCommit,
    )

    expect(second.patchPath).not.toBe(first.patchPath)
    expect(second.bundlePath).not.toBe(first.bundlePath)
    expect(readFileSync(first.patchPath!)).toEqual(firstPatch)
    expect(readFileSync(first.bundlePath!)).toEqual(firstBundle)
    expect(computeFileSha256(first.patchPath!)).toBe(first.patchSha256)
    expect(computeFileSha256(first.bundlePath!)).toBe(first.bundleSha256)
    expect(computeFileSha256(second.patchPath!)).toBe(second.patchSha256)
    expect(computeFileSha256(second.bundlePath!)).toBe(second.bundleSha256)
  })
})

describe('WorkspaceGitManager upload ownership', () => {
  let root: string
  let accountDir: string
  let taskDir: string
  let outside: string
  let manager: WorkspaceGitManager
  const taskId = 'task-owned'

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-runner-upload-')))
    accountDir = join(root, 'account')
    taskDir = join(accountDir, 'staging', taskId)
    outside = join(root, 'user-project')
    mkdirSync(taskDir, { recursive: true })
    mkdirSync(outside)
    manager = new WorkspaceGitManager(accountDir)
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  function input(bundlePath: string, patchPath?: string) {
    return {
      requestId: 'prepare-owned', taskId, repoKey: 'repo-owned', baseCommit: '1'.repeat(40),
      bundlePath, bundleSha256: '0'.repeat(64),
      ...(patchPath ? { patchPath, patchSha256: '0'.repeat(64) } : {}),
    }
  }

  it.each(['external', 'sibling-prefix', 'other-task', 'traversal'])('rejects %s upload paths without deleting caller files', async (kind) => {
    const parent = kind === 'external' ? outside : kind === 'sibling-prefix' ? join(accountDir, 'staging-backup', taskId) : join(accountDir, 'staging', 'other-task')
    mkdirSync(parent, { recursive: true })
    const original = join(parent, 'repo.bundle')
    writeFileSync(original, 'original user bundle')
    const path = kind === 'traversal' ? `${taskDir}/../other-task/repo.bundle` : original
    await expect(manager.prepareWorkspace(input(path))).rejects.toThrow(/staging|owned|upload/i)
    expect(readFileSync(original, 'utf8')).toBe('original user bundle')
  })

  it('validates the entire upload set before any cleanup begins', async () => {
    const owned = join(taskDir, 'repo.bundle')
    const external = join(outside, 'working.patch')
    writeFileSync(owned, 'owned upload')
    writeFileSync(external, 'external user patch')
    await expect(manager.prepareWorkspace(input(owned, external))).rejects.toThrow(/staging|owned|upload/i)
    expect(readFileSync(owned, 'utf8')).toBe('owned upload')
    expect(readFileSync(external, 'utf8')).toBe('external user patch')
  })

  it.each(['staging', 'task', 'nested', 'file'])('rejects an escaping %s symlink and preserves the destination', async (kind) => {
    const original = join(outside, 'repo.bundle')
    writeFileSync(original, 'external bundle')
    let path: string
    if (kind === 'file') {
      path = join(taskDir, 'repo.bundle')
      symlinkSync(original, path)
    } else if (kind === 'nested') {
      symlinkSync(outside, join(taskDir, 'nested'))
      path = join(taskDir, 'nested', 'repo.bundle')
    } else if (kind === 'task') {
      rmdirSync(taskDir)
      symlinkSync(outside, taskDir)
      path = join(taskDir, 'repo.bundle')
    } else {
      rmdirSync(taskDir)
      rmdirSync(join(accountDir, 'staging'))
      mkdirSync(join(outside, taskId))
      writeFileSync(join(outside, taskId, 'repo.bundle'), 'external task bundle')
      symlinkSync(outside, join(accountDir, 'staging'))
      path = join(taskDir, 'repo.bundle')
    }
    await expect(manager.prepareWorkspace(input(path))).rejects.toThrow(/staging|owned|upload/i)
    expect(readFileSync(original, 'utf8')).toBe('external bundle')
    if (kind === 'staging') expect(readFileSync(join(outside, taskId, 'repo.bundle'), 'utf8')).toBe('external task bundle')
    if (kind === 'file') expect(lstatSync(path).isSymbolicLink()).toBe(true)
  })

  it('cleans only the confirmed upload after digest failure and preserves concurrent siblings', async () => {
    const owned = join(taskDir, 'repo.bundle')
    const sibling = join(taskDir, 'other-upload.patch')
    writeFileSync(owned, 'bad digest upload')
    writeFileSync(sibling, 'concurrent upload')
    await expect(manager.prepareWorkspace(input(owned))).rejects.toThrow('sha256 mismatch')
    expect(existsSync(owned)).toBe(false)
    expect(readFileSync(sibling, 'utf8')).toBe('concurrent upload')
  })

  it('does not follow a staging ancestor replaced while Git is running', async () => {
    const owned = join(taskDir, 'repo.bundle')
    const external = join(outside, 'repo.bundle')
    writeFileSync(owned, 'original upload')
    writeFileSync(external, 'external user bundle')
    const params = { ...input(owned), bundleSha256: computeFileSha256(owned) }
    const pending = manager.prepareWorkspace(params)
    const moved = `${taskDir}-saved`
    renameSync(taskDir, moved)
    symlinkSync(outside, taskDir)
    await expect(pending).rejects.toThrow(/staging|changed|upload/i)
    expect(readFileSync(external, 'utf8')).toBe('external user bundle')
    expect(readFileSync(join(moved, 'repo.bundle'), 'utf8')).toBe('original upload')
    expect(lstatSync(taskDir).isSymbolicLink()).toBe(true)
  })

  it.each(['symlink', 'regular-file'])('preserves a %s replacement of the uploaded file during Git execution', async (kind) => {
    const owned = join(taskDir, 'repo.bundle')
    const external = join(outside, 'repo.bundle')
    writeFileSync(owned, 'original upload')
    writeFileSync(external, 'external user bundle')
    const pending = manager.prepareWorkspace({ ...input(owned), bundleSha256: computeFileSha256(owned) })
    renameSync(owned, `${owned}.saved`)
    if (kind === 'symlink') symlinkSync(external, owned)
    else writeFileSync(owned, 'concurrent replacement')
    await expect(pending).rejects.toThrow(/staging|changed|upload/i)
    expect(readFileSync(external, 'utf8')).toBe('external user bundle')
    expect(readFileSync(`${owned}.saved`, 'utf8')).toBe('original upload')
    if (kind === 'symlink') expect(lstatSync(owned).isSymbolicLink()).toBe(true)
    else expect(readFileSync(owned, 'utf8')).toBe('concurrent replacement')
  })

  it('rejects directories as uploads before trying to read their contents', async () => {
    const directory = join(taskDir, 'not-a-file')
    mkdirSync(directory)
    await expect(manager.prepareWorkspace(input(directory))).rejects.toThrow('regular file')
    expect(lstatSync(directory).isDirectory()).toBe(true)
  })
})
