import { isEnvDefinedFalsy } from '../envUtils.js'
import { getInitialSettings } from '../settings/settings.js'
import { collectGitBashCandidates } from '../windowsPaths.js'
import {
  collectPowerShellCandidates,
  findPowerShell,
  inferPowerShellEdition,
} from './powershellDetection.js'
import { findSuitablePosixShell } from './posixShellDetection.js'
import type {
  GitBashOverrideStatus,
  ShellExecutableCandidate,
} from './shellProbe.js'
import {
  firstUsableShellCandidate,
  SHELL_PROBE_BUDGET_MS,
} from './shellProbe.js'

export type {
  GitBashOverrideStatus,
  ShellCandidateSource,
  ShellExecutableCandidate,
  ShellProviderName,
} from './shellProbe.js'

export type InputDefaultResolution =
  | {
      available: true
      shell: 'powershell' | 'bash'
      source: 'setting' | 'auto'
    }
  | {
      available: false
      requested: 'powershell' | 'bash'
      source: 'setting'
    }
  | { available: false; requested: null; source: 'auto' }

export type ShellCapabilitySnapshot = {
  platform: NodeJS.Platform
  primary: 'powershell' | 'bash' | null
  inputDefault: InputDefaultResolution
  gitBashOverride: GitBashOverrideStatus
  powershell:
    | {
        available: true
        toolEnabled: boolean
        path: string
        edition: 'core' | 'desktop'
        source: 'path' | 'known-location'
      }
    | { available: false; toolEnabled: false }
  bash:
    | {
        available: true
        path: string
        source:
          | 'explicit'
          | 'standard-git'
          | 'derived-git'
          | 'path'
          | 'posix-default'
      }
    | { available: false }
}

export type ShellCapabilityInputs = {
  platform: NodeJS.Platform
  configuredInputDefault?: 'powershell' | 'bash'
  powerShellToolAllowed: boolean
  powershell: ShellExecutableCandidate | null
  bash: ShellExecutableCandidate | null
  gitBashOverride: GitBashOverrideStatus
}

export type BashDetectionResult = {
  candidate: ShellExecutableCandidate | null
  gitBashOverride: GitBashOverrideStatus
}

export type ShellCapabilityInitDeps = {
  platform: NodeJS.Platform
  configuredInputDefault?: 'powershell' | 'bash'
  powerShellToolAllowed: boolean
  detectPowerShell(
    deadlineAt: number,
  ): Promise<ShellExecutableCandidate | null>
  detectBash(deadlineAt: number): Promise<BashDetectionResult>
  now(): number
  env: NodeJS.ProcessEnv
}

function freezeSnapshot(
  snapshot: ShellCapabilitySnapshot,
): ShellCapabilitySnapshot {
  Object.freeze(snapshot.inputDefault)
  Object.freeze(snapshot.powershell)
  Object.freeze(snapshot.bash)
  return Object.freeze(snapshot)
}

function createPowerShellCapability(
  candidate: ShellExecutableCandidate | null,
  toolAllowed: boolean,
): ShellCapabilitySnapshot['powershell'] {
  if (candidate?.provider !== 'powershell') {
    return { available: false, toolEnabled: false }
  }
  if (
    candidate.edition === undefined ||
    (candidate.source !== 'path' && candidate.source !== 'known-location')
  ) {
    throw new Error('Invalid PowerShell capability candidate')
  }
  return {
    available: true,
    toolEnabled: toolAllowed,
    path: candidate.path,
    edition: candidate.edition,
    source: candidate.source,
  }
}

function createBashCapability(
  candidate: ShellExecutableCandidate | null,
): ShellCapabilitySnapshot['bash'] {
  if (candidate?.provider !== 'bash') {
    return { available: false }
  }
  if (candidate.source === 'known-location') {
    throw new Error('Invalid Bash capability candidate')
  }
  return {
    available: true,
    path: candidate.path,
    source: candidate.source,
  }
}

function resolveInputDefault(
  configured: 'powershell' | 'bash' | undefined,
  primary: 'powershell' | 'bash' | null,
  powershell: ShellCapabilitySnapshot['powershell'],
  bash: ShellCapabilitySnapshot['bash'],
): InputDefaultResolution {
  if (configured !== undefined) {
    const available =
      configured === 'powershell'
        ? powershell.available && powershell.toolEnabled
        : bash.available
    return available
      ? { available: true, shell: configured, source: 'setting' }
      : { available: false, requested: configured, source: 'setting' }
  }
  return primary === null
    ? { available: false, requested: null, source: 'auto' }
    : { available: true, shell: primary, source: 'auto' }
}

export function resolveShellCapabilitySnapshot(
  inputs: ShellCapabilityInputs,
): ShellCapabilitySnapshot {
  const powershell = createPowerShellCapability(
    inputs.powershell,
    inputs.platform === 'win32' && inputs.powerShellToolAllowed,
  )
  const bash = createBashCapability(inputs.bash)
  const primary =
    inputs.platform === 'win32'
      ? powershell.available && powershell.toolEnabled
        ? 'powershell'
        : bash.available
          ? 'bash'
          : null
      : bash.available
        ? 'bash'
        : null
  const inputDefault = resolveInputDefault(
    inputs.configuredInputDefault,
    primary,
    powershell,
    bash,
  )

  return freezeSnapshot({
    platform: inputs.platform,
    primary,
    inputDefault,
    gitBashOverride: inputs.gitBashOverride,
    powershell,
    bash,
  })
}

export function resolvePowerShellToolAllowed(
  platform: NodeJS.Platform,
  envValue: string | undefined,
): boolean {
  return platform === 'win32' && !isEnvDefinedFalsy(envValue)
}

export function resolveGitBashOverrideStatus(
  collectedStatus: GitBashOverrideStatus,
  selectedCandidate: ShellExecutableCandidate | null,
): GitBashOverrideStatus {
  if (collectedStatus !== 'set') return collectedStatus
  return selectedCandidate?.provider === 'bash' &&
    selectedCandidate.source === 'explicit'
    ? 'set'
    : 'invalid'
}

let initialization: Promise<ShellCapabilitySnapshot> | null = null
let currentSnapshot: ShellCapabilitySnapshot | null = null

async function detectProductionPowerShell(
  deadlineAt: number,
): Promise<ShellExecutableCandidate | null> {
  if (process.platform === 'win32') {
    return firstUsableShellCandidate(
      collectPowerShellCandidates(),
      deadlineAt,
    )
  }
  const path = await findPowerShell()
  if (!path) return null
  return firstUsableShellCandidate(
    [
      {
        provider: 'powershell',
        path,
        source: 'path',
        edition: inferPowerShellEdition(path),
      },
    ],
    deadlineAt,
  )
}

async function detectProductionBash(
  deadlineAt: number,
): Promise<BashDetectionResult> {
  if (process.platform === 'win32') {
    const collection = collectGitBashCandidates()
    const candidate = await firstUsableShellCandidate(
      collection.candidates,
      deadlineAt,
    )
    return {
      candidate,
      gitBashOverride: resolveGitBashOverrideStatus(
        collection.overrideStatus,
        candidate,
      ),
    }
  }
  return {
    candidate: {
      provider: 'bash',
      path: await findSuitablePosixShell(),
      source: 'posix-default',
    },
    gitBashOverride: 'unset',
  }
}

function getProductionInitDeps(): ShellCapabilityInitDeps {
  return {
    platform: process.platform,
    configuredInputDefault: getInitialSettings().defaultShell,
    powerShellToolAllowed: resolvePowerShellToolAllowed(
      process.platform,
      process.env.LOOM_USE_POWERSHELL_TOOL,
    ),
    detectPowerShell: detectProductionPowerShell,
    detectBash: detectProductionBash,
    now: () => Date.now(),
    env: process.env,
  }
}

export async function initializeShellCapabilities(
  deps?: ShellCapabilityInitDeps,
): Promise<ShellCapabilitySnapshot> {
  if (initialization) return initialization
  const resolvedDeps = deps ?? getProductionInitDeps()
  const task = (async () => {
    const deadlineAt = resolvedDeps.now() + SHELL_PROBE_BUDGET_MS
    const [powershell, bash] = await Promise.all([
      resolvedDeps.detectPowerShell(deadlineAt),
      resolvedDeps.detectBash(deadlineAt),
    ])
    const snapshot = resolveShellCapabilitySnapshot({
      platform: resolvedDeps.platform,
      configuredInputDefault: resolvedDeps.configuredInputDefault,
      powerShellToolAllowed: resolvedDeps.powerShellToolAllowed,
      powershell,
      bash: bash.candidate,
      gitBashOverride: bash.gitBashOverride,
    })
    if (resolvedDeps.platform === 'win32' && snapshot.bash.available) {
      resolvedDeps.env.SHELL = snapshot.bash.path
    }
    if (initialization === task) {
      currentSnapshot = snapshot
    }
    return snapshot
  })().catch(error => {
    if (initialization === task) {
      initialization = null
    }
    throw error
  })
  initialization = task
  return task
}

export async function initializeDirectProviderShellCapabilities(
  deps?: Partial<
    Pick<ShellCapabilityInitDeps, 'platform' | 'detectBash' | 'env' | 'now'>
  >,
): Promise<ShellCapabilitySnapshot> {
  if (initialization) return initialization
  const platform = deps?.platform ?? process.platform
  const env = deps?.env ?? process.env
  if (platform === 'win32') {
    // LOOM PATCH: Direct-provider SDK disables both Bash and PowerShell on Windows.
    // Skip spawning powershell.exe / bash.exe probes during daemon startup so initialize
    // cannot hang on Windows shell or pipe teardown.
    const snapshot = resolveShellCapabilitySnapshot({
      platform: 'win32',
      powerShellToolAllowed: false,
      powershell: null,
      bash: null,
      gitBashOverride: 'unset',
    })
    currentSnapshot = snapshot
    initialization = Promise.resolve(snapshot)
    return initialization
  }
  // LOOM PATCH: Direct-provider SDK never exposes PowerShell on any platform.
  // Skip pwsh/powershell subprocess probing before RPC initialize on POSIX hosts too.
  return initializeShellCapabilities({
    platform,
    powerShellToolAllowed: false,
    detectPowerShell: async () => null,
    detectBash: deps?.detectBash ?? detectProductionBash,
    now: deps?.now ?? (() => Date.now()),
    env,
  })
}

export function getShellCapabilitySnapshot(): ShellCapabilitySnapshot {
  if (!currentSnapshot) {
    throw new Error('Shell capabilities have not been initialized')
  }
  return currentSnapshot
}

export function setShellCapabilitiesForTests(
  snapshot: ShellCapabilitySnapshot,
): void {
  currentSnapshot = snapshot
  initialization = Promise.resolve(snapshot)
}

export function resetShellCapabilitiesForTests(): void {
  initialization = null
  currentSnapshot = null
}
