import { z } from 'zod/v4'
import { buildTool, type ToolDef } from '../../Tool.js'
import { logForDebugging } from '../../utils/debug.js'
import { lazySchema } from '../../utils/lazySchema.js'
import { jsonStringify } from '../../utils/slowOperations.js'
import { EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME } from './constants.js'
import {
  discoverExternalCapabilities,
  type ExternalCapabilitySearchOutput,
} from './routing.js'

const DESCRIPTION = `发现需要登录、组织授权或企业内网访问的外部系统能力。
公开网页、本地代码、文件、Git 和 Shell 请求不要调用本工具。
provider 只放系统/provider 的产品名、别名或低敏主机名；capability 只放用于同一 provider 内排序的简短业务对象/动作类别。不要放用户正文、URL 路径/query、token 或其他敏感信息。动作读写类型只通过 access 声明。
access 是发现路由提示，不是权限边界；写操作仍由最终能力及现有权限流程约束。
输出 toolSearchQuery 时，如果当前有 ToolSearch，按原样使用 select 查询；否则直接调用返回的匹配工具。
matches 为空时按 guidance 说明缺失条件；仅可在一次有依据的修正后重查，不得堆叠 provider 后缀或换词穷举。仍无匹配时停止搜索，明确该步骤未完成及所需条件，不得推断用户无权限。unknown access 不得为获得候选而改成 read。`

const inputSchema = lazySchema(() =>
  z.strictObject({
    provider: z.string().min(1).max(200),
    capability: z.string().min(1).max(200),
    access: z.enum(['read', 'write', 'unknown']),
    authorization: z.enum(['required', 'not_required', 'unknown']),
  }),
)
type InputSchema = ReturnType<typeof inputSchema>

const matchSchema = z.strictObject({
  toolName: z.string(),
  source: z.enum(['integration', 'mcp', 'generic']),
  summary: z.string(),
})

const outputSchema = lazySchema(() =>
  z.strictObject({
    matches: z.array(matchSchema).max(3),
    reason: z.enum([
      'dedicated_match',
      'generic_read_fallback',
      'unsupported_write',
      'no_available_capability',
    ]),
    toolSearchQuery: z.string().optional(),
    guidance: z.string().optional(),
  }),
)
type OutputSchema = ReturnType<typeof outputSchema>

function matchedSource(output: ExternalCapabilitySearchOutput): string {
  const sources = new Set(output.matches.map(match => match.source))
  if (sources.size === 0) return 'none'
  if (sources.size === 1) return output.matches[0]?.source ?? 'none'
  return 'mixed'
}

export const ExternalCapabilitySearchTool = buildTool({
  name: EXTERNAL_CAPABILITY_SEARCH_TOOL_NAME,
  alwaysLoad: true,
  maxResultSizeChars: 20_000,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  isOpenWorld: () => false,
  toAutoClassifierInput: () => '',
  async description() {
    return DESCRIPTION
  },
  async prompt() {
    return DESCRIPTION
  },
  get inputSchema(): InputSchema {
    return inputSchema()
  },
  get outputSchema(): OutputSchema {
    return outputSchema()
  },
  async call(input, { options: { tools } }) {
    const output = await discoverExternalCapabilities({ input, tools })
    logForDebugging(
      `[external_capability_search] candidateCount=${output.matches.length} matchedSource=${matchedSource(output)} reason=${output.reason} dedicatedMatch=${output.reason === 'dedicated_match'} genericFallback=${output.reason === 'generic_read_fallback'}`,
    )
    return { data: output }
  },
  renderToolUseMessage() {
    return null
  },
  userFacingName() {
    return 'External capability search'
  },
  mapToolResultToToolResultBlockParam(output, toolUseID) {
    return {
      type: 'tool_result',
      tool_use_id: toolUseID,
      content: jsonStringify(output),
    }
  },
} satisfies ToolDef<InputSchema, ExternalCapabilitySearchOutput>)
