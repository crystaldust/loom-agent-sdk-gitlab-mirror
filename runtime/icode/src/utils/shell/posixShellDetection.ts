import { execFileSync } from 'child_process'
import { constants as fsConstants, accessSync } from 'fs'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { logForDebugging } from '../debug.js'
import { logError } from '../log.js'
import { which } from '../which.js'

export type PosixShellDetectionDeps = {
  env: NodeJS.ProcessEnv
  which(command: string): Promise<string | null>
  isExecutable(shellPath: string): boolean
}

function isExecutable(shellPath: string): boolean {
  try {
    accessSync(shellPath, fsConstants.X_OK)
    return true
  } catch (_err) {
    try {
      execFileSync(shellPath, ['--version'], {
        timeout: 1000,
        stdio: 'ignore',
      })
      return true
    } catch {
      return false
    }
  }
}

export async function findSuitablePosixShell(
  deps: PosixShellDetectionDeps = {
    env: process.env,
    which,
    isExecutable,
  },
): Promise<string> {
  const shellOverride = deps.env.LOOM_SHELL
  if (shellOverride) {
    const isSupported =
      shellOverride.includes('bash') || shellOverride.includes('zsh')
    if (isSupported && deps.isExecutable(shellOverride)) {
      logForDebugging(`Using shell override: ${shellOverride}`)
      return shellOverride
    }

    logForDebugging(
      `LOOM_SHELL="${shellOverride}" is not a valid bash/zsh path, falling back to detection`,
    )
  }

  const envShell = deps.env.SHELL
  const isEnvShellSupported =
    envShell && (envShell.includes('bash') || envShell.includes('zsh'))
  const preferBash = envShell?.includes('bash')
  const [zshPath, bashPath] = await Promise.all([
    deps.which('zsh'),
    deps.which('bash'),
  ])
  const shellPaths = ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']
  const shellOrder = preferBash ? ['bash', 'zsh'] : ['zsh', 'bash']
  const supportedShells = shellOrder.flatMap(shell =>
    shellPaths.map(path => `${path}/${shell}`),
  )

  if (preferBash) {
    if (bashPath) supportedShells.unshift(bashPath)
    if (zshPath) supportedShells.push(zshPath)
  } else {
    if (zshPath) supportedShells.unshift(zshPath)
    if (bashPath) supportedShells.push(bashPath)
  }

  if (isEnvShellSupported && deps.isExecutable(envShell)) {
    supportedShells.unshift(envShell)
  }

  const shellPath = supportedShells.find(shell => deps.isExecutable(shell))
  if (!shellPath) {
    const errorMsg =
      `No suitable shell found. ${LOOM_PRODUCT_NAME} CLI requires a Posix shell environment. ` +
      'Please ensure you have a valid shell installed and the SHELL environment variable set.'
    logError(new Error(errorMsg))
    throw new Error(errorMsg)
  }

  return shellPath
}
