import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AgentSdkError } from './errors.js'

declare const __LOOM_SDK_DIRNAME__: string | undefined

function getModuleDir(): string {
  if (typeof __LOOM_SDK_DIRNAME__ === 'string' && __LOOM_SDK_DIRNAME__.length > 0) {
    return __LOOM_SDK_DIRNAME__
  }
  try {
    return dirname(fileURLToPath(import.meta.url))
  } catch (err) {
    throw new AgentSdkError('runtime_unavailable', 'Cannot locate the SDK package after bundling. Keep @loom/agent-sdk external in the main-process bundle.', err)
  }
}

export function resolveDefaultPackageRoot(): string {
  const moduleDir = getModuleDir()
  return basename(moduleDir) === 'src' ? resolve(moduleDir, '..') : resolve(moduleDir, '..', '..')
}

export function validateExecutableFile(filePath: string, label: string): string {
  const abs = resolve(resolveAsarUnpackedPath(filePath))
  try {
    const st = statSync(abs)
    if (!st.isFile()) {
      throw new AgentSdkError('runtime_unavailable', `${label} is not a file: ${abs}`)
    }
    accessSync(abs, constants.X_OK)
    return abs
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    throw new AgentSdkError('runtime_unavailable', `${label} is missing or not executable: ${abs}`, err)
  }
}

export function resolveAsarUnpackedPath(candidatePath: string): string {
  return candidatePath.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked')
}

export function resolveRuntimePath(
  explicitRuntimePath?: string,
  options?: { packageRoot?: string; platform?: NodeJS.Platform; arch?: string },
): string {
  if (explicitRuntimePath !== undefined) {
    if (typeof explicitRuntimePath !== 'string' || explicitRuntimePath.trim().length === 0) {
      throw new AgentSdkError('runtime_unavailable', 'runtimePath must be a non-empty path when supplied; omit it to select the bundled Runtime.')
    }
    return validateExecutableFile(resolveAsarUnpackedPath(explicitRuntimePath), 'runtimePath')
  }

  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch
  const pkgRoot = options?.packageRoot ?? resolveDefaultPackageRoot()
  const binName = platform === 'win32' ? 'loom-runtime.exe' : 'loom-runtime'

  const packagedCandidate = join(pkgRoot, 'bin', `${platform}-${arch}`, binName)
  const unpackedCandidate = resolveAsarUnpackedPath(packagedCandidate)
  if (existsSync(unpackedCandidate)) {
    return validateExecutableFile(unpackedCandidate, 'runtimePath')
  }

  if (unpackedCandidate !== packagedCandidate) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `Bundled runtime was packaged inside app.asar and cannot be executed (${packagedCandidate}). Add "node_modules/@loom/agent-sdk/bin/**" to electron-builder "asarUnpack".`,
    )
  }

  const devCandidate = join(pkgRoot, 'dist', 'runtime', `${platform}-${arch}`, binName)
  if (existsSync(devCandidate)) {
    return validateExecutableFile(devCandidate, 'runtimePath')
  }

  throw new AgentSdkError(
    'runtime_unavailable',
    `No runtime binary found for ${platform}-${arch} at ${packagedCandidate}. Install the matching platform package and keep @loom/agent-sdk external when bundling the Electron main process.`,
  )
}
