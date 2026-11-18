import type { Tool, Tools } from '../../Tool.js'
import { createIntegrationTool } from '../../tools/IntegrationTool/IntegrationTool.js'
import type { LocalIntegrationRegistration } from './localRegistry.js'
import type {
  IntegrationCapability,
  RemoteIntegrationInvoker,
} from './types.js'
import type { ToolDefinitionCacheLease } from '../../utils/toolDefinitionCacheLease.js'

const LOWER_KEBAB_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function reservedCoreNames(coreTools: Tools): Set<string> {
  const names = new Set<string>()
  for (const tool of coreTools) {
    names.add(tool.name.toLowerCase())
    for (const alias of tool.aliases ?? []) names.add(alias.toLowerCase())
  }
  return names
}

function assertAvailableName(name: string, reserved: ReadonlySet<string>): void {
  if (!LOWER_KEBAB_NAME.test(name)) {
    throw new Error(
      `integration capability name must use lower-kebab syntax: ${name}`,
    )
  }
  if (reserved.has(name.toLowerCase())) {
    throw new Error(
      `integration capability name conflicts with reserved tool: ${name}`,
    )
  }
}

type ResolvedRegistration =
  | { source: 'local'; registration: LocalIntegrationRegistration }
  | { source: 'remote'; capability: IntegrationCapability }

export function resolveIntegrationTools(options: {
  coreTools: Tools
  local: readonly LocalIntegrationRegistration[]
  remote: readonly IntegrationCapability[]
  remoteInvoker: RemoteIntegrationInvoker
  generation: number
  cacheLease?: ToolDefinitionCacheLease
}): Tools {
  const reserved = reservedCoreNames(options.coreTools)
  for (const registration of options.local) {
    assertAvailableName(registration.name, reserved)
  }
  for (const capability of options.remote) {
    assertAvailableName(capability.name, reserved)
  }

  const resolved = new Map<string, ResolvedRegistration>(
    options.local.map(registration => [
      registration.name,
      { source: 'local', registration },
    ]),
  )
  for (const capability of options.remote) {
    resolved.set(capability.name, { source: 'remote', capability })
  }

  return [...resolved.values()].map((registration): Tool =>
    registration.source === 'local'
      ? createIntegrationTool({
          source: 'local',
          registration: registration.registration,
          generation: options.generation,
          cacheLease: options.cacheLease,
        })
      : createIntegrationTool({
          source: 'remote',
          capability: registration.capability,
          remoteInvoker: options.remoteInvoker,
          generation: options.generation,
          cacheLease: options.cacheLease,
        }),
  )
}
