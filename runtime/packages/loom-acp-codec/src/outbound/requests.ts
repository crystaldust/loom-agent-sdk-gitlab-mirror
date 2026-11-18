/**
 * 出站构造器：SessionLike 调用 → ACP v2 方法帧（spec §7.3）。
 *
 * 严出：这些构造产物在 dev/test 下过 vendor schema 校验（golden gate），
 * 生产路径不重复校验（性能），改字段必须过 outbound-schema 测试。
 */
import { ACP_PROTOCOL_VERSION } from "../version"
import { modeToValueId } from "../modeMapping"
import type { SessionConfigOption } from "../wire/schemas"
import type { InitializeResponse, AdeProcessMode } from "../wire/schemas"
import type { IntegrationToolInput } from "../wire/integrationCapabilities"

export interface MethodCall {
  method: string
  params?: unknown
}

export interface ClientInfo {
  name: string
  version: string
}

export interface AdeRouteReload {
  modelRoutingRevision: string
  preserveContext: boolean
}

export type InitializeContext = {
  sessionId?: string
  modelRoutingRevision?: string
  routeReload?: AdeRouteReload
}

function sessionIdMeta(context?: InitializeContext): Record<string, string> {
  const sessionId = context?.sessionId
  return sessionId?.trim() ? { sessionId } : {}
}

function modelRoutingMeta(context?: InitializeContext): Record<string, unknown> {
  const revision = context?.modelRoutingRevision?.trim()
  const routeReload = context?.routeReload
  const normalizedRouteReload = routeReload
    ? { ...routeReload, modelRoutingRevision: routeReload.modelRoutingRevision.trim() }
    : undefined
  return {
    ...(revision ? { modelRoutingRevision: revision } : {}),
    ...(normalizedRouteReload ? { routeReload: normalizedRouteReload } : {}),
  }
}

export function buildInitialize(info: ClientInfo, context?: InitializeContext): MethodCall {
  return {
    method: "initialize",
    params: {
      protocolVersion: ACP_PROTOCOL_VERSION,
      // v2：info 必填（Implementation），capabilities 基线空对象（fs/terminal 已从协议删除）
      info: { name: info.name, version: info.version },
      capabilities: {},
      // ade 服务端必填扩展（2026-07-07 loom-dev 实测：缺失回 -32602 "Service mode not specified"）：
      // ServiceMode 枚举 "LLM"|"Agent"，loom 客户端全部场景走服务端 agent 执行 → 恒 Agent。
      // _meta 是 ACP 官方扩展位，纯 v2 服务端按规范忽略未知键，不构成破坏。
      _meta: { serviceMode: "Agent", ...sessionIdMeta(context), ...modelRoutingMeta(context) },
    },
  }
}

export type InitializeValidation =
  | { ok: true; sessionCapabilities: Record<string, unknown> }
  | { ok: false; reason: "version_mismatch" | "no_session_capability" | "no_agent_capabilities"; detail: string }

/** fail-closed 握手校验（spec §10）：protocolVersion 必须 =2，capabilities.session 必须存在 */
export function validateInitializeResponse(resp: InitializeResponse): InitializeValidation {
  if (resp.protocolVersion !== ACP_PROTOCOL_VERSION) {
    return {
      ok: false,
      reason: "version_mismatch",
      detail: `agent protocolVersion=${resp.protocolVersion}, client requires ${ACP_PROTOCOL_VERSION}`,
    }
  }
  const session = resp.capabilities?.session
  if (session === undefined || session === null) {
    // v2 能力对象语义：省略/null = 不支持 session/*（spec §6）
    return { ok: false, reason: "no_session_capability", detail: "agent does not advertise capabilities.session" }
  }
  return { ok: true, sessionCapabilities: session as Record<string, unknown> }
}

/**
 * ade 方言握手校验（2026-07-21 真机实测契约 §2，fail-closed，独立 strict 分支——防止 v2/ade
 * 交叉放行，参考 icode AdeSubsessionTool/acpClient.ts:475-500 的双方言各自 strict 校验注释）：
 * protocolVersion 必须 =2；ade 用 agentCapabilities（非 v2 的 capabilities.session）广播能力，
 * 必须为非空对象。v2 形响应（只有 capabilities.session、无 agentCapabilities）在本分支下即
 * no_agent_capabilities 拒绝，不会被误判通过。
 */
export function validateInitializeResponseAde(resp: InitializeResponse): InitializeValidation {
  if (resp.protocolVersion !== ACP_PROTOCOL_VERSION) {
    return {
      ok: false,
      reason: "version_mismatch",
      detail: `agent protocolVersion=${resp.protocolVersion}, client requires ${ACP_PROTOCOL_VERSION}`,
    }
  }
  const agentCapabilities = resp.agentCapabilities
  if (typeof agentCapabilities !== "object" || agentCapabilities === null || Array.isArray(agentCapabilities)) {
    return { ok: false, reason: "no_agent_capabilities", detail: "ade agent does not advertise agentCapabilities" }
  }
  return { ok: true, sessionCapabilities: agentCapabilities as Record<string, unknown> }
}

export function buildSessionNew(cwd: string): MethodCall {
  // v2 下 mcpServers 可选（服务端 agent 自带工具面，客户端不注入 MCP）
  // ❌ 不带 client_type（2026-07-23 评审结论）：本构造器面向标准 ACP v2 agent，而 client_type 是
  // adeworker 的会话归属字段，两边都没有消费方——标准 v2 agent 不认识它；adeworker 的
  // `_handle_new_session` 读顶层 `workspace_id`，v2 帧顶层只有 cwd，会先炸在
  // -32602 "Session/new workspace_id is empty"，压根走不到读 client_type 那步。
  // 面向 adeworker 的建会话帧是 ade 方言（buildSessionNewAde，顶层 snake_case）与 REST /session/create。
  return { method: "session/new", params: { cwd } }
}

/** ade session/new 顶层 snake_case 必填字段（2026-07-21 真机实测契约 §1）。
 *  ade_role 缺失 → 服务端 -32603 "[AdeFactory] ADE role  未注册!"；
 *  process_mode 非法枚举（含空串）→ -32603 "'' is not a valid ProcessMode"，故用联合类型钉死取值。 */
export interface AdeSessionNewParams {
  userSessionId: string
  /** 会话归属用户（connect query 的 user_id 同源）。空串 = 拿不到身份，出参里整键省略（见下）。 */
  userId: string
  workspaceId: string
  adeId: string
  adeRole: string
  projectId: string
  processMode: AdeProcessMode
  sessionType: number
  title: string
  modelRoutingRevision?: string
  delegatedSubagent?: string
}

/** ade 方言 session/new 变体：顶层 snake_case + 固定 client_type="app"（v2 的 buildSessionNew 不受影响）。 */
export function buildSessionNewAde(params: AdeSessionNewParams): MethodCall {
  return {
    method: "session/new",
    params: {
      user_session_id: params.userSessionId,
      workspace_id: params.workspaceId,
      // user_id：会话归属字段，与 REST /session/create payload 同口径（顶层 snake_case）。
      // ⚠️ 客户端先行字段：可见的 adeworker 分支还写死 user_id=workspace_metadata.user_id、不读本键，
      // 服务端改造同步进行中（同 session_type=MAIN(3) 的先例，spec 2026-07-23 §user_id 节）。
      // 空则整键省略，不发空串——服务端登记后若按「取到即用」实现，空串会顶掉它自己的兜底归属。
      // 四条建会话路径同口径，drift gate test/shared/sessionNewUserId.contract.test.ts。
      ...(params.userId ? { user_id: params.userId } : {}),
      ade_id: params.adeId,
      ade_role: params.adeRole,
      project_id: params.projectId,
      client_type: "app",
      process_mode: params.processMode,
      session_type: params.sessionType,
      title: params.title,
      ...(params.delegatedSubagent ? { delegated_subagent: params.delegatedSubagent } : {}),
      ...(params.modelRoutingRevision?.trim()
        ? { model_routing_revision: params.modelRoutingRevision.trim() }
        : {}),
    },
  }
}

export function buildSessionLoad(sessionId: string, cwd: string): MethodCall {
  return { method: "session/load", params: { sessionId, cwd } }
}

export function buildSessionResume(sessionId: string, cwd: string): MethodCall {
  return { method: "session/resume", params: { sessionId, cwd } }
}

export function buildSessionClose(sessionId: string): MethodCall {
  return { method: "session/close", params: { sessionId } }
}

export interface ImageAttachment {
  mediaType: string
  base64: string
}

export interface SkillResourceLink {
  type: "resource_link"
  name: string
  uri: string
  _meta: { sourceType: "skill" }
}

/** skill resource_link 构造 SSOT（codec/宿主侧）：ACP v2 baseline ContentBlock，出站不需能力协商。
 *  字段与内核 AskKnowledgeBaseTool/skillLink.ts 靠 wire-contract fixture（prompt-skill.json）钉等价，
 *  改任一侧字段必须同步另一侧 + fixture（spec docs/specs/2026-07-07-expert-mode-skill-resource-link-design.md §3.1）。 */
export function buildSkillResourceLink(name: string): SkillResourceLink {
  return { type: "resource_link", name, uri: `skill:${name}`, _meta: { sourceType: "skill" } }
}

export interface BuiltPrompt {
  call: MethodCall
  /** 因能力未广告被丢弃的附件数（宿主据此提示，spec §7.3 send 行） */
  droppedImages: number
}

/**
 * session/prompt。image 受 session.prompt.image 能力门控（v2 能力对象化：
 * sessionCapabilities.prompt 为对象且其 image 为 true 才发图）。
 * resourceLinks（skill 引用等）是 baseline ContentBlock，不受能力门控，追加在 text 之后、image 之前。
 */
export function buildPrompt(
  sessionId: string,
  text: string,
  images: ImageAttachment[] | undefined,
  sessionCapabilities: Record<string, unknown> | undefined,
  extra?: { resourceLinks?: SkillResourceLink[]; modelRoutingRevision?: string },
): BuiltPrompt {
  const prompt: unknown[] = [{ type: "text", text }]
  if (extra?.resourceLinks) prompt.push(...extra.resourceLinks)
  let droppedImages = 0
  if (images && images.length > 0) {
    if (promptImageSupported(sessionCapabilities)) {
      for (const img of images) prompt.push({ type: "image", data: img.base64, mimeType: img.mediaType })
    } else {
      droppedImages = images.length
    }
  }
  const revision = extra?.modelRoutingRevision?.trim()
  return {
    call: {
      method: "session/prompt",
      params: {
        sessionId,
        prompt,
        ...(revision ? { _meta: { modelRoutingRevision: revision } } : {}),
      },
    },
    droppedImages,
  }
}

/**
 * 远端集成能力调用固定复用 session/prompt；工具输入仅进入首个 text block，_meta 只做确定性路由。
 */
export function buildIntegrationPrompt(
  sessionId: string,
  capabilityName: string,
  requestId: string,
  input: IntegrationToolInput,
): MethodCall {
  const payload = buildIntegrationPromptPayload(capabilityName, requestId, input)
  return {
    method: "session/prompt",
    params: {
      sessionId,
      prompt: [{ type: "text", text: payload.prompt }],
      _meta: payload.promptMeta,
    },
  }
}

export type IntegrationPromptPayload = {
  prompt: string
  delegatedPrompt: string
  promptMeta: Record<string, unknown>
}

/** 两种正文共用任务块；调用方在 initialize 核验之后选择，降级时保留原文案。 */
export function buildIntegrationPromptPayload(
  capabilityName: string,
  requestId: string,
  input: IntegrationToolInput,
): IntegrationPromptPayload {
  const blocks = [`任务：${input.task}`]
  if (hasEntries(input.context)) blocks.push(`上下文：${JSON.stringify(input.context)}`)
  if (hasEntries(input.target)) blocks.push(`目标：${JSON.stringify(input.target)}`)
  const withInstruction = (instruction: string) => [instruction, ...blocks].join("\n\n")
  return {
    prompt: withInstruction(`请使用已注册的 ${capabilityName} 子智能体处理以下任务；不要改用其他集成能力。`),
    delegatedPrompt: withInstruction(`请直接使用当前可用的 ${capabilityName} 集成工具处理以下任务；不要再寻找或委派给同名子智能体，也不要改用其他集成能力。`),
    promptMeta: {
      "aicoda.tech": {
        integrationCapability: { name: capabilityName, requestId },
      },
    },
  }
}

function hasEntries(value: Record<string, unknown> | undefined): value is Record<string, unknown> {
  return value !== undefined && Object.keys(value).length > 0
}

/**
 * 双方言探测（防御性只读，v2 分支不变）：v2 广告位是 sessionCapabilities.prompt.image；
 * ade 的 validateInitializeResponseAde 把整个 agentCapabilities 当 sessionCapabilities 返回，
 * 图片开关在 agentCapabilities.promptCapabilities.image（2026-07-21 实测 spec §2 fixture）。
 * 任一形状探测到 true 即支持；两者都探测不到（缺失/false/非对象）fail-closed 视为不支持。
 */
function promptImageSupported(sessionCapabilities: Record<string, unknown> | undefined): boolean {
  return (
    hasImageFlag(sessionCapabilities?.prompt) || hasImageFlag(sessionCapabilities?.promptCapabilities)
  )
}

function hasImageFlag(capsObject: unknown): boolean {
  if (typeof capsObject !== "object" || capsObject === null) return false
  return (capsObject as { image?: unknown }).image === true
}

/** notification（turn 级取消）；请求级取消走 $/cancel_request（transport 层） */
export function buildCancel(sessionId: string): MethodCall {
  return { method: "session/cancel", params: { sessionId } }
}

/**
 * traceId 注入（缺省 no-op，向后兼容）：merge 进 `params._meta`，不覆盖既有扩展键
 * （如 buildInitialize 的 `serviceMode`）。命名 + 合并语义对齐 icode 子会话 acpClient.ts 的
 * withTrace（resources/icode/src/tools/AdeSubsessionTool/acpClient.ts:401-407）；值格式对齐
 * packages/loom-config/src/traceableFetch.ts computeTraceId()（32 位小写 hex，UUID v4 去横线），
 * 与服务端 acp_api.py 逐帧提取的 params._meta.traceId 统一为同一企业 trace 体系。
 */
export function withTrace(call: MethodCall, traceId?: string): MethodCall {
  if (!traceId) return call
  const params = call.params
  if (params === null || typeof params !== "object" || Array.isArray(params)) return call
  const p = params as Record<string, unknown>
  const meta = p._meta !== null && typeof p._meta === "object" && !Array.isArray(p._meta) ? (p._meta as Record<string, unknown>) : {}
  return { ...call, params: { ...p, _meta: { ...meta, traceId } } }
}

/**
 * setPermissionMode → session/set_config_option（spec §7.3：v2 无 session/set_mode）。
 * 无 mode 类 config option 时返回 null（调用方 no-op + 日志）。
 * valueId 经 modeToValueId 反查（与入站 MODE_VALUE_IDS 同一张表，禁止直接透传 mode —— 表变更时会静默漂移）。
 */
export function buildSetModeConfigOption(
  configOptions: SessionConfigOption[],
  sessionId: string,
  mode: string,
): MethodCall | null {
  const modeOption = configOptions.find((o) => o.category === "mode")
  if (!modeOption) return null
  return {
    method: "session/set_config_option",
    params: { sessionId, configId: modeOption.configId, value: modeToValueId(mode) },
  }
}
