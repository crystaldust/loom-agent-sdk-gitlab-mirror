import { AgentSdkError } from './errors.js'
import type { DockerExecutionTarget } from './types.js'

export function validateOptionalExecutionTarget(raw: unknown): DockerExecutionTarget | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AgentSdkError('invalid_config', 'executionTarget must be an object when provided')
  }
  const kind = (raw as { kind?: unknown }).kind
  if (kind === 'host') return undefined
  if (kind === 'docker') return raw as DockerExecutionTarget
  throw new AgentSdkError('invalid_config', 'executionTarget.kind must be "host" or "docker"')
}
