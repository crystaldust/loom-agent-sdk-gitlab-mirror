import { createHash, randomUUID } from 'crypto'
import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { getSessionId } from '../../bootstrap/state.js'
import { resolveHostSessionId } from '../../bootstrap/threadContext.js'
import type { LocalIntegrationRegistration } from '../../services/integrations/localRegistry.js'
import type {
  AdeTurnResult,
  IntegrationCapability,
  RemoteIntegrationInvoker,
  SubsessionActivity,
} from '../../services/integrations/types.js'
import { lazySchema } from '../../utils/lazySchema.js'
import type { PermissionResult } from '../../utils/permissions/PermissionResult.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import {
  attachToolDefinitionCacheLease,
  type ToolDefinitionCacheLease,
} from '../../utils/toolDefinitionCacheLease.js'
import { activityToMessage } from '../AdeSubsessionTool/AdeSubsessionTool.js'

const inputSchema = lazySchema(() =>
  z.strictObject({
    task: z.string().min(1),
    context: z.record(z.string(), z.unknown()).optional(),
    target: z.record(z.string(), z.unknown()).optional(),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const outputSchema = lazySchema(() =>
  z.strictObject({
    content: z.string(),
    stopReason: z.string().optional(),
    truncated: z.boolean(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

type LocalOptions = {
  source: 'local'
  registration: LocalIntegrationRegistration
  generation: number
  cacheLease?: ToolDefinitionCacheLease
}

type RemoteOptions = {
  source: 'remote'
  capability: IntegrationCapability
  remoteInvoker: RemoteIntegrationInvoker
  generation: number
  cacheLease?: ToolDefinitionCacheLease
}

export type CreateIntegrationToolOptions = LocalOptions | RemoteOptions

function definitionHash(capability: IntegrationCapability): string {
  return createHash('sha256')
    .update(
      jsonStringify({
        name: capability.name,
        summary: capability.summary,
        description: capability.description,
      }),
    )
    .digest('hex')
}

export function createIntegrationTool(options: CreateIntegrationToolOptions) {
  const capability =
    options.source === 'local' ? options.registration : options.capability
  const cacheKey = `integration:${options.source}:${capability.name}:${definitionHash(capability)}:${options.generation}`

  const tool = buildTool({
    name: capability.name,
    catalogSummary: capability.summary,
    searchHint: capability.summary,
    definitionCacheKey: cacheKey,
    isSessionDynamic: true,
    shouldDefer: true,
    maxResultSizeChars: 100_000,
    async description() {
      return capability.description
    },
    async prompt() {
      return capability.description
    },
    get inputSchema(): InputSchema {
      return inputSchema()
    },
    get outputSchema(): OutputSchema {
      return outputSchema()
    },
    isConcurrencySafe() {
      return false
    },
    isReadOnly() {
      return false
    },
    toAutoClassifierInput(input) {
      return jsonStringify(input)
    },
    async checkPermissions(): Promise<PermissionResult> {
      // 集成请求可以写入外部资源，交给统一权限链审批，不继承 buildTool 的 allow。
      return { behavior: 'passthrough', message: 'Integration operations require permission.' }
    },
    async call(input, context, _canUseTool, _parentMessage, onProgress) {
      const requestId = context.toolUseId
        ? createHash('sha256').update(jsonStringify([
            resolveHostSessionId() ?? getSessionId(), context.toolUseId,
          ])).digest('hex')
        : randomUUID()
      let activitySequence = 0
      const onActivity = onProgress
        ? (activity: SubsessionActivity) => {
            try {
              const message = activityToMessage(activity)
              if (!message) return
              onProgress({
                toolUseID: `integration_${++activitySequence}`,
                data: { type: 'agent_progress', message },
              })
            } catch {
              /* 活动可视化失败不破坏真实集成调用结果 */
            }
          }
        : undefined
      const result =
        options.source === 'local'
          ? await options.registration.invoke(requestId, input, {
              signal: context.abortController.signal,
              onActivity,
            })
          : await options.remoteInvoker.invoke(
              capability.name,
              requestId,
              input,
              { signal: context.abortController.signal, onActivity },
            )
      return { data: result }
    },
    renderToolUseMessage() {
      return null
    },
    mapToolResultToToolResultBlockParam(output, toolUseID) {
      return {
        type: 'tool_result',
        tool_use_id: toolUseID,
        content: jsonStringify(output),
      }
    },
  } satisfies ToolDef<InputSchema, AdeTurnResult>)
  return attachToolDefinitionCacheLease(tool, options.cacheLease)
}
