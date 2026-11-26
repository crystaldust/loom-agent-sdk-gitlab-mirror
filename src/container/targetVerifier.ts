import { lstatSync, statSync } from 'node:fs'
import { basename, dirname, join, posix, resolve, win32 } from 'node:path'
import { isNeutralizedRuntimeEnvKey } from '../env.js'
import { AgentSdkError, errorMessage } from '../errors.js'
import {
  CONTROL_CHAR_PATTERN,
  realpathCanonical,
  SESSION_ID_PATTERN,
  WINDOWS_RESERVED_NAMES,
} from '../internalDeps.js'
import type { DockerExecutionTarget } from '../types.js'
import { getWindowsLocalPathIssue } from '../windowsLocalPath.js'
import {
  canonicalizeHostWorkspaceIdentity,
  DEFAULT_CONTAINER_BUNDLE_MOUNT_PATH,
  DEFAULT_CONTAINER_STATE_HOME_DIR,
  doHostMountSourcesMatch,
  isPosixPathInside,
  normalizePosixPath,
  resolveDeepestMount,
  resolveLinuxBundleDirectory,
  type InspectedMountEntry,
} from './mountUtils.js'
import type { ContainerRuntimeAdapter } from './runtimeAdapter.js'

const CONTAINER_ID_INPUT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const LOCKED_CONTAINER_HEX_ID_PATTERN = /^[0-9a-f]{64}$/
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const RESERVED_CONTAINER_ENV_KEYS = new Set(['HOME', 'IS_SANDBOX'])

export interface VerifiedDeclaredMount {
  realHostPath: string
  containerPath: string
  readOnly: boolean
  sourceHash: string
}

export interface VerifiedDockerTarget {
  lockedContainerId: string
  targetArch: 'x64' | 'arm64'
  bundleMountPath: string
  stateHomeDir: string
  realHostStateDir?: string
  setupScript?: string
  networkMode: 'host-proxy' | 'direct'
  assumeSandbox: boolean
  user?: string
  sanitizedEnv: Record<string, string>
  workspaceId?: string
  allowWorkspaceRebind: boolean
  normalizedWorkspaceRoot: string
  normalizedWorkingDirectory?: string
  normalizedOutputDir?: string
  hostWorkspaceSourceHash: string
  declaredMountsByContainerPath: Map<string, VerifiedDeclaredMount>
  allContainerMounts: InspectedMountEntry[]
}

export interface VerifyDockerTargetInput {
  target: DockerExecutionTarget
  workspaceRoot?: string
  outputDir?: string
  domainKnowledgeDir?: string
  skillsDirs?: string[]
  redactApiKey?: string
  adapter: ContainerRuntimeAdapter
  hostPlatform?: NodeJS.Platform
  packageRoot?: string
  explicitBundleDir?: string
  skipBundleHostSourceCheck?: boolean
  signal?: AbortSignal
}

function readDeclaredMounts(target: DockerExecutionTarget, hostPlatform: NodeJS.Platform): Map<string, VerifiedDeclaredMount> {
  if (!Array.isArray(target.mounts)) {
    throw new AgentSdkError('invalid_config', 'executionTarget.mounts must be an array of bind mount declarations')
  }
  const mounts = new Map<string, VerifiedDeclaredMount>()
  for (const mount of target.mounts) {
    if (!mount || typeof mount !== 'object' || Array.isArray(mount)) {
      throw new AgentSdkError('invalid_config', 'Each entry in executionTarget.mounts must be an object')
    }
    if (typeof mount.hostPath !== 'string' || !mount.hostPath.trim() || CONTROL_CHAR_PATTERN.test(mount.hostPath)) {
      throw new AgentSdkError('invalid_config', 'executionTarget.mounts[].hostPath must be a valid non-empty host path')
    }
    if (mount.readOnly !== undefined && typeof mount.readOnly !== 'boolean') {
      throw new AgentSdkError('invalid_config', 'executionTarget.mounts[].readOnly must be a boolean')
    }
    const containerPath = normalizePosixPath(mount.containerPath, 'executionTarget.mounts[].containerPath')
    if (containerPath === '/') {
      throw new AgentSdkError('invalid_config', 'executionTarget.mounts[].containerPath must not be "/"')
    }
    if (mounts.has(containerPath)) {
      throw new AgentSdkError('invalid_config', `Duplicate containerPath in executionTarget.mounts: ${containerPath}`)
    }
    const { realHostPath, sourceHash } = canonicalizeHostWorkspaceIdentity(mount.hostPath, hostPlatform)
    mounts.set(containerPath, { realHostPath, containerPath, readOnly: mount.readOnly === true, sourceHash })
  }
  return mounts
}

function resolveWorkspaceSourceHash(
  mount: VerifiedDeclaredMount,
  workspaceRoot: string,
  hostPlatform: NodeJS.Platform,
): string {
  const relSubpath = posix.relative(mount.containerPath, workspaceRoot)
  if (!relSubpath) return mount.sourceHash
  const joinHost = hostPlatform === 'win32' ? win32.join : join
  return canonicalizeHostWorkspaceIdentity(joinHost(mount.realHostPath, ...relSubpath.split('/')), hostPlatform).sourceHash
}

export function resolveDockerWorkspaceRoot(target: DockerExecutionTarget, workspaceRoot?: string): string {
  if (workspaceRoot !== undefined) return normalizePosixPath(workspaceRoot, 'workspaceRoot')
  const writable = Array.isArray(target.mounts) ? target.mounts.filter(mount => mount && mount.readOnly !== true) : []
  if (writable.length !== 1) {
    throw new AgentSdkError('invalid_config', 'workspaceRoot is required unless there is exactly one writable Docker mount')
  }
  return normalizePosixPath(writable[0]!.containerPath, 'executionTarget.mounts[].containerPath')
}

export function resolveOfflineHistoryWorkspaceSourceHash(
  target: DockerExecutionTarget,
  workspaceRoot: string,
  hostPlatform: NodeJS.Platform = process.platform,
): string {
  const mounts = readDeclaredMounts(target, hostPlatform)
  let deepest: VerifiedDeclaredMount | undefined
  for (const mount of mounts.values()) {
    if (isPosixPathInside(workspaceRoot, mount.containerPath) &&
      (!deepest || mount.containerPath.length > deepest.containerPath.length)) deepest = mount
  }
  if (!deepest || deepest.readOnly) {
    throw new AgentSdkError('invalid_config', 'workspaceRoot must be backed by a declared writable Docker mount')
  }
  return resolveWorkspaceSourceHash(deepest, workspaceRoot, hostPlatform)
}

function mapDockerArch(rawArch: string): 'x64' | 'arm64' {
  if (rawArch === 'amd64' || rawArch === 'x86_64') return 'x64'
  if (rawArch === 'arm64' || rawArch === 'aarch64') return 'arm64'
  throw new AgentSdkError(
    'runtime_unavailable',
    `Unsupported container image architecture "${rawArch || 'unknown'}". Supported Linux architectures: amd64 (x64), arm64.`,
  )
}

function isHostPathInsideRealRoot(candidateRealPath: string, rootRealPath: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    const cand = win32.resolve(candidateRealPath).toLowerCase()
    const root = win32.resolve(rootRealPath).toLowerCase()
    const prefix = root.endsWith('\\') ? root : `${root}\\`
    return cand === root || cand.startsWith(prefix)
  }
  const cand = platform === 'darwin' ? candidateRealPath.toLowerCase() : candidateRealPath
  const root = platform === 'darwin' ? rootRealPath.toLowerCase() : rootRealPath
  if (root === '/') return cand.startsWith('/')
  return cand === root || cand.startsWith(`${root}/`)
}

export function validateSanitizedContainerEnv(
  rawEnv: Record<string, string> | undefined,
  redactApiKey?: string,
): Record<string, string> {
  if (rawEnv === undefined) return {}
  if (typeof rawEnv !== 'object' || rawEnv === null || Array.isArray(rawEnv)) {
    throw new AgentSdkError('invalid_config', 'executionTarget.env must be a plain string record')
  }
  const clean: Record<string, string> = {}
  for (const [key, value] of Object.entries(rawEnv)) {
    if (!ENV_NAME_PATTERN.test(key)) {
      throw new AgentSdkError('invalid_config', `executionTarget.env contains invalid variable name "${key}"`)
    }
    const upper = key.toUpperCase()
    if (isNeutralizedRuntimeEnvKey(key) || RESERVED_CONTAINER_ENV_KEYS.has(upper)) {
      throw new AgentSdkError('invalid_config', `executionTarget.env variable "${key}" is reserved and cannot be overridden`)
    }
    if (typeof value !== 'string' || value.includes('\0') || value.includes('\n') || value.includes('\r')) {
      throw new AgentSdkError('invalid_config', `executionTarget.env["${key}"] must be a single-line string without NUL characters`)
    }
    if (redactApiKey && redactApiKey.trim().length > 0 && value.includes(redactApiKey.trim())) {
      throw new AgentSdkError('invalid_config', `executionTarget.env["${key}"] must not contain the model apiKey`)
    }
    clean[key] = value
  }
  return clean
}

export async function verifyDockerExecutionTarget(input: VerifyDockerTargetInput): Promise<VerifiedDockerTarget> {
  const { target, adapter, signal } = input
  const hostPlatform = input.hostPlatform ?? process.platform

  if (!target || typeof target !== 'object' || Array.isArray(target) || target.kind !== 'docker') {
    throw new AgentSdkError('invalid_config', 'executionTarget must be a valid docker target configuration')
  }
  if (typeof target.containerId !== 'string' || !CONTAINER_ID_INPUT_PATTERN.test(target.containerId.trim())) {
    throw new AgentSdkError('invalid_config', 'executionTarget.containerId must be a valid non-empty Docker container ID or name')
  }
  const containerIdInput = target.containerId.trim()

  if (target.workspaceId !== undefined) {
    if (
      typeof target.workspaceId !== 'string' ||
      !SESSION_ID_PATTERN.test(target.workspaceId) ||
      WINDOWS_RESERVED_NAMES.test(target.workspaceId)
    ) {
      throw new AgentSdkError(
        'invalid_config',
        'executionTarget.workspaceId must be 1-64 lowercase ASCII letters, digits, "_" or "-", and must not use reserved names',
      )
    }
  }

  if (target.dockerBinary !== undefined) {
    if (typeof target.dockerBinary !== 'string' || !target.dockerBinary.trim() || CONTROL_CHAR_PATTERN.test(target.dockerBinary)) {
      throw new AgentSdkError('invalid_config', 'executionTarget.dockerBinary must be a non-empty executable path or name')
    }
  }

  if (target.user !== undefined) {
    if (typeof target.user !== 'string' || !target.user.trim() || CONTROL_CHAR_PATTERN.test(target.user) || target.user.startsWith('-')) {
      throw new AgentSdkError('invalid_config', 'executionTarget.user must be a valid container user or uid:gid')
    }
  }

  const networkMode = target.networkMode ?? 'host-proxy'
  if (networkMode !== 'host-proxy' && networkMode !== 'direct') {
    throw new AgentSdkError('invalid_config', 'executionTarget.networkMode must be "host-proxy" or "direct"')
  }

  if (target.assumeSandbox !== undefined && typeof target.assumeSandbox !== 'boolean') {
    throw new AgentSdkError('invalid_config', 'executionTarget.assumeSandbox must be a boolean')
  }
  if (target.allowWorkspaceRebind !== undefined && typeof target.allowWorkspaceRebind !== 'boolean') {
    throw new AgentSdkError('invalid_config', 'executionTarget.allowWorkspaceRebind must be a boolean')
  }

  const bundleMountPath = normalizePosixPath(
    target.bundleMountPath ?? DEFAULT_CONTAINER_BUNDLE_MOUNT_PATH,
    'executionTarget.bundleMountPath',
  )
  if (bundleMountPath === '/') {
    throw new AgentSdkError('invalid_config', 'executionTarget.bundleMountPath must not be "/"')
  }

  const stateHomeDir = normalizePosixPath(
    target.stateHomeDir ?? DEFAULT_CONTAINER_STATE_HOME_DIR,
    'executionTarget.stateHomeDir',
  )
  if (stateHomeDir === '/') {
    throw new AgentSdkError('invalid_config', 'executionTarget.stateHomeDir must not be "/"')
  }

  const setupScript = target.setupScript !== undefined
    ? normalizePosixPath(target.setupScript, 'executionTarget.setupScript')
    : undefined

  const sanitizedEnv = validateSanitizedContainerEnv(target.env, input.redactApiKey)

  const normalizedWorkspaceRoot = input.workspaceRoot !== undefined
    ? normalizePosixPath(input.workspaceRoot, 'workspaceRoot')
    : undefined
  const normalizedWorkingDirectory = target.workingDirectory !== undefined
    ? normalizePosixPath(target.workingDirectory, 'executionTarget.workingDirectory')
    : undefined
  if (normalizedWorkspaceRoot && normalizedWorkingDirectory && !isPosixPathInside(normalizedWorkingDirectory, normalizedWorkspaceRoot)) {
    throw new AgentSdkError(
      'invalid_config',
      `executionTarget.workingDirectory (${normalizedWorkingDirectory}) must reside inside workspaceRoot (${normalizedWorkspaceRoot})`,
    )
  }
  const normalizedOutputDir = input.outputDir !== undefined
    ? normalizePosixPath(input.outputDir, 'outputDir')
    : undefined
  if (input.domainKnowledgeDir !== undefined) {
    normalizePosixPath(input.domainKnowledgeDir, 'domainKnowledgeDir')
  }
  if (input.skillsDirs !== undefined) {
    for (const dir of input.skillsDirs) {
      normalizePosixPath(dir, 'skillsDirs[]')
    }
  }

  if (normalizedWorkspaceRoot !== undefined && (!Array.isArray(target.mounts) || target.mounts.length === 0)) {
    throw new AgentSdkError('invalid_config', 'executionTarget.mounts must be a non-empty array of bind mount declarations')
  }
  const declaredMountsByContainerPath = readDeclaredMounts(target, hostPlatform)

  let realHostStateDir: string | undefined
  if (target.hostStateDir !== undefined) {
    if (typeof target.hostStateDir !== 'string' || !target.hostStateDir.trim()) {
      throw new AgentSdkError('invalid_config', 'executionTarget.hostStateDir must be a non-empty path')
    }
    const absState = hostPlatform === 'win32' ? win32.resolve(target.hostStateDir) : resolve(target.hostStateDir)
    const issue = getWindowsLocalPathIssue(target.hostStateDir, absState)
    if (issue) {
      throw new AgentSdkError('invalid_config', `executionTarget.hostStateDir: ${issue}`)
    }
    try {
      const lst = lstatSync(absState)
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new AgentSdkError('invalid_config', `executionTarget.hostStateDir must be a non-symlink directory: ${absState}`)
      }
      realHostStateDir = realpathCanonical(absState)
    } catch (err) {
      if (err instanceof AgentSdkError) throw err
      throw new AgentSdkError('invalid_config', `executionTarget.hostStateDir does not exist or is inaccessible: ${absState}`, err)
    }
  }

  // Step 1: Container inspect (locks immutable 64-char ID + running state + full Mounts table)
  const containerInfo = await adapter.inspectContainer(containerIdInput, signal)
  if (!LOCKED_CONTAINER_HEX_ID_PATTERN.test(containerInfo.id)) {
    throw new AgentSdkError('runtime_unavailable', `Container "${containerIdInput}" did not return a valid 64-character container ID`)
  }
  if (containerInfo.platform && containerInfo.platform !== 'linux') {
    throw new AgentSdkError('runtime_unavailable', `Container "${containerIdInput}" platform is "${containerInfo.platform}"; Linux container is required`)
  }
  if (!containerInfo.running || containerInfo.paused || containerInfo.restarting) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `Target container "${containerIdInput}" (${containerInfo.id.slice(0, 12)}) is not in an active running state`,
    )
  }
  if (!containerInfo.imageId) {
    throw new AgentSdkError('runtime_unavailable', `Container "${containerIdInput}" is missing an image identifier`)
  }

  // Step 2: Image inspect (verifies Linux OS + exact CPU architecture)
  const imageInfo = await adapter.inspectImage(containerInfo.imageId, signal)
  if (imageInfo.os && imageInfo.os !== 'linux') {
    throw new AgentSdkError('runtime_unavailable', `Container image "${containerInfo.imageId}" OS is "${imageInfo.os}"; Linux is required`)
  }
  const targetArch = mapDockerArch(imageInfo.architecture)

  const allMounts: InspectedMountEntry[] = containerInfo.mounts.map((m) => ({
    type: m.type,
    source: m.source,
    destination: posix.resolve(m.destination),
    rw: m.rw,
  }))

  // Verify SDK bundle mount: must be exact bind mount, strictly read-only (RW === false), trusted source, and unshadowed.
  const deepestBundleMount = resolveDeepestMount(allMounts, bundleMountPath)
  if (!deepestBundleMount || deepestBundleMount.destination !== bundleMountPath) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `Target container is missing the required SDK bundle bind mount at "${bundleMountPath}"`,
    )
  }
  if (deepestBundleMount.type !== 'bind') {
    throw new AgentSdkError(
      'runtime_unavailable',
      `SDK bundle mount at "${bundleMountPath}" must be a bind mount (found type "${deepestBundleMount.type}")`,
    )
  }
  if (deepestBundleMount.rw !== false) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `SDK bundle mount at "${bundleMountPath}" must be mounted strictly read-only (:ro)`,
    )
  }
  const shadowedUnderBundle = allMounts.some(
    (m) => m.destination !== bundleMountPath && isPosixPathInside(m.destination, bundleMountPath),
  )
  if (shadowedUnderBundle) {
    throw new AgentSdkError('runtime_unavailable', `SDK bundle mount "${bundleMountPath}" must not contain nested sub-mounts`)
  }
  if (!input.skipBundleHostSourceCheck) {
    const trustedBundleDir = resolveLinuxBundleDirectory(targetArch, {
      packageRoot: input.packageRoot,
      explicitBundleDir: input.explicitBundleDir,
    })
    if (!doHostMountSourcesMatch(trustedBundleDir, deepestBundleMount.source, hostPlatform)) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `SDK bundle mount "${bundleMountPath}" source "${deepestBundleMount.source}" does not match trusted SDK bundle "${trustedBundleDir}"`,
      )
    }
  }

  // Verify every declared mount against actual container Mounts
  for (const declared of declaredMountsByContainerPath.values()) {
    const actual = allMounts.find((m) => m.destination === declared.containerPath)
    if (!actual) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `Declared container mount "${declared.containerPath}" is not mounted in container ${containerInfo.id.slice(0, 12)}`,
      )
    }
    if (actual.type !== 'bind') {
      throw new AgentSdkError(
        'runtime_unavailable',
        `Declared container mount "${declared.containerPath}" must be a bind mount (found "${actual.type}")`,
      )
    }
    if (!doHostMountSourcesMatch(declared.realHostPath, actual.source, hostPlatform)) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `Container mount "${declared.containerPath}" source mismatch: container mounts "${actual.source}" instead of "${declared.realHostPath}"`,
      )
    }
    if (!declared.readOnly && !actual.rw) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `Container mount "${declared.containerPath}" is mounted read-only in Docker, but read-write access is required`,
      )
    }
    if (declared.readOnly && actual.rw) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `Container mount "${declared.containerPath}" is mounted read-write in Docker, but read-only access is required`,
      )
    }
  }

  // Verify hostStateDir mount if supplied
  if (realHostStateDir !== undefined) {
    const expectedStateContainerPath = posix.join(stateHomeDir, '.loom')
    const deepestState = resolveDeepestMount(allMounts, expectedStateContainerPath)
    if (!deepestState || deepestState.type !== 'bind' || !deepestState.rw) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `Container state directory "${expectedStateContainerPath}" must be backed by a read-write bind mount matching hostStateDir`,
      )
    }
    // Check either exact match at stateHomeDir/.loom or parent stateHomeDir
    if (deepestState.destination === expectedStateContainerPath) {
      if (!doHostMountSourcesMatch(realHostStateDir, deepestState.source, hostPlatform)) {
        throw new AgentSdkError(
          'runtime_unavailable',
          `Container state mount "${expectedStateContainerPath}" source "${deepestState.source}" does not match hostStateDir "${realHostStateDir}"`,
        )
      }
    } else {
      const rel = posix.relative(deepestState.destination, expectedStateContainerPath)
      const expectedParent = dirname(realHostStateDir)
      if (rel !== '.loom' || basename(realHostStateDir) !== '.loom' || !doHostMountSourcesMatch(expectedParent, deepestState.source, hostPlatform)) {
        throw new AgentSdkError(
          'runtime_unavailable',
          `Container state directory "${expectedStateContainerPath}" is not bound to hostStateDir "${realHostStateDir}"`,
        )
      }
    }
  }

  // Verify workspaceRoot deepest mount and compute stable hostWorkspaceSourceHash
  let hostWorkspaceSourceHash = ''
  if (normalizedWorkspaceRoot !== undefined) {
    const deepestWorkspace = resolveDeepestMount(allMounts, normalizedWorkspaceRoot)
    const matchedDeclared = deepestWorkspace ? declaredMountsByContainerPath.get(deepestWorkspace.destination) : undefined
    if (!deepestWorkspace || deepestWorkspace.type !== 'bind' || !deepestWorkspace.rw || !matchedDeclared || matchedDeclared.readOnly) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `workspaceRoot "${normalizedWorkspaceRoot}" is not backed by a verified read-write bind mount in executionTarget.mounts`,
      )
    }
    hostWorkspaceSourceHash = resolveWorkspaceSourceHash(matchedDeclared, normalizedWorkspaceRoot, hostPlatform)
  }

  // Verify outputDir deepest mount and reject any undeclared shadowing sub-mounts inside outputDir
  if (normalizedOutputDir !== undefined) {
    const deepestOutput = resolveDeepestMount(allMounts, normalizedOutputDir)
    const matchedOutputDeclared = deepestOutput ? declaredMountsByContainerPath.get(deepestOutput.destination) : undefined
    if (!deepestOutput || deepestOutput.type !== 'bind' || !deepestOutput.rw || !matchedOutputDeclared || matchedOutputDeclared.readOnly) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `outputDir "${normalizedOutputDir}" is not backed by a verified read-write bind mount in executionTarget.mounts`,
      )
    }
    const undeclaredShadow = allMounts.find(
      (m) =>
        m.destination !== deepestOutput.destination &&
        isPosixPathInside(m.destination, normalizedOutputDir) &&
        (!declaredMountsByContainerPath.has(m.destination) || declaredMountsByContainerPath.get(m.destination)!.readOnly || m.type !== 'bind' || !m.rw),
    )
    if (undeclaredShadow) {
      throw new AgentSdkError(
        'runtime_unavailable',
        `outputDir "${normalizedOutputDir}" is shadowed by non-writable or undeclared mount at "${undeclaredShadow.destination}"`,
      )
    }
  }

  return {
    lockedContainerId: containerInfo.id,
    targetArch,
    bundleMountPath,
    stateHomeDir,
    ...(realHostStateDir ? { realHostStateDir } : {}),
    ...(setupScript ? { setupScript } : {}),
    networkMode,
    assumeSandbox: target.assumeSandbox === true,
    ...(target.user ? { user: target.user.trim() } : {}),
    sanitizedEnv,
    ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
    allowWorkspaceRebind: target.allowWorkspaceRebind === true,
    normalizedWorkspaceRoot: normalizedWorkspaceRoot ?? '/',
    ...(normalizedWorkingDirectory ? { normalizedWorkingDirectory } : {}),
    ...(normalizedOutputDir ? { normalizedOutputDir } : {}),
    hostWorkspaceSourceHash,
    declaredMountsByContainerPath,
    allContainerMounts: allMounts,
  }
}

export function verifyAndMapContainerArtifactOnHost(options: {
  verifiedTarget: VerifiedDockerTarget
  realContainerPath: string
  expectedSize: number
  hostPlatform?: NodeJS.Platform
}): { ok: true; hostPath: string; containerPath: string } | { ok: false; error: string } {
  const { verifiedTarget, expectedSize } = options
  const hostPlatform = options.hostPlatform ?? process.platform

  let normalizedContainerPath: string
  try {
    normalizedContainerPath = normalizePosixPath(options.realContainerPath, 'artifact.realPath')
  } catch (err) {
    return { ok: false, error: errorMessage(err) }
  }

  // Deepest mount resolution across ALL actual container mounts prevents volume shadowing attacks!
  const deepestMount = resolveDeepestMount(verifiedTarget.allContainerMounts, normalizedContainerPath)
  if (!deepestMount) {
    return {
      ok: false,
      error: `Deliverable file "${normalizedContainerPath}" is inside the container root filesystem and not in an exported host bind mount`,
    }
  }
  if (deepestMount.type !== 'bind' || !deepestMount.rw) {
    return {
      ok: false,
      error: `Deliverable file "${normalizedContainerPath}" resides in mount "${deepestMount.destination}" (type=${deepestMount.type}, rw=${String(deepestMount.rw)}), which is not a writable host bind mount`,
    }
  }
  const declared = verifiedTarget.declaredMountsByContainerPath.get(deepestMount.destination)
  if (!declared || declared.readOnly) {
    return {
      ok: false,
      error: `Deliverable file "${normalizedContainerPath}" resides in mount "${deepestMount.destination}", which is not declared as an exported writable bind mount`,
    }
  }

  const relativePosix = posix.relative(declared.containerPath, normalizedContainerPath)
  if (!relativePosix || relativePosix === '..' || relativePosix.startsWith('../') || posix.isAbsolute(relativePosix)) {
    return {
      ok: false,
      error: `Deliverable file "${normalizedContainerPath}" cannot be mapped cleanly under mount "${declared.containerPath}"`,
    }
  }
  const segments = relativePosix.split('/').filter(Boolean)
  const mappedHostPath = hostPlatform === 'win32'
    ? win32.join(declared.realHostPath, ...segments)
    : join(declared.realHostPath, ...segments)

  const winIssue = hostPlatform === 'win32' ? getWindowsLocalPathIssue(mappedHostPath, mappedHostPath) : undefined
  if (winIssue) {
    return { ok: false, error: `Deliverable file maps to an unsafe Windows path (${mappedHostPath}): ${winIssue}` }
  }

  try {
    const lst = lstatSync(mappedHostPath)
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return {
        ok: false,
        error: `Deliverable file "${normalizedContainerPath}" is not a regular non-symlink file on the host (${mappedHostPath})`,
      }
    }
    const realHostFile = realpathCanonical(mappedHostPath)
    if (!isHostPathInsideRealRoot(realHostFile, declared.realHostPath, hostPlatform)) {
      return {
        ok: false,
        error: `Deliverable file "${normalizedContainerPath}" escapes the mounted host root "${declared.realHostPath}"`,
      }
    }
    const st = statSync(realHostFile)
    if (!st.isFile()) {
      return { ok: false, error: `Deliverable file "${normalizedContainerPath}" is not a regular file on the host` }
    }
    if (st.size !== expectedSize) {
      return {
        ok: false,
        error: `Deliverable file size mismatch between container (${expectedSize} bytes) and host (${st.size} bytes) at "${normalizedContainerPath}"`,
      }
    }
    return { ok: true, hostPath: realHostFile, containerPath: normalizedContainerPath }
  } catch (err) {
    return {
      ok: false,
      error: `Deliverable file "${normalizedContainerPath}" is not accessible on the host at "${mappedHostPath}": ${errorMessage(err)}`,
    }
  }
}
