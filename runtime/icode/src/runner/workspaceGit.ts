import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { RunnerV1 } from '@loom/host-protocol'
import { stripDaemonIdentity } from '../utils/subprocessEnv.js'

const execFileAsync = promisify(execFile)

function sanitizeKey(value: string, label: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)) {
    throw new Error(`Invalid ${label}: ${value}`)
  }
  return value
}

export function computeFileSha256(filePath: string): string {
  const buf = readFileSync(filePath)
  return createHash('sha256').update(buf).digest('hex')
}

function verifyFileDigest(filePath: string, expectedSha256: string, label: string): void {
  if (!existsSync(filePath)) {
    throw new Error(`${label} file not found: ${filePath}`)
  }
  const actual = computeFileSha256(filePath)
  if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error(
      `${label} sha256 mismatch: expected ${expectedSha256.toLowerCase()}, got ${actual.toLowerCase()}`,
    )
  }
}

interface StagedIdentity {
  path: string
  dev: number
  ino: number
}
interface StagedUpload extends StagedIdentity {
  taskDir: string
  parents: StagedIdentity[]
  size: number
  mtimeMs: number
}

function childPath(root: string, path: string): string | undefined {
  const rel = relative(root, path)
  return rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) ? rel : undefined
}

/** Capture every owned directory and the completed upload before entering any cleanup path. */
function validateStagedUpload(accountDir: string, taskId: string, path: string): StagedUpload {
  if (!isAbsolute(path) || path.includes('\0') || path.split(/[\\/]/).includes('..')) {
    throw new Error(`Invalid Runner staging upload path: ${path}`)
  }
  const accountRoot = realpathSync(accountDir)
  const taskDir = join(accountRoot, 'staging', taskId)
  const rel = childPath(resolve(accountDir, 'staging', taskId), path) ?? childPath(taskDir, path)
  if (!rel) throw new Error(`Upload must belong to this task's Runner staging directory: ${path}`)
  const ownedPath = join(taskDir, rel)
  const parents: StagedIdentity[] = []
  let parent = accountRoot
  for (const part of ['', 'staging', taskId, ...rel.split(sep).slice(0, -1)]) {
    if (part) parent = join(parent, part)
    const stat = lstatSync(parent)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Runner staging upload ancestor is not a real directory: ${parent}`)
    parents.push({ path: parent, dev: stat.dev, ino: stat.ino })
  }
  const stat = lstatSync(ownedPath)
  if (stat.isSymbolicLink() || !stat.isFile() || realpathSync(path) !== ownedPath) {
    throw new Error(`Runner staging upload is not an owned regular file: ${path}`)
  }
  return { path: ownedPath, taskDir, parents, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs }
}

function assertStagedParents(upload: StagedUpload): void {
  for (const parent of upload.parents) {
    const stat = lstatSync(parent.path)
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.dev !== parent.dev || stat.ino !== parent.ino) {
      throw new Error(`Runner staging upload ancestor changed: ${parent.path}`)
    }
  }
}

function assertStagedUpload(upload: StagedUpload): void {
  assertStagedParents(upload)
  const stat = lstatSync(upload.path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== upload.dev || stat.ino !== upload.ino || stat.size !== upload.size || stat.mtimeMs !== upload.mtimeMs) {
    throw new Error(`Runner staging upload changed: ${upload.path}`)
  }
}

async function runGit(
  args: string[],
  opts: { cwd?: string; maxBuffer?: number; indexFile?: string } = {},
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync('git', args, {
    cwd: opts.cwd,
    maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
    env: stripDaemonIdentity({
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
      ...(opts.indexFile ? { GIT_INDEX_FILE: opts.indexFile } : {}),
    }),
  })
  return {
    stdout: String(res.stdout ?? ''),
    stderr: String(res.stderr ?? ''),
  }
}

export class WorkspaceGitManager {
  private readonly reposDir: string
  private readonly worktreesDir: string

  constructor(readonly accountDir: string) {
    this.reposDir = join(accountDir, 'repos')
    this.worktreesDir = join(accountDir, 'worktrees')
    mkdirSync(this.reposDir, { recursive: true, mode: 0o700 })
    mkdirSync(this.worktreesDir, { recursive: true, mode: 0o700 })
  }

  bareRepoPath(repoKey: string): string {
    return join(this.reposDir, `${sanitizeKey(repoKey, 'repoKey')}.git`)
  }

  worktreePath(taskId: string): string {
    return join(this.worktreesDir, sanitizeKey(taskId, 'taskId'))
  }

  async queryCache(
    params: RunnerV1.WorkspaceQueryCacheParams,
  ): Promise<RunnerV1.WorkspaceQueryCacheResult> {
    const barePath = this.bareRepoPath(params.repoKey)
    if (!existsSync(barePath)) {
      return {
        repoExists: false,
        hasBaseCommit: false,
        knownRefs: [],
      }
    }

    let hasBaseCommit = false
    try {
      await runGit(['--git-dir', barePath, 'cat-file', '-e', `${params.baseCommit}^{commit}`])
      hasBaseCommit = true
    } catch {
      hasBaseCommit = false
    }

    let knownRefs: string[] = []
    try {
      const { stdout } = await runGit([
        '--git-dir',
        barePath,
        'for-each-ref',
        '--count=64',
        '--format=%(objectname)',
      ])
      knownRefs = Array.from(
        new Set(
          stdout
            .split('\n')
            .map((s) => s.trim())
            .filter((s) => /^[0-9a-f]{40}$/i.test(s)),
        ),
      )
    } catch {
      knownRefs = []
    }

    return {
      repoExists: true,
      hasBaseCommit,
      knownRefs,
    }
  }

  async prepareWorkspace(
    params: RunnerV1.WorkspacePrepareParams,
  ): Promise<RunnerV1.WorkspacePrepareResult> {
    const taskId = sanitizeKey(params.taskId, 'taskId')
    // Validate the complete set first: a mixed owned/external request must clean up nothing.
    const bundle = params.bundlePath ? validateStagedUpload(this.accountDir, taskId, params.bundlePath) : undefined
    const patch = params.patchPath ? validateStagedUpload(this.accountDir, taskId, params.patchPath) : undefined
    const untracked = params.untrackedTarPath ? validateStagedUpload(this.accountDir, taskId, params.untrackedTarPath) : undefined
    const uploads = [bundle, patch, untracked].flatMap(upload => upload ? [upload] : [])
    try {
      if (bundle && params.bundleSha256) {
        verifyFileDigest(bundle.path, params.bundleSha256, 'bundle')
      }
      if (patch && params.patchSha256) {
        verifyFileDigest(patch.path, params.patchSha256, 'patch')
      }
      if (untracked && params.untrackedTarSha256) {
        verifyFileDigest(untracked.path, params.untrackedTarSha256, 'untrackedTar')
      }

      const barePath = this.bareRepoPath(params.repoKey)
      if (!existsSync(barePath)) {
        mkdirSync(barePath, { recursive: true, mode: 0o700 })
        await runGit(['init', '--bare', barePath])
      }

      if (bundle) {
        assertStagedUpload(bundle)
        await runGit(['--git-dir', barePath, 'bundle', 'unbundle', bundle.path])
      }

      // Confirm baseCommit exists in bare repository
      try {
        await runGit(['--git-dir', barePath, 'cat-file', '-e', `${params.baseCommit}^{commit}`])
      } catch {
        throw new Error(
          `Base commit ${params.baseCommit} is missing in remote cache after bundle import`,
        )
      }

      await runGit([
        '--git-dir',
        barePath,
        'update-ref',
        `refs/loom/base/${sanitizeKey(params.taskId, 'taskId')}`,
        params.baseCommit,
      ])

      const wtPath = this.worktreePath(params.taskId)
      const branchName = `loom/cloud/${sanitizeKey(params.taskId, 'taskId')}`

      if (existsSync(wtPath)) {
        try {
          await runGit(['--git-dir', barePath, 'worktree', 'remove', '--force', wtPath])
        } catch {
          rmSync(wtPath, { recursive: true, force: true })
          await runGit(['--git-dir', barePath, 'worktree', 'prune']).catch(() => {})
        }
      }

      await runGit([
        '--git-dir',
        barePath,
        'worktree',
        'add',
        '-B',
        branchName,
        wtPath,
        params.baseCommit,
      ])

      try {
        if (patch) assertStagedUpload(patch)
        if (patch && patch.size > 0) {
          try {
            await runGit(['apply', '--binary', '--whitespace=nowarn', patch.path], {
              cwd: wtPath,
            })
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            throw new Error(`Failed to apply workspace patch in worktree: ${msg}`)
          }
        }

        if (untracked) assertStagedUpload(untracked)
        if (untracked && untracked.size > 0) {
          await this.extractSafeTar(untracked, wtPath)
        }
      } catch (err) {
        // Fail-closed: clean up partially prepared worktree
        await runGit(['--git-dir', barePath, 'worktree', 'remove', '--force', wtPath]).catch(() => {
          rmSync(wtPath, { recursive: true, force: true })
        })
        throw err
      }

      return {
        taskId: params.taskId,
        worktreePath: wtPath,
        branchName,
        baseCommit: params.baseCommit,
      }
    } finally {
      for (const upload of uploads) {
        try {
          assertStagedUpload(upload)
          unlinkSync(upload.path)
        } catch {
          // A removed, replaced or modified upload no longer belongs to this request.
        }
      }
      const first = uploads[0]
      if (first) {
        try { assertStagedParents(first); rmdirSync(first.taskDir) }
        catch { /* Keep nonempty or replaced staging directories. */ }
      }
    }
  }

  private async extractSafeTar(upload: StagedUpload, targetDir: string): Promise<void> {
    assertStagedUpload(upload)
    const listRes = await execFileAsync('tar', ['-tf', upload.path], {
      maxBuffer: 16 * 1024 * 1024,
    })
    const entries = String(listRes.stdout ?? '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
    for (const entry of entries) {
      if (entry.startsWith('/') || entry.startsWith('\\')) {
        throw new Error(`Unsafe absolute path in untracked tar archive: ${entry}`)
      }
      const segments = entry.split(/[\\/]/)
      if (segments.includes('..')) {
        throw new Error(`Unsafe parent path traversal in untracked tar archive: ${entry}`)
      }
    }
    assertStagedUpload(upload)
    await execFileAsync('tar', ['-xf', upload.path, '-C', targetDir], {
      maxBuffer: 16 * 1024 * 1024,
    })
  }

  async getDiffSummary(
    worktreePath: string,
    taskId: string,
    baseCommit: string,
  ): Promise<RunnerV1.TaskDiffSummaryResult> {
    if (!existsSync(worktreePath)) {
      throw new Error(`Worktree does not exist: ${worktreePath}`)
    }
    const headRes = await runGit(['rev-parse', 'HEAD'], { cwd: worktreePath })
    const headCommit = headRes.stdout.trim()
    const aheadRes = await runGit(['rev-list', '--count', `${baseCommit}..HEAD`], {
      cwd: worktreePath,
    })
    const aheadCount = Number.parseInt(aheadRes.stdout.trim(), 10) || 0
    const statusRes = await runGit(
      ['status', '--porcelain', '--ignore-submodules=all'],
      { cwd: worktreePath },
    )
    const dirtyFilesCount = statusRes.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean).length
    const statRes = await runGit(
      ['diff', '--stat', '--ignore-submodules=all', baseCommit],
      { cwd: worktreePath },
    )
    return {
      taskId,
      baseCommit,
      headCommit,
      aheadCount,
      dirtyFilesCount,
      statText: statRes.stdout.trim(),
    }
  }

  async collectWorkspace(
    taskArtifactDir: string,
    worktreePath: string,
    taskId: string,
    baseCommit: string,
  ): Promise<RunnerV1.TaskCollectResult> {
    if (!existsSync(worktreePath)) {
      throw new Error(`Worktree does not exist: ${worktreePath}`)
    }
    mkdirSync(taskArtifactDir, { recursive: true, mode: 0o700 })
    const rootRes = await runGit(['rev-parse', '--show-toplevel'], { cwd: worktreePath })
    const repoRoot = rootRes.stdout.trim()

    const headRes = await runGit(['rev-parse', 'HEAD'], { cwd: repoRoot })
    const headCommit = headRes.stdout.trim()
    const aheadRes = await runGit(['rev-list', '--count', `${baseCommit}..HEAD`], {
      cwd: repoRoot,
    })
    const aheadCount = Number.parseInt(aheadRes.stdout.trim(), 10) || 0
    const hasNewCommits = aheadCount > 0
    const collectionDir = mkdtempSync(join(taskArtifactDir, 'collect-'))

    let bundlePath: string | undefined
    let bundleSha256: string | undefined
    let bundleBytes: number | undefined

    if (hasNewCommits) {
      const targetBundle = join(collectionDir, 'collect.bundle')
      await runGit(['bundle', 'create', targetBundle, `${baseCommit}..HEAD`], {
        cwd: repoRoot,
      })
      bundlePath = targetBundle
      bundleSha256 = computeFileSha256(targetBundle)
      bundleBytes = statSync(targetBundle).size
    }

    const indexDir = mkdtempSync(join(taskArtifactDir, '.collect-index-'))
    const indexFile = join(indexDir, 'index')
    let patchBuf: Buffer
    let statText: string
    try {
      const indexRes = await runGit(['rev-parse', '--git-path', 'index'], { cwd: repoRoot })
      const originalIndex = resolve(repoRoot, indexRes.stdout.trim())
      if (existsSync(originalIndex)) {
        copyFileSync(originalIndex, indexFile)
      } else {
        await runGit(['read-tree', headCommit], { cwd: repoRoot, indexFile })
      }
      // Add untracked files to an isolated index without changing staged contents or flags.
      await runGit(['add', '-N', '.'], { cwd: repoRoot, indexFile })
      const patchRes = await execFileAsync(
        'git',
        ['diff', '--binary', '--ignore-submodules=all', 'HEAD'],
        {
          cwd: repoRoot,
          encoding: 'buffer',
          maxBuffer: 64 * 1024 * 1024,
          env: stripDaemonIdentity({
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            LC_ALL: 'C',
            GIT_INDEX_FILE: indexFile,
          }),
        },
      )
      patchBuf = Buffer.isBuffer(patchRes.stdout)
        ? patchRes.stdout
        : Buffer.from(String(patchRes.stdout ?? ''), 'utf8')
      const statRes = await runGit(
        ['diff', '--stat', '--ignore-submodules=all', baseCommit],
        { cwd: repoRoot, indexFile },
      )
      statText = statRes.stdout.trim()
    } finally {
      rmSync(indexDir, { recursive: true, force: true })
    }

    let hasDirtyChanges = false
    let patchPath: string | undefined
    let patchSha256: string | undefined
    let patchBytes: number | undefined

    if (patchBuf.byteLength > 0) {
      hasDirtyChanges = true
      const targetPatch = join(collectionDir, 'collect.patch')
      writeFileSync(targetPatch, patchBuf, { mode: 0o600 })
      patchPath = targetPatch
      patchSha256 = createHash('sha256').update(patchBuf).digest('hex')
      patchBytes = patchBuf.byteLength
    }

    return {
      taskId,
      baseCommit,
      headCommit,
      hasNewCommits,
      bundlePath,
      bundleSha256,
      bundleBytes,
      hasDirtyChanges,
      patchPath,
      patchSha256,
      patchBytes,
      statText,
    }
  }

  async removeWorktree(taskId: string, repoKey?: string): Promise<void> {
    const wtPath = this.worktreePath(taskId)
    if (repoKey) {
      const barePath = this.bareRepoPath(repoKey)
      if (existsSync(barePath) && existsSync(wtPath)) {
        try {
          await runGit(['--git-dir', barePath, 'worktree', 'remove', '--force', wtPath])
          return
        } catch {
          // Fall through to rmSync
        }
      }
    }
    if (existsSync(wtPath)) {
      rmSync(wtPath, { recursive: true, force: true })
    }
  }
}
