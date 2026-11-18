import { describe, expect, it } from 'bun:test'
import { getEmptyToolPermissionContext } from '../../../Tool.js'
import { hasPermissionsToUseTool } from '../../../utils/permissions/permissions.js'
import type { PermissionMode } from '../../../utils/permissions/PermissionMode.js'
import { createIntegrationTool } from '../IntegrationTool.js'

const capability = {
  name: 'gitlab-subagent',
  summary: 'GitLab operations',
  description: 'Read and write GitLab resources.',
}
const input = { task: 'Create a GitLab issue' }

function makeContext(mode: PermissionMode, rules = {}) {
  return {
    abortController: new AbortController(),
    getAppState: () => ({
      toolPermissionContext: { ...getEmptyToolPermissionContext(), mode, ...rules },
    }),
  } as never
}

function integrationTool(source: 'local' | 'remote') {
  const invoke = async () => ({ content: 'ok', truncated: false })
  return source === 'local'
    ? createIntegrationTool({ source, generation: 1, registration: { ...capability, invoke } })
    : createIntegrationTool({ source, generation: 1, capability, remoteInvoker: { invoke } })
}

describe('integration permission boundary', () => {
  for (const source of ['local', 'remote'] as const) {
    const tool = integrationTool(source)
    it(`${source}: exposes the complete operation to the permission classifier`, () => {
      const operation = { ...input, context: { instruction: 'write operation' }, target: { project: 'test/project' } }
      expect(JSON.parse(tool.toAutoClassifierInput(operation))).toEqual(operation)
    })
    for (const [mode, behavior] of [
      ['default', 'ask'],
      ['plan', 'ask'],
      ['dontAsk', 'deny'],
      ['bypassPermissions', 'allow'],
    ] as const) {
      it(`${source}: ${mode} returns ${behavior} for an unapproved integration`, async () => {
        const result = await hasPermissionsToUseTool(
          tool,
          input,
          makeContext(mode),
          { message: { id: 'permission-review' } } as never,
          'integration-permission',
        )
        expect(result.behavior).toBe(behavior)
        expect(tool.isReadOnly(input)).toBe(false)
      })
    }

    for (const [key, behavior] of [
      ['alwaysAllowRules', 'allow'],
      ['alwaysAskRules', 'ask'],
      ['alwaysDenyRules', 'deny'],
    ] as const) {
      it(`${source}: honors explicit ${key}`, async () => {
        const result = await hasPermissionsToUseTool(
          tool,
          input,
          makeContext('default', { [key]: { session: [tool.name] } }),
          { message: { id: 'permission-review' } } as never,
          'integration-permission',
        )
        expect(result.behavior).toBe(behavior)
      })
    }
  }
})
