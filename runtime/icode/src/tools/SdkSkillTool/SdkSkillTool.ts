import { z } from 'zod/v4'
import { SKILL_NAME_PATTERN } from '../../../../../src/skillsStore.js'
import { currentThreadId } from '../../bootstrap/threadContext.js'
import { getDirectProviderThreadState } from '../../cli/directProviderState.js'
import { scanSdkResource } from '../../cli/sdkResourceScan.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'

export const SDK_SKILL_TOOL_NAME = 'Skill'

const inputSchema = lazySchema(() =>
  z.object({
    skill: z.string().min(1).describe('The name of the skill to load (e.g. "code-review")'),
    args: z.string().optional().describe('Optional arguments for the skill'),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    ok: z.boolean(),
    skill: z.string(),
    content: z.string().optional(),
    error: z.string().optional(),
    bytesRead: z.number().optional(),
    truncated: z.boolean().optional(),
  }),
)

type Input = z.infer<ReturnType<typeof inputSchema>>
type Output = z.infer<ReturnType<typeof outputSchema>>

export const SdkSkillTool = buildTool({
  name: SDK_SKILL_TOOL_NAME,
  searchHint: 'Load a read-only local workflow skill by name before following its instructions',
  maxResultSizeChars: 40_000,
  async description() {
    return 'Load the full Markdown instructions of a configured local skill by name.'
  },
  async prompt() {
    return [
      'Use `Skill` to load a configured local skill listed in `<available_skills>` when it matches the user request.',
      'Pass `skill` with the exact skill name (and optional `args`).',
      'Never fabricate or assume skill instructions without invoking this tool first.',
    ].join('\n')
  },
  get inputSchema() {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },
  isConcurrencySafe() {
    return true
  },
  isReadOnly() {
    return true
  },
  async checkPermissions(input) {
    return { behavior: 'allow', updatedInput: input }
  },
  async call(input: Input, context) {
    const threadId = currentThreadId()
    const dpState = getDirectProviderThreadState(threadId)
    const rawName = input.skill.trim().replace(/^\/+/, '')

    if (!SKILL_NAME_PATTERN.test(rawName)) {
      return {
        data: {
          ok: false,
          skill: rawName,
          error: `Invalid skill name "${input.skill}"`,
        },
      }
    }

    const entry = dpState?.activeSkillCatalog?.get(rawName)
    if (!entry) {
      return {
        data: {
          ok: false,
          skill: rawName,
          error: `Unknown skill "${rawName}". Choose one of the skills listed in <available_skills>.`,
        },
      }
    }

    if (entry.disableModelInvocation) {
      return {
        data: {
          ok: false,
          skill: rawName,
          error: `Skill "${rawName}" has disable-model-invocation enabled and can only be triggered explicitly by the host.`,
        },
      }
    }

    try {
      const signal = context.abortController.signal
      const loaded = await scanSdkResource('skill_body', { entry, args: input.args }, {
        signal, protectedState: dpState, threadId,
      })
      signal.throwIfAborted()

      dpState?.emit?.({
        type: 'skill_invoked',
        name: entry.name,
        skillDir: entry.skillDir,
        skillFile: entry.skillFile,
        trigger: 'model',
      })

      return {
        data: {
          ok: true,
          skill: entry.name,
          content: loaded.content,
          bytesRead: loaded.bytesRead,
          truncated: loaded.truncated,
        },
      }
    } catch (err) {
      return {
        data: {
          ok: false,
          skill: entry.name,
          error: `skills_unavailable: Failed to read skill "${entry.name}": ${err instanceof Error ? err.message : String(err)}`,
        },
      }
    }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (!output.ok) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        is_error: true,
        content: output.error ?? `Failed to load skill "${output.skill}"`,
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: output.content ?? `Loaded skill "${output.skill}"`,
    }
  },
} satisfies ToolDef<ReturnType<typeof inputSchema>, Output>)
