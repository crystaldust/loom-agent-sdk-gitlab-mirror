import { createHash } from 'node:crypto'
import { existsSync, lstatSync, statSync } from 'node:fs'
import { basename, join, posix, resolve, win32 } from 'node:path'
import { AgentSdkError } from '../errors.js'
import { CONTROL_CHAR_PATTERN, realpathCanonical } from '../internalDeps.js'
import { resolveAsarUnpackedPath, resolveDefaultPackageRoot, validateExecutableFile } from '../runtimeResolver.js'
import type { ContainerMountPlanOptions, ContainerMountSpec } from '../types.js'
import { getWindowsLocalPathIssue } from '../windowsLocalPath.js'

export const DEFAULT_CONTAINER_BUNDLE_MOUNT_PATH = '/opt/loom'
export const DEFAULT_CONTAINER_STATE_HOME_DIR = '/var/loom-home'

export interface InspectedMountEntry {
  type: string
  source: string
  destination: string
  rw: boolean
}

export function normalizePosixPath(rawPath: string, label = 'path'): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new AgentSdkError('invalid_config', `${label} must be a non-empty POSIX absolute path`)
  }
  if (CONTROL_CHAR_PATTERN.test(rawPath) || !rawPath.startsWith('/') || rawPath.startsWith('//')) {
    throw new AgentSdkError('invalid_config', `${label} must be a valid POSIX absolute path without control characters`)
  }
  return posix.resolve(rawPath)
}

export function isPosixPathInside(candidatePath: string, rootPath: string): boolean {
  const candidate = posix.resolve(candidatePath)
  const root = posix.resolve(rootPath)
  if (root === '/') return candidate.startsWith('/')
  return candidate === root || candidate.startsWith(`${root}/`)
}

export function resolveDeepestMount<T extends InspectedMountEntry>(
  allMounts: readonly T[],
  targetContainerPath: string,
): T | undefined {
  const normalizedTarget = posix.resolve(targetContainerPath)
  let best: T | undefined
  let bestLength = -1

  for (const mount of allMounts) {
    if (!mount.destination || !mount.destination.startsWith('/')) continue
    const dest = posix.resolve(mount.destination)
    if (!isPosixPathInside(normalizedTarget, dest)) continue
    const score = dest === '/' ? 0 : dest.length
    if (score > bestLength) {
      best = mount
      bestLength = score
    }
  }
  return best
}

function addMacPrivateVariants(p: string, out: Set<string>): void {
  const lower = p.replace(/\/+$/, '') || '/'
  out.add(lower.toLowerCase())
  if (lower.startsWith('/private/var/') || lower === '/private/var' || lower.startsWith('/private/tmp/') || lower === '/private/tmp') {
    out.add(lower.slice('/private'.length).toLowerCase())
  } else if (lower.startsWith('/var/') || lower === '/var' || lower.startsWith('/tmp/') || lower === '/tmp') {
    out.add(`/private${lower}`.toLowerCase())
  }
}

function addWindowsMountVariants(rawPath: string, out: Set<string>): void {
  const trimmed = rawPath.trim()
  const driveMatch = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(trimmed)
  if (driveMatch) {
    const drive = driveMatch[1]!.toLowerCase()
    const restRaw = (driveMatch[2] ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const suffix = restRaw ? `/${posix.normalize(restRaw).replace(/^\/+|\/+$/g, '')}` : ''
    out.add(`${drive}:${suffix ? suffix.replace(/\//g, '\\') : '\\'}`.toLowerCase())
    out.add(`/${drive}${suffix}`.toLowerCase())
    out.add(`/mnt/${drive}${suffix}`.toLowerCase())
    out.add(`/host_mnt/${drive}${suffix}`.toLowerCase())
    out.add(`/run/desktop/mnt/host/${drive}${suffix}`.toLowerCase())
    return
  }

  const wslMountMatch = /^(?:\/run\/desktop\/mnt\/host|\/host_mnt|\/mnt)\/([A-Za-z])(?:\/(.*))?$/.exec(trimmed)
  if (wslMountMatch) {
    const drive = wslMountMatch[1]!.toLowerCase()
    const restRaw = (wslMountMatch[2] ?? '').replace(/^\/+|\/+$/g, '')
    const suffix = restRaw ? `/${posix.normalize(restRaw).replace(/^\/+|\/+$/g, '')}` : ''
    out.add(`${drive}:${suffix ? suffix.replace(/\//g, '\\') : '\\'}`.toLowerCase())
    out.add(`/${drive}${suffix}`.toLowerCase())
    out.add(`/mnt/${drive}${suffix}`.toLowerCase())
    out.add(`/host_mnt/${drive}${suffix}`.toLowerCase())
    out.add(`/run/desktop/mnt/host/${drive}${suffix}`.toLowerCase())
    return
  }

  const gitBashMatch = /^\/([A-Za-z])(?:\/(.*))?$/.exec(trimmed)
  if (gitBashMatch) {
    const drive = gitBashMatch[1]!.toLowerCase()
    const restRaw = (gitBashMatch[2] ?? '').replace(/^\/+|\/+$/g, '')
    const suffix = restRaw ? `/${posix.normalize(restRaw).replace(/^\/+|\/+$/g, '')}` : ''
    out.add(`${drive}:${suffix ? suffix.replace(/\//g, '\\') : '\\'}`.toLowerCase())
    out.add(`/${drive}${suffix}`.toLowerCase())
    out.add(`/mnt/${drive}${suffix}`.toLowerCase())
    out.add(`/host_mnt/${drive}${suffix}`.toLowerCase())
    out.add(`/run/desktop/mnt/host/${drive}${suffix}`.toLowerCase())
  }
}

export function buildHostMountSourceCandidates(
  rawSourcePath: string,
  platform: NodeJS.Platform = process.platform,
  resolveReal = false,
): Set<string> {
  const candidates = new Set<string>()
  if (!rawSourcePath || typeof rawSourcePath !== 'string') return candidates

  if (platform === 'win32') {
    const normalizedWin = /^[A-Za-z]:/.test(rawSourcePath) ? win32.resolve(rawSourcePath) : rawSourcePath
    addWindowsMountVariants(normalizedWin, candidates)
    if (resolveReal && /^[A-Za-z]:/.test(normalizedWin)) {
      try {
        const real = realpathCanonical(normalizedWin)
        addWindowsMountVariants(real, candidates)
      } catch {
        // Caller validates directory existence separately when required.
      }
    }
    return candidates
  }

  if (platform === 'darwin') {
    const normalized = rawSourcePath.startsWith('/') ? posix.resolve(rawSourcePath) : resolve(rawSourcePath)
    addMacPrivateVariants(normalized, candidates)
    if (resolveReal && existsSync(normalized)) {
      try {
        addMacPrivateVariants(realpathCanonical(normalized), candidates)
      } catch {
        // Ignore non-existent inspect source on foreign daemon paths.
      }
    }
    return candidates
  }

  const normalizedLinux = rawSourcePath.startsWith('/') ? posix.resolve(rawSourcePath) : resolve(rawSourcePath)
  candidates.add(normalizedLinux)
  if (resolveReal && existsSync(normalizedLinux)) {
    try {
      candidates.add(realpathCanonical(normalizedLinux))
    } catch {
      // Ignore if unreadable.
    }
  }
  return candidates
}

export function doHostMountSourcesMatch(
  declaredHostPath: string,
  inspectedSource: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const hostSet = buildHostMountSourceCandidates(declaredHostPath, platform, true)
  const inspectSet = buildHostMountSourceCandidates(inspectedSource, platform, true)
  for (const item of hostSet) {
    if (inspectSet.has(item)) return true
  }
  return false
}

export function canonicalizeHostWorkspaceIdentity(
  hostPath: string,
  platform: NodeJS.Platform = process.platform,
): { realHostPath: string; sourceHash: string } {
  const abs = platform === 'win32' ? win32.resolve(hostPath) : resolve(hostPath)
  const pathIssue = getWindowsLocalPathIssue(hostPath, abs)
  if (pathIssue) {
    throw new AgentSdkError('invalid_config', `executionTarget.mounts hostPath: ${pathIssue}`)
  }
  let realHostPath: string
  try {
    realHostPath = realpathCanonical(abs)
    if (!statSync(realHostPath).isDirectory()) {
      throw new AgentSdkError('invalid_config', `Mounted host directory is not a directory: ${abs}`)
    }
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    throw new AgentSdkError('invalid_config', `Mounted host directory does not exist or is inaccessible: ${abs}`, err)
  }
  const normalizedKey = platform === 'win32' || platform === 'darwin'
    ? realHostPath.toLowerCase()
    : realHostPath
  const sourceHash = createHash('sha256').update(normalizedKey, 'utf8').digest('hex')
  return { realHostPath, sourceHash }
}

export function resolveLinuxBundleDirectory(
  targetArch: 'x64' | 'arm64' = 'x64',
  options?: { packageRoot?: string; explicitBundleDir?: string },
): string {
  if (options?.explicitBundleDir !== undefined) {
    const unpacked = resolveAsarUnpackedPath(options.explicitBundleDir)
    validateExecutableFile(join(unpacked, 'loom-bridge'), 'container bundle loom-bridge')
    validateExecutableFile(join(unpacked, 'loom-runtime'), 'container bundle loom-runtime')
    validateExecutableFile(join(unpacked, 'rg'), 'container bundle rg')
    return realpathCanonical(unpacked)
  }

  const targetKey = `linux-${targetArch}`
  const pkgRoot = options?.packageRoot ?? resolveDefaultPackageRoot()
  const packagedCandidate = join(pkgRoot, 'bin', targetKey)
  const unpackedCandidate = resolveAsarUnpackedPath(packagedCandidate)

  if (existsSync(join(unpackedCandidate, 'loom-bridge'))) {
    validateExecutableFile(join(unpackedCandidate, 'loom-bridge'), 'container bundle loom-bridge')
    validateExecutableFile(join(unpackedCandidate, 'loom-runtime'), 'container bundle loom-runtime')
    validateExecutableFile(join(unpackedCandidate, 'rg'), 'container bundle rg')
    return realpathCanonical(unpackedCandidate)
  }

  if (unpackedCandidate !== packagedCandidate) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `Container bundle was packaged inside app.asar and cannot be mounted (${packagedCandidate}). Add "node_modules/@loom/agent-sdk/bin/**" to electron-builder "asarUnpack".`,
    )
  }

  const devCandidate = join(pkgRoot, 'dist', 'runtime', targetKey)
  if (existsSync(join(devCandidate, 'loom-bridge'))) {
    validateExecutableFile(join(devCandidate, 'loom-bridge'), 'container bundle loom-bridge')
    validateExecutableFile(join(devCandidate, 'loom-runtime'), 'container bundle loom-runtime')
    validateExecutableFile(join(devCandidate, 'rg'), 'container bundle rg')
    return realpathCanonical(devCandidate)
  }

  throw new AgentSdkError(
    'runtime_unavailable',
    `No Linux container bundle (${targetKey}) found at ${packagedCandidate}. Ensure loom-bridge, loom-runtime, and rg are built for ${targetKey}.`,
  )
}

export function getContainerMountSpecs(
  options?: ContainerMountPlanOptions,
  internalOptions?: { packageRoot?: string; explicitBundleDir?: string },
): ContainerMountSpec[] {
  if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw new AgentSdkError('invalid_config', 'getContainerMountSpecs options must be an object when provided')
  }
  const targetArch = options?.targetArch ?? 'x64'
  if (targetArch !== 'x64' && targetArch !== 'arm64') {
    throw new AgentSdkError('invalid_config', 'targetArch must be "x64" or "arm64"')
  }
  const bundleMountPath = normalizePosixPath(
    options?.bundleMountPath ?? DEFAULT_CONTAINER_BUNDLE_MOUNT_PATH,
    'bundleMountPath',
  )
  if (bundleMountPath === '/') {
    throw new AgentSdkError('invalid_config', 'bundleMountPath must not be "/"')
  }
  const stateHomeDir = normalizePosixPath(
    options?.stateHomeDir ?? DEFAULT_CONTAINER_STATE_HOME_DIR,
    'stateHomeDir',
  )
  if (stateHomeDir === '/') {
    throw new AgentSdkError('invalid_config', 'stateHomeDir must not be "/"')
  }

  const bundleSource = resolveLinuxBundleDirectory(targetArch, internalOptions)
  const specs: ContainerMountSpec[] = [
    {
      source: bundleSource,
      target: bundleMountPath,
      readOnly: true,
      purpose: 'sdk-bundle',
    },
  ]

  if (options?.hostStateDir !== undefined) {
    if (typeof options.hostStateDir !== 'string' || !options.hostStateDir.trim()) {
      throw new AgentSdkError('invalid_config', 'hostStateDir must be a non-empty directory path')
    }
    const absState = resolve(options.hostStateDir)
    const issue = getWindowsLocalPathIssue(options.hostStateDir, absState)
    if (issue) {
      throw new AgentSdkError('invalid_config', `hostStateDir: ${issue}`)
    }
    let resolvedStateSource = absState
    if (existsSync(absState)) {
      const lst = lstatSync(absState)
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new AgentSdkError('invalid_config', `hostStateDir must be a regular non-symlink directory: ${absState}`)
      }
      resolvedStateSource = realpathCanonical(absState)
    }
    const stateTarget = posix.join(stateHomeDir, '.loom')
    if (isPosixPathInside(bundleMountPath, stateTarget) || isPosixPathInside(stateTarget, bundleMountPath)) {
      throw new AgentSdkError('invalid_config', 'bundleMountPath and stateHomeDir/.loom must not overlap')
    }
    specs.push({
      source: resolvedStateSource,
      target: stateTarget,
      readOnly: false,
      purpose: 'sdk-state',
    })
  }

  return specs
}
