import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { Data, type RunnerV1 } from '@loom/host-protocol'
import { DirectoryRunnerError, runnerErrorMessage } from './directoryErrors.js'
import { stripDaemonIdentity } from '../utils/subprocessEnv.js'

const execFileAsync = promisify(execFile)

export function isWithinCanonicalDirectory(root: string, path: string, platform = process.platform): boolean {
  if (platform === 'win32') {
    const canonicalRoot = root.replaceAll('/', '\\').replace(/\\+$/, '')
    const canonicalPath = path.replaceAll('/', '\\').replace(/\\+$/, '')
    return canonicalPath === canonicalRoot || canonicalPath.startsWith(canonicalRoot + '\\')
  }
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

async function gitStatus(cwd: string, command = 'git'): Promise<RunnerV1.WorkspaceInspectDirectoryResult['git']> {
  const git = async (args: string[]) => {
    const result = await execFileAsync(command, ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      timeout: 2_000,
      maxBuffer: 1024 * 1024,
      env: stripDaemonIdentity({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }),
    })
    return result.stdout.trim()
  }
  try {
    await git(['--version'])
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { kind: 'executable-missing' }
    return { kind: 'probe-failed', reason: runnerErrorMessage(error).slice(0, 500) }
  }
  try {
    const repoRoot = await git(['rev-parse', '--show-toplevel'])
    const headCommit = await git(['rev-parse', '--verify', 'HEAD']).catch(() => null)
    const branch = await git(['symbolic-ref', '--short', 'HEAD']).catch(() => null)
    const statusText = await git(['status', '--short', '--untracked-files=normal'])
    return { kind: 'repository', repoRoot, headCommit, branch, statusText }
  } catch (error) {
    if (runnerErrorMessage(error).includes('not a git repository')) return { kind: 'not-repository' }
    return { kind: 'probe-failed', reason: runnerErrorMessage(error).slice(0, 500) }
  }
}

/** Read-only validation; never creates a directory or changes Git trust/configuration. */
export async function validateDirectory(
  path: string,
  options: { managedRoot: string },
): Promise<RunnerV1.RemoteDirectoryIdentity & { readable: boolean; writable: boolean }> {
  const pathSchema = process.platform === 'win32'
    ? Data.RemoteWindowsPathSchema : Data.LinuxRemoteDirectoryIdentitySchema.shape.remoteCwd
  if (!pathSchema.safeParse(path).success || !isAbsolute(path)) {
    throw new DirectoryRunnerError('directory_invalid', 'Remote directory must be an absolute path')
  }
  let remoteCwd: string
  try {
    if (process.platform === 'win32') {
      const { inspectWindowsDirectory } = await import('./windowsDirectory.js')
      const directory = inspectWindowsDirectory(path)
      const managedRoot = await realpath(options.managedRoot).catch(() => options.managedRoot)
      if (isWithinCanonicalDirectory(managedRoot, directory.remoteCwd)) {
        throw new DirectoryRunnerError('directory_managed', 'Runner-managed directories cannot be used as a workspace')
      }
      return directory
    }
    remoteCwd = await realpath(path)
    if (!(await stat(remoteCwd)).isDirectory()) throw new Error('Path is not a directory')
    const managedRoot = await realpath(options.managedRoot).catch(() => options.managedRoot)
    if (isWithinCanonicalDirectory(managedRoot, remoteCwd)) {
      throw new DirectoryRunnerError('directory_managed', 'Runner-managed directories cannot be used as a workspace')
    }
    await access(remoteCwd, constants.R_OK | constants.X_OK)
  } catch (error) {
    if (error instanceof DirectoryRunnerError) throw error
    throw new DirectoryRunnerError('directory_unavailable', `Remote directory is unavailable: ${path}: ${runnerErrorMessage(error)}`)
  }
  const writable = await access(remoteCwd, constants.W_OK).then(() => true, () => false)
  if (!process.getuid) throw new DirectoryRunnerError('platform_unsupported', 'Remote user identity is unavailable on this platform')
  return {
    remoteCwd,
    uid: process.getuid(),
    readable: true,
    writable,
  }
}

export async function inspectDirectory(
  path: string,
  options: { managedRoot: string; gitCommand?: string },
): Promise<RunnerV1.WorkspaceInspectDirectoryResult> {
  const directory = await validateDirectory(path, options)
  return { ...directory, git: await gitStatus(directory.remoteCwd, options.gitCommand), activeTasks: [] }
}
