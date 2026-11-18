import { normalizeToolSchema } from './toolSchemaDialect.js'
import { tunnelLog } from './tunnelLog.js'

/** 语义缺口红线（spec §5）：无 OpenAI 标准承载的 Anthropic 专有字段显式降级——剥离 + 记录，禁止静默丢弃。
 *  经 tunnelLog 默认落盘（此前只有 DEBUG 可见）；同一字段每 60s 一条，防高频请求刷屏。 */
function noteDropped(what: string): void {
  tunnelLog('llm_tunnel_dialect_drift', { what: `outbound dropped (no OpenAI carrier): ${what}` }, { level: 'warn', throttleKey: `drift:${what}` })
}

/** 出向转换选项（productionization design §4）：cache_control 承载受服务端能力广告门控。 */
export interface OutboundOptions {
  /** true=按扩展字段原位携带 cache_control 透传上游（服务端广告 llmTunnelCacheControl）；false=现状剥离+记录 */
  carryCacheControl?: boolean
}

/** 无 cache_control / 已剥离时的共享空补丁：`...NO_PATCH` 展开为空，避免默认路径每块新建 `{}`。 */
const NO_PATCH: Record<string, unknown> = Object.freeze({})

/** cache_control 处置：carry → 原位保留进 OpenAI 载体（扩展字段，网关透传上游）；否则剥离 + 记录。
 *  返回要合并进载体的补丁对象（NO_PATCH = 无 cache_control 或已剥离，共享不分配）。默认路径字节不变。 */
function cacheControlPatch(block: any, carry: boolean, where: string): Record<string, unknown> {
  if (!block || typeof block !== 'object' || !block.cache_control) return NO_PATCH
  if (carry) return { cache_control: block.cache_control }
  noteDropped(where)
  return NO_PATCH
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => (b && typeof b === 'object' && (b as any).type === 'text' && typeof (b as any).text === 'string' ? (b as any).text : ''))
    .join('')
}

/** 语义有损的规则（放宽约束 / 丢信息）—— 逐工具落 warn；其余是等价改写，合并成一条 info */
const LOSSY_SCHEMA_RULES = new Set([
  'r0.root-replaced',
  'r0.root-force-object',
  'r2.bool-false-prop',
  'r2.bool-false-items',
  'r2.bool-false-slot',
  'r2.bool-false-branch',
  'r2.bool-false-orphan',
  'r2.non-object',
  'r4.drop-conditional',
  'r4.allof-non-object',
  'r4.allof-property-conflict',
  'r4.allof-false',
  'r4.empty-anyof',
  'r6.unresolvable',
  'r6.strip-siblings',
  'r7.max-depth',
  'r7.max-nodes',
  'r7.object-cycle',
  'r8.any-fallback',
])

/** 逃生口（spec §4）：只有精确 `off` 关闭，未设置 / 空串 / 乱值一律走 lws1 —— 默认必须是安全档。
 *  惰性求值一次后缓存：热路径不读 env，也避免同一进程内行为中途漂移（golden 对拍依赖这条）。 */
let dialectEnabledCache: boolean | null = null
function dialectEnabled(): boolean {
  if (dialectEnabledCache === null) {
    dialectEnabledCache = String(process.env.LOOM_TOOL_SCHEMA_DIALECT ?? '').trim().toLowerCase() !== 'off'
  }
  return dialectEnabledCache
}

/**
 * 测试切档用：改 env 后重新 import 在 bun 里不可靠（模块缓存），显式清缓存。
 *
 * ⚠️ 必须连 schemaMemo 一起丢：只清档位开关的话，同一个 schema 对象在切档前被记忆化过，
 * 切档后仍会命中旧结果 —— 用例看着过了，实际测的是上一档的产物。
 */
export function __resetToolSchemaDialectCacheForTest(): void {
  dialectEnabledCache = null
  schemaMemo = new WeakMap<object, unknown>()
}

/** FNV-1a 32 位。只用于日志里替代 MCP 工具名，不做任何安全用途 */
function shortHash(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 内置工具名是公开常量，记真名；MCP 工具名含用户配置的 server 名，只记 hash */
function toolLabel(name: unknown): string {
  const raw = typeof name === 'string' ? name : '<unnamed>'
  return raw.startsWith('mcp__') ? `mcp:${shortHash(raw)}` : raw
}

function noteSchemaNormalized(name: unknown, hits: Readonly<Record<string, number>>): void {
  try {
    const rules = Object.keys(hits)
    if (rules.length === 0) return
    const lossy = rules.some((r) => LOSSY_SCHEMA_RULES.has(r))
    tunnelLog(
      'llm_tunnel_tool_schema_normalized',
      { tool: toolLabel(name), hits },
      {
        level: lossy ? 'warn' : 'info',
        // 等价改写按**规则组合**分桶，不能用固定 key。
        //
        // 固定 key 的实测后果（2026-08-05 真机 loom-cli 探针）：28 个内置工具里 25 个只命中
        // r1.meta，第一个工具发完就把 60s 窗口占满，SendMessage 的 r4.flatten / ExitPlanMode 的
        // r5.drop-empty / AskUserQuestion 的 r7.add-properties 全被合并掉 —— 最常见的规则把最该
        // 看见的规则挤没了，整个可观测性等于只剩一行 {r1.meta:1}。
        //
        // 按组合分桶后：25 个纯 r1.meta 的仍合成一行（降噪目标不变），每种独特组合各一行
        // （组合数天然有界，不会退化成逐工具）。有损的仍逐工具落，那里要的就是「哪个工具丢了什么」。
        throttleKey: lossy ? `schema:${toolLabel(name)}` : `schema:${[...rules].sort().join(',')}`,
      },
    )
  } catch {
    // 日志副作用一律 fail-safe：观测不能把出向转换带崩
  }
}

function noteSchemaError(name: unknown, e: unknown): void {
  try {
    tunnelLog(
      'llm_tunnel_tool_schema_error',
      { tool: toolLabel(name), what: e instanceof Error ? e.message : String(e) },
      { level: 'error', throttleKey: `schema-error:${toolLabel(name)}` },
    )
  } catch {
    // 同上
  }
}

/**
 * 归一化结果按 `input_schema` 的**对象引用**记忆化。
 *
 * 成立前提（utils/api.ts:217）：per-request overlay 里 `input_schema: base.input_schema` 传的是
 * 引用，而 `base` 进了 getToolSchemaCache() —— 同一会话内同一工具的 schema 是同一个对象。
 * 于是每工具每会话只算一次，且同一份 schema 每次产出**同一个对象引用**，
 * `JSON.stringify` 字节必然相同 —— anthropicToOpenAiRequest 的「同输入字节稳定」契约靠这条保住。
 */
let schemaMemo = new WeakMap<object, unknown>()

function normalizedParameters(inputSchema: unknown, name: unknown): unknown {
  if (!dialectEnabled()) return inputSchema
  const memoKey = inputSchema !== null && typeof inputSchema === 'object' ? (inputSchema as object) : null
  if (memoKey !== null) {
    const hit = schemaMemo.get(memoKey)
    if (hit !== undefined) return hit
  }
  let out: unknown = inputSchema
  try {
    const { schema, hits } = normalizeToolSchema(inputSchema)
    out = schema
    noteSchemaNormalized(name, hits)
  } catch (e) {
    // 归一化是改善性旁路：它失败时正确的行为是退回本改动前的行为（原样发，可能 400），
    // 而不是让整个请求在客户端就挂掉 —— 后者对 Claude 用户是**新增**的故障面。
    noteSchemaError(name, e)
  }
  // 失败结果也进 memo：否则每个请求都会重跑一次必然失败的归一化并重复记一次日志
  if (memoKey !== null) schemaMemo.set(memoKey, out)
  return out
}

function toOpenAiTool(t: any): Record<string, unknown> {
  return {
    type: 'function',
    function: { name: t.name, description: t.description, parameters: normalizedParameters(t.input_schema, t.name) },
  }
}

function toOpenAiToolChoice(tc: any): unknown {
  if (tc?.type === 'none') return 'none'
  if (tc?.type === 'auto') return 'auto'
  if (tc?.type === 'any') return 'required'
  if (tc?.type === 'tool') return { type: 'function', function: { name: tc.name } }
  noteDropped(`tool_choice type ${String(tc?.type)}`)
  return 'auto'
}

/**
 * 检查单条 user 消息是否包含 tool_result 块。
 * 连续多条含 tool_result 的 user 消息需先统一发射全部 role:tool 消息，再追加合成的工具图片 role:user 消息，
 * 确保不会打断 assistant.tool_calls -> role:tool 的连续配对序列（spec 2026-11-09 §5.2）。
 */
function userMessageHasToolResult(content: unknown): boolean {
  return Array.isArray(content) && content.some((b) => b && typeof b === 'object' && (b as any).type === 'tool_result')
}

function pushUserParts(parts: Array<Record<string, unknown>>, out: Array<Record<string, unknown>>): void {
  // 单 text 且未携带 cache_control 时折叠为 string（保持默认字节形状）；携带了扩展字段则保留 parts 形态
  if (parts.length === 1 && parts[0].type === 'text' && !parts[0].cache_control) {
    out.push({ role: 'user', content: parts[0].text })
  } else if (parts.length > 0) {
    out.push({ role: 'user', content: parts })
  }
}

/** user 消息拆解（无 tool_result 的单条路径）：text/image 块聚合为一条 user 消息。 */
function convertPlainUserMessage(content: unknown, out: Array<Record<string, unknown>>, carry: boolean): void {
  if (typeof content === 'string') {
    out.push({ role: 'user', content })
    return
  }
  if (!Array.isArray(content)) return
  const parts: Array<Record<string, unknown>> = []
  for (const b of content as any[]) {
    if (!b || typeof b !== 'object') continue
    const cc = cacheControlPatch(b, carry, 'cache_control')
    switch (b.type) {
      case 'text':
        parts.push({ type: 'text', text: b.text, ...cc })
        break
      case 'image':
        if (b.source?.type === 'base64') {
          parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` }, ...cc })
        } else {
          noteDropped(`image source ${String(b.source?.type)}`)
        }
        break
      default:
        noteDropped(`user block ${String(b.type)}`)
    }
  }
  pushUserParts(parts, out)
}

/**
 * 连续 user 消息批次拆解（含至少一个 tool_result 块，spec 2026-11-09 §5.2）：
 * 1. 先按序产出批次内全部 `role: "tool"` 消息，维持与前序 `assistant.tool_calls` 的连续配对；
 * 2. 若 `tool_result.content` 内含 base64 `image` 块，不作为无法传输媒体丢弃，而是提取到全部
 *    `role: "tool"` 之后的合成 `role: "user"` 消息中（带 `tool_call_id` 与 `is_error` 归属前缀），
 *    同时在对应 `role: "tool"` 消息中保留关联说明，满足非空约束；
 * 3. `document`（PDF）及非 base64 图片等其余非文本块维持现有占位降级逻辑；
 * 4. 最后按序追加原 user 消息中的普通用户文本/图片块。
 */
function convertToolResultUserBatch(
  userContents: readonly unknown[],
  out: Array<Record<string, unknown>>,
  carry: boolean,
): void {
  const toolMessages: Array<Record<string, unknown>> = []
  const extractedToolImageParts: Array<Record<string, unknown>> = []
  const trailingUserMessages: Array<Record<string, unknown>> = []

  for (const content of userContents) {
    if (typeof content === 'string') {
      trailingUserMessages.push({ role: 'user', content })
      continue
    }
    if (!Array.isArray(content)) continue
    const parts: Array<Record<string, unknown>> = []
    for (const b of content as any[]) {
      if (!b || typeof b !== 'object') continue
      const cc = cacheControlPatch(b, carry, 'cache_control')
      switch (b.type) {
        case 'tool_result': {
          const text = textOf(b.content)
          const toolUseId = String(b.tool_use_id ?? '')
          let extractedImages = 0
          let droppedMedia = 0
          let droppedOther = 0
          const currentToolImages: Array<Record<string, unknown>> = []
          if (Array.isArray(b.content)) {
            for (const inner of b.content as any[]) {
              if (!inner || typeof inner !== 'object' || inner.type === 'text') continue
              if (inner.type === 'image' && inner.source?.type === 'base64') {
                const innerCc = cacheControlPatch(inner, carry, 'cache_control')
                currentToolImages.push({
                  type: 'image_url',
                  image_url: { url: `data:${inner.source.media_type};base64,${inner.source.data}` },
                  ...innerCc,
                })
                extractedImages++
                continue
              }
              noteDropped(`tool_result block ${String(inner.type)}`)
              if (inner.type === 'image' || inner.type === 'document') droppedMedia++
              else droppedOther++
            }
          }
          if (currentToolImages.length > 0) {
            extractedToolImageParts.push(
              {
                type: 'text',
                text: `[工具结果图片 | tool_call_id: ${toolUseId}${b.is_error === true ? ' | error' : ''}]`,
              },
              ...currentToolImages,
            )
          }
          let withPlaceholder = text
          if (extractedImages > 0) {
            const attachedNote = `[图片：共 ${extractedImages} 张工具返回图片已附在后续用户消息中（tool_call_id: ${toolUseId}）]`
            withPlaceholder = `${withPlaceholder}${withPlaceholder ? '\n' : ''}${attachedNote}`
          }
          if (droppedMedia > 0) {
            withPlaceholder = `${withPlaceholder}${withPlaceholder ? '\n' : ''}[图片：共 ${droppedMedia} 项媒体内容，当前通道无法传输，模型看不到其像素内容]`
          } else if (withPlaceholder === '' && droppedOther > 0) {
            withPlaceholder = `[工具结果：共 ${droppedOther} 项非文本内容，当前通道无法传输]`
          } else if (withPlaceholder === '' && Array.isArray(b.content) && b.content.length === 0) {
            withPlaceholder = '[工具结果为空]'
          }
          toolMessages.push({
            role: 'tool',
            tool_call_id: b.tool_use_id,
            content: b.is_error === true ? `[error] ${withPlaceholder}` : withPlaceholder,
            ...cc,
          })
          break
        }
        case 'text':
          parts.push({ type: 'text', text: b.text, ...cc })
          break
        case 'image':
          if (b.source?.type === 'base64') {
            parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` }, ...cc })
          } else {
            noteDropped(`image source ${String(b.source?.type)}`)
          }
          break
        default:
          noteDropped(`user block ${String(b.type)}`)
      }
    }
    pushUserParts(parts, trailingUserMessages)
  }

  for (const tm of toolMessages) out.push(tm)
  if (extractedToolImageParts.length > 0) {
    out.push({ role: 'user', content: extractedToolImageParts })
  }
  for (const um of trailingUserMessages) out.push(um)
}

function convertAssistantMessage(content: unknown, out: Array<Record<string, unknown>>, carry: boolean): void {
  if (typeof content === 'string') {
    out.push({ role: 'assistant', content })
    return
  }
  if (!Array.isArray(content)) return
  let text = ''
  const toolCalls: Array<Record<string, unknown>> = []
  let msgCache: Record<string, unknown> = {}
  for (const b of content as any[]) {
    if (!b || typeof b !== 'object') continue
    // assistant 内容折叠为 text + tool_calls，无 per-part 结构承载 cache_control——挂到消息级
    const cc = cacheControlPatch(b, carry, 'cache_control')
    if (cc.cache_control) msgCache = cc
    switch (b.type) {
      case 'text':
        text += b.text
        break
      case 'tool_use':
        toolCalls.push({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } })
        break
      case 'thinking':
      case 'redacted_thinking':
        noteDropped(b.type)
        break
      default:
        noteDropped(`assistant block ${String(b.type)}`)
    }
  }
  const msg: Record<string, unknown> = { role: 'assistant', content: text, ...msgCache }
  if (toolCalls.length > 0) msg.tool_calls = toolCalls
  out.push(msg)
}

/** system 消息：默认折叠为 string（字节不变）；carry 且有 cache_control 块 → parts 形态保留扩展字段。 */
function buildSystemMessage(sys: unknown, carry: boolean): Record<string, unknown> | null {
  const text = textOf(sys)
  if (!text) return null
  if (Array.isArray(sys)) {
    const cached = (sys as any[]).find((b) => b && typeof b === 'object' && (b as any).cache_control)
    if (cached) {
      if (carry) return { role: 'system', content: [{ type: 'text', text, cache_control: cached.cache_control }] }
      noteDropped('cache_control (system)')
    }
  }
  return { role: 'system', content: text }
}

// 语义缺口红线（spec §5）：allowlist 之外的顶层字段（如 output_config / speed / context_management /
// 未来新增参数）无 OpenAI 标准承载，显式降级 + 记录，不静默丢弃
const HANDLED_KEYS = new Set([
  'model', 'system', 'messages', 'max_tokens', 'temperature', 'top_p',
  'stop_sequences', 'tools', 'tool_choice', 'stream', 'metadata',
])

/** Anthropic Messages 请求体 → OpenAI Chat Completions 请求体（spec §5 出向）。纯函数、同输入字节稳定。
 *  opts.carryCacheControl 由服务端能力广告驱动（productionization design §4），缺省 false = 现状剥离。 */
export function anthropicToOpenAiRequest(req: Record<string, unknown>, opts?: OutboundOptions): Record<string, unknown> {
  const carry = opts?.carryCacheControl === true
  const messages: Array<Record<string, unknown>> = []
  const systemMsg = buildSystemMessage((req as any).system, carry)
  if (systemMsg) messages.push(systemMsg)
  const rawMessages = ((req as any).messages ?? []) as any[]
  for (let i = 0; i < rawMessages.length; ) {
    const m = rawMessages[i]
    if (m?.role === 'user') {
      let j = i + 1
      let hasToolResult = userMessageHasToolResult(m.content)
      while (j < rawMessages.length && rawMessages[j]?.role === 'user') {
        if (userMessageHasToolResult(rawMessages[j].content)) hasToolResult = true
        j++
      }
      if (hasToolResult) {
        const batchContents: unknown[] = []
        for (let k = i; k < j; k++) batchContents.push(rawMessages[k].content)
        convertToolResultUserBatch(batchContents, messages, carry)
      } else {
        for (let k = i; k < j; k++) convertPlainUserMessage(rawMessages[k].content, messages, carry)
      }
      i = j
      continue
    }
    if (m?.role === 'assistant') convertAssistantMessage(m.content, messages, carry)
    i++
  }

  const out: Record<string, unknown> = { model: (req as any).model, messages }
  if (typeof req.max_tokens === 'number') out.max_tokens = req.max_tokens
  if (typeof req.temperature === 'number') out.temperature = req.temperature
  if (typeof req.top_p === 'number') out.top_p = req.top_p
  if (Array.isArray(req.stop_sequences) && req.stop_sequences.length > 0) out.stop = req.stop_sequences
  if (Array.isArray(req.tools) && (req.tools as unknown[]).length > 0) out.tools = (req.tools as any[]).map(toOpenAiTool)
  if (req.tool_choice) out.tool_choice = toOpenAiToolChoice(req.tool_choice)
  const metadata = (req as any).metadata
  if (metadata && typeof metadata === 'object' && typeof metadata.user_id === 'string' && metadata.user_id) {
    out.user = metadata.user_id
  }
  out.stream = req.stream === true
  if (req.stream === true) out.stream_options = { include_usage: true }
  for (const key of Object.keys(req)) {
    if (!HANDLED_KEYS.has(key)) noteDropped(`request param ${key}`)
  }
  return out
}
