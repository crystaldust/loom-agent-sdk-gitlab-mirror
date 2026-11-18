/**
 * ACP v2 入站载荷的宽进 Zod schema。
 *
 * 对齐上游容错约定（vendor/acp-v2/schema.json 的 x-deserialize-default-on-error 语义）：
 * - 可选字段畸形 → .catch(undefined) 降级为"省略"，不失败整条消息
 * - 判别值未知 → 落 __unknown__ 变体（对齐 v1 IR parseServerEventLenient 哲学）
 * - 三态 patch 约定：undefined=省略（不变）、null=清空、值=替换（v2 MaybeUndefined）
 * - 所有 object 用 .passthrough() 保留未知字段（_meta / 未来扩展原样保留）
 */
import { z } from "zod"

// ─── 三态工具 ────────────────────────────────────────────────────

export type TriState = "absent" | "null" | "value"

export function triState(v: unknown): TriState {
  if (v === undefined) return "absent"
  if (v === null) return "null"
  return "value"
}

// ─── ContentBlock ────────────────────────────────────────────────

const TextContentSchema = z.object({ type: z.literal("text"), text: z.string() }).passthrough()
const ImageContentSchema = z
  .object({
    type: z.literal("image"),
    data: z.string().catch(""),
    mimeType: z.string().catch(""),
    uri: z.string().nullish().catch(undefined),
  })
  .passthrough()
const AudioContentSchema = z.object({ type: z.literal("audio") }).passthrough()
const ResourceLinkSchema = z
  .object({ type: z.literal("resource_link"), uri: z.string(), name: z.string().catch("") })
  .passthrough()
const EmbeddedResourceSchema = z.object({ type: z.literal("resource") }).passthrough()

export type ContentBlock =
  | z.infer<typeof TextContentSchema>
  | z.infer<typeof ImageContentSchema>
  | z.infer<typeof AudioContentSchema>
  | z.infer<typeof ResourceLinkSchema>
  | z.infer<typeof EmbeddedResourceSchema>
  | { type: "__other__"; raw: unknown }

const KNOWN_CONTENT_SCHEMAS: Record<string, z.ZodTypeAny> = {
  text: TextContentSchema,
  image: ImageContentSchema,
  audio: AudioContentSchema,
  resource_link: ResourceLinkSchema,
  resource: EmbeddedResourceSchema,
}

export function parseContentBlock(raw: unknown): ContentBlock {
  const type =
    typeof raw === "object" && raw !== null ? (raw as { type?: unknown }).type : undefined
  if (typeof type === "string" && KNOWN_CONTENT_SCHEMAS[type]) {
    const parsed = KNOWN_CONTENT_SCHEMAS[type].safeParse(raw)
    if (parsed.success) return parsed.data as ContentBlock
  }
  return { type: "__other__", raw }
}

const ContentBlockLenient = z.unknown().transform(parseContentBlock)

/**
 * *_chunk 的 content 双方言归一化（2026-07-21 真机实测契约 §3）：
 * v2 服务端发单个 ContentBlock 对象；ade 服务端发 ContentBlock[]（实测 [{type:"text",text:"..."}]）。
 * 数组没有 `.type`，若直接走 parseContentBlock 会判别失败降级 __other__ → 文本整段丢失（真机 ade 主
 * 会话踩过）。统一归一化为数组，v2 单对象等价单元素数组，下游 contentBlocksText 拼接结果逐字节不变。
 */
export function parseContentBlockOrArray(raw: unknown): ContentBlock[] {
  if (Array.isArray(raw)) return raw.map(parseContentBlock)
  return [parseContentBlock(raw)]
}

const ContentBlockOrArrayLenient = z.unknown().transform(parseContentBlockOrArray)

// ─── ToolCall ────────────────────────────────────────────────────

export type ToolCallContent =
  | { type: "content"; content: ContentBlock }
  | { type: "diff"; path: string; oldText?: string | null; newText: string }
  | { type: "__other__"; raw: unknown }

export function parseToolCallContent(raw: unknown): ToolCallContent {
  if (typeof raw === "object" && raw !== null) {
    const obj = raw as Record<string, unknown>
    if (obj.type === "content") return { type: "content", content: parseContentBlock(obj.content) }
    if (obj.type === "diff" && typeof obj.path === "string" && typeof obj.newText === "string") {
      return {
        type: "diff",
        path: obj.path,
        oldText: typeof obj.oldText === "string" || obj.oldText === null ? obj.oldText : undefined,
        newText: obj.newText,
      }
    }
  }
  return { type: "__other__", raw }
}

export const ToolCallLocationSchema = z
  .object({ path: z.string(), line: z.number().nullish().catch(undefined) })
  .passthrough()
export type ToolCallLocation = z.infer<typeof ToolCallLocationSchema>

/** tool_call_update / tool_call_content_chunk 载荷（patch 字段三态，见文件头约定） */
export const ToolCallUpdateSchema = z
  .object({
    toolCallId: z.string(),
    title: z.string().nullable().optional().catch(undefined),
    kind: z.string().nullable().optional().catch(undefined),
    status: z.string().nullable().optional().catch(undefined),
    content: z.array(z.unknown()).nullable().optional().catch(undefined),
    locations: z.array(ToolCallLocationSchema).nullable().optional().catch(undefined),
    rawInput: z.unknown().optional(),
    rawOutput: z.unknown().optional(),
    _meta: z.record(z.unknown()).nullish().catch(undefined),
  })
  .passthrough()
export type ToolCallUpdate = z.infer<typeof ToolCallUpdateSchema>

// ─── SessionUpdate 各变体 ────────────────────────────────────────

const ContentChunkSchema = z
  .object({
    // 规范必填；宽进：缺失/畸形降级为 undefined，聚合器用合成 id 兜底
    messageId: z.string().optional().catch(undefined),
    // 双方言归一化为 ContentBlock[]（v2 单对象 / ade 数组，见 parseContentBlockOrArray 注释）
    content: ContentBlockOrArrayLenient,
  })
  .passthrough()

const WholeMessageSchema = z
  .object({
    messageId: z.string(),
    // 三态：undefined=不变 / null=清空 / 数组=整体替换
    content: z.array(ContentBlockLenient).nullable().optional().catch(undefined),
  })
  .passthrough()

const StateUpdateSchema = z
  .object({
    state: z.string(),
    stopReason: z.string().nullish().catch(undefined),
    // unstable_end_turn_token_usage：基线 schema 无此字段，出现时宽容消费（spec §10 白名单）
    usage: z
      .object({
        totalTokens: z.number().optional().catch(undefined),
        inputTokens: z.number().optional().catch(undefined),
        outputTokens: z.number().optional().catch(undefined),
        cachedReadTokens: z.number().nullish().catch(undefined),
        cachedWriteTokens: z.number().nullish().catch(undefined),
      })
      .passthrough()
      .nullish()
      .catch(undefined),
    _meta: z.record(z.unknown()).nullish().catch(undefined),
  })
  .passthrough()
export type StateUpdate = z.infer<typeof StateUpdateSchema>

const PlanEntrySchema = z
  .object({
    content: z.string(),
    priority: z.string().catch("medium"),
    status: z.string().catch("pending"),
  })
  .passthrough()
export type PlanEntry = z.infer<typeof PlanEntrySchema>

const PlanUpdateSchema = z
  .object({
    plan: z
      .object({
        type: z.string(),
        planId: z.string().optional().catch(undefined),
        entries: z.array(PlanEntrySchema).optional().catch(undefined),
      })
      .passthrough(),
  })
  .passthrough()

const AvailableCommandSchema = z
  .object({ name: z.string(), description: z.string().catch("") })
  .passthrough()
export type AvailableCommand = z.infer<typeof AvailableCommandSchema>

const AvailableCommandsUpdateSchema = z
  .object({ availableCommands: z.array(AvailableCommandSchema).catch([]) })
  .passthrough()

/** SessionConfigKind 经 serde flatten 平铺：select 项的 type/currentValue/options 在顶层 */
export const SessionConfigOptionSchema = z
  .object({
    configId: z.string(),
    name: z.string().catch(""),
    description: z.string().nullish().catch(undefined),
    category: z.string().nullish().catch(undefined),
    type: z.string().optional().catch(undefined),
    currentValue: z.string().optional().catch(undefined),
    options: z.unknown().optional(),
  })
  .passthrough()
export type SessionConfigOption = z.infer<typeof SessionConfigOptionSchema>

const ConfigOptionUpdateSchema = z
  .object({ configOptions: z.array(SessionConfigOptionSchema).catch([]) })
  .passthrough()

const SessionInfoUpdateSchema = z
  .object({
    title: z.string().nullable().optional().catch(undefined),
    updatedAt: z.string().nullable().optional().catch(undefined),
  })
  .passthrough()

const UsageUpdateSchema = z
  .object({
    used: z.number().catch(0),
    size: z.number().catch(0),
    cost: z
      .object({ amount: z.number(), currency: z.string().catch("USD") })
      .passthrough()
      .nullish()
      .catch(undefined),
  })
  .passthrough()

// ─── ParsedSessionUpdate union ───────────────────────────────────

export type ParsedSessionUpdate =
  | ({ sessionUpdate: "user_message_chunk" | "agent_message_chunk" | "agent_thought_chunk" } & z.infer<
      typeof ContentChunkSchema
    >)
  | ({ sessionUpdate: "user_message" | "agent_message" | "agent_thought" } & z.infer<
      typeof WholeMessageSchema
    >)
  | ({ sessionUpdate: "state_update" } & StateUpdate)
  | ({ sessionUpdate: "tool_call_update" } & ToolCallUpdate)
  | { sessionUpdate: "tool_call_content_chunk"; toolCallId: string; content: ToolCallContent }
  | ({ sessionUpdate: "plan_update" } & z.infer<typeof PlanUpdateSchema>)
  | ({ sessionUpdate: "available_commands_update" } & z.infer<typeof AvailableCommandsUpdateSchema>)
  | ({ sessionUpdate: "config_option_update" } & z.infer<typeof ConfigOptionUpdateSchema>)
  | ({ sessionUpdate: "session_info_update" } & z.infer<typeof SessionInfoUpdateSchema>)
  | ({ sessionUpdate: "usage_update" } & z.infer<typeof UsageUpdateSchema>)
  | { sessionUpdate: "__unknown__"; raw: unknown }

const ToolCallContentChunkSchema = z
  .object({ toolCallId: z.string(), content: z.unknown() })
  .passthrough()

const VARIANT_SCHEMAS: Record<string, z.ZodTypeAny> = {
  user_message_chunk: ContentChunkSchema,
  agent_message_chunk: ContentChunkSchema,
  agent_thought_chunk: ContentChunkSchema,
  user_message: WholeMessageSchema,
  agent_message: WholeMessageSchema,
  agent_thought: WholeMessageSchema,
  state_update: StateUpdateSchema,
  tool_call_update: ToolCallUpdateSchema,
  tool_call_content_chunk: ToolCallContentChunkSchema,
  plan_update: PlanUpdateSchema,
  available_commands_update: AvailableCommandsUpdateSchema,
  config_option_update: ConfigOptionUpdateSchema,
  session_info_update: SessionInfoUpdateSchema,
  usage_update: UsageUpdateSchema,
}

/**
 * session/update 的 params.update → ParsedSessionUpdate。
 * 未知 sessionUpdate 值、或已知变体缺必填字段 → __unknown__（上层计数，不 throw）。
 */
export function parseSessionUpdate(raw: unknown): ParsedSessionUpdate {
  const tag =
    typeof raw === "object" && raw !== null
      ? (raw as { sessionUpdate?: unknown }).sessionUpdate
      : undefined
  if (typeof tag !== "string" || !VARIANT_SCHEMAS[tag]) {
    return { sessionUpdate: "__unknown__", raw }
  }
  const parsed = VARIANT_SCHEMAS[tag].safeParse(raw)
  if (!parsed.success) return { sessionUpdate: "__unknown__", raw }
  if (tag === "tool_call_content_chunk") {
    const d = parsed.data as { toolCallId: string; content: unknown }
    return { sessionUpdate: tag, toolCallId: d.toolCallId, content: parseToolCallContent(d.content) }
  }
  // 变体 schema 均 .passthrough() 且不声明 sessionUpdate → 判别键已原样保留，免每帧 spread 复制
  return parsed.data as ParsedSessionUpdate
}

/** session/update notification 的完整 params */
export const SessionUpdateParamsSchema = z
  .object({ sessionId: z.string(), update: z.unknown() })
  .passthrough()

// ─── 握手 / 权限 ─────────────────────────────────────────────────

export const InitializeResponseSchema = z
  .object({
    protocolVersion: z.number(),
    info: z.object({ name: z.string().catch(""), version: z.string().catch("") }).passthrough().optional(),
    capabilities: z
      .object({
        session: z.record(z.unknown()).nullish().catch(undefined),
        auth: z.record(z.unknown()).nullish().catch(undefined),
        _meta: z.record(z.unknown()).nullish().catch(undefined),
      })
      .passthrough()
      .optional()
      .catch(undefined),
    // ade 方言字段（2026-07-21 真机实测契约 §2）：与 v2 的 capabilities.session 互斥，
    // 服务端要么给 capabilities.session（v2）要么给 agentCapabilities（ade），二者并存/皆无
    // 由 validateInitializeResponse(Ade) 的 fail-closed 分支处理，schema 层只做宽进保留。
    agentCapabilities: z.record(z.unknown()).nullish().catch(undefined),
    authMethods: z.array(z.unknown()).optional().catch(undefined),
    _meta: z
      .object({
        modelRoutingRevision: z.string().optional().catch(undefined),
        contextRestored: z.boolean().optional().catch(undefined),
      })
      .passthrough()
      .optional()
      .catch(undefined),
  })
  .passthrough()
export type InitializeResponse = z.infer<typeof InitializeResponseSchema>

/** 所有本地/远端 IntegrationTool 共用的输入边界；按工具调用传入的 JSON 严格拒绝额外路由字段。 */
export const IntegrationToolInputSchema = z
  .object({
    task: z.string(),
    context: z.record(z.unknown()).optional(),
    target: z.record(z.unknown()).optional(),
  })
  .strict()
export type IntegrationToolInput = z.infer<typeof IntegrationToolInputSchema>

// ─── ade 方言（adeworker 直连，2026-07-21 真机实测契约） ──────────

/** session/new 的 process_mode 枚举：空串等非法值服务端报 -32603 "is not a valid ProcessMode" */
export const AdeProcessModeSchema = z.enum(["default", "think_only", "deep_think"])
export type AdeProcessMode = z.infer<typeof AdeProcessModeSchema>

/**
 * ade session/new 出站请求体严出 schema（spec §1）。ade 无 vendor JSON Schema 快照（adeworker
 * 自有协议，不在 vendor/acp-v2 覆盖范围），故本包自建 zod schema 承担同等"严出"职责：
 * outbound-schema.test.ts 用它校验 buildSessionNewAde 产物字段齐全 + 类型合法，生产路径不重复校验。
 */
export const AdeSessionNewRequestSchema = z
  .object({
    user_session_id: z.string().min(1),
    workspace_id: z.string().min(1),
    // 会话归属用户（客户端先行字段，服务端改造同步进行中，见 buildSessionNewAde 注释）。
    // optional + min(1)：拿不到身份时 builder 整键省略而非发空串（空串会顶掉服务端自己的兜底归属），
    // 所以「不存在」合法、「存在但空」非法——与 project_id 的「空串照发」是有意的不同口径。
    user_id: z.string().min(1).optional(),
    ade_id: z.string().min(1),
    ade_role: z.string().min(1),
    // 允许空串（2026-07-21 真机实测：对 loom-dev adeworker 发 session/new 且 project_id 为空串，
    // 服务端接受并正常建会话）——未绑项目的 ADE / 老宿主缺省空串是合法场景，与子会话路径
    // （resources/icode/.../AdeSubsessionTool/types.ts SubsessionIdentity.project_id 注释）同口径。
    project_id: z.string(),
    client_type: z.literal("app"),
    process_mode: AdeProcessModeSchema,
    session_type: z.number(),
    title: z.string(),
    delegated_subagent: z.string().min(1).optional(),
  })
  .strict()
export type AdeSessionNewRequest = z.infer<typeof AdeSessionNewRequestSchema>

export const NewSessionResponseSchema = z
  .object({
    sessionId: z.string(),
    configOptions: z.array(SessionConfigOptionSchema).optional().catch(undefined),
  })
  .passthrough()
export type NewSessionResponse = z.infer<typeof NewSessionResponseSchema>

export const PermissionOptionSchema = z
  .object({ optionId: z.string(), name: z.string().catch(""), kind: z.string().catch("other") })
  .passthrough()
export type PermissionOption = z.infer<typeof PermissionOptionSchema>

export const RequestPermissionParamsSchema = z
  .object({
    sessionId: z.string(),
    title: z.string().catch(""),
    description: z.string().nullish().catch(undefined),
    subject: z
      .object({ type: z.string(), toolCall: ToolCallUpdateSchema.optional().catch(undefined) })
      .passthrough()
      .nullish()
      .catch(undefined),
    options: z.array(PermissionOptionSchema).catch([]),
  })
  .passthrough()
export type RequestPermissionParams = z.infer<typeof RequestPermissionParamsSchema>
