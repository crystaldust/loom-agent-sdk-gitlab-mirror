// app-server 协议 v1 SSOT（北极星 Phase 1）。
//
// ServerNotification 事件 union（daemon turn 流出的 typed 事件）见 ./events.ts，下方 re-export。
//
// 设计：docs/specs/2026-06-19-phase6-appserver-collapse-design.md §5（契约机制）。
// 这是 icode 内核升格为长驻多会话 app-server 后，宿主与内核之间协议的单一来源——
// 进程内 TS 前端（VSCode/loom-cli/loomx）与跨语言 stdio JSON-RPC 前端（IntelliJ/VS）共用同一份。
//
// 约束「只用可生成子集」（object / array / optional / literal / string / number / boolean），
// 禁 refine / transform / z.never / discriminatedUnion 嵌套复杂判定——便于 Phase 4 的 ts→Kotlin/C#
// codegen 机械产出（Kotlin data class / C# record）。可扩展值（能力 / 版本 / 权限决策）一律 z.string()
// + 常量数组枚举已知值（forward-compat：老宿主收到新值不 parse fail，对齐 errorNotice.ts 范式）。
//
// 版本化：v1 稳定面冻结，破坏性改动进 v2/，靠 initialize 协商版本。本子命名空间是 additive 地基，
// 暂无运行时消费者（Phase 2 daemon + Phase 3 client + Phase 5/6 宿主接入后才挂载）。
//
// 决策（2026-06-19，design §10）：daemon 模型「每实例一个」、webview 桥「宿主转 JSON-RPC」。
// thread/start 一律 carry cwd per-thread——对「每实例一 daemon」与未来「共享 daemon」都成立（decision-robust）。
import { z } from "zod"
import { SessionChangesSnapshotSchema } from "../../data/sessionChanges.js"
import {
  ConversationForkCheckpointSchema,
  ConversationResourceAliasSchema,
  ConversationForkResultSchema,
} from "../../data/conversationFork.js"
import type {
  ConversationForkCheckpoint,
  ConversationResourceAlias,
  ConversationForkResult,
} from "../../data/conversationFork.js"
export {
  ConversationForkCheckpointSchema,
  ConversationResourceAliasSchema,
  ConversationForkResultSchema,
}
export type {
  ConversationForkCheckpoint,
  ConversationResourceAlias,
  ConversationForkResult,
}

/** 协议版本。破坏性演进 → 新增 v2 子目录，本常量留 v1。 */
export const APP_SERVER_PROTOCOL_VERSION = "v1" as const

/** 宿主向内核声明的能力（initialize.capabilities）。forward-compat：schema 用 z.string()，已知值在此枚举。 */
export const KNOWN_HOST_CAPABILITIES = [
  "native-dialog", // 能弹原生对话框（auth 失效重登 / 破坏性确认）
  "webview-banner", // 能在共享 webview 渲染 banner / toast
  "open-file", // 能打开文件
  "open-diff", // 能打开 diff
  "thread-api", // 支持多会话 thread/turn 协议（否则内核回落 legacy --print 单会话）
  // 会话净差异域（spec 2026-09-07-composer-diff-summary §7）：仅双方声明 session-changes-v1 时
  // daemon 启用新域（thread/changes/* + session_changes 事件）；未协商时保持旧协议路径可用。
  "session-changes-v1",
  // 注：迁移期 "typed-events" 能力位已删（Phase 6 E1）——daemon 恒 emit typed v1 ServerEvent，无需协商。
] as const
export type KnownHostCapability = (typeof KNOWN_HOST_CAPABILITIES)[number]

/** 内核向宿主声明的能力（initialize 响应）。 */
export const KNOWN_SERVER_CAPABILITIES = [
  "thread-api", // 内核支持多会话
  "ui-intent-push", // 内核会发 UI-intent notification（error_notice 等 push）
  "identity-system-prompt-v1", // 内核支持独立、fail-closed 的 Loom 身份提示词通道
  "integration-delegation-policy-v1", // per-thread restriction with kernel-confirmed effective value
  "session-changes-v1", // 内核支持会话净差异域（对偶 KNOWN_HOST_CAPABILITIES 同名项）
  "session-journal-v1", // 独立 SDK 会话日志与封口协议
  "sdk-skills-v1", // 受控 SDK 本地技能目录与 Skill 工具协议
] as const
export type KnownServerCapability = (typeof KNOWN_SERVER_CAPABILITIES)[number]

/** JSON-RPC method 名常量（SSOT，宿主/内核两端引同一份，禁字面量散落）。 */
export const APP_SERVER_METHODS = {
  initialize: "initialize",
  authUpdate: "auth/update",
  threadStart: "thread/start",
  threadList: "thread/list",
  threadStop: "thread/stop",
  threadSetPermissionMode: "thread/setPermissionMode",
  // A2：slash 命令 / MCP 状态控制面（daemon parity，对齐 legacy reload_plugins / mcp_status control）。
  threadReloadCommands: "thread/reloadCommands",
  mcpStatus: "mcp/status",
  // A2(a)：MCP 运行时重连——daemon 级重新 prefetch user-scope MCP（共享 daemon 故影响所有 thread，语义正确），
  // 返回刷新后的 McpStatusResult。serverName 仅信息性（daemon 全量 re-prefetch，覆盖该 server 的重试）。
  mcpReconnect: "mcp/reconnect",
  turnSend: "turn/send",
  turnInterrupt: "turn/interrupt",
  permissionRespond: "permission/respond",
  // 会话净差异域（spec 2026-09-07-composer-diff-summary §6.2，五个方法）。
  threadChangesRead: "thread/changes/read",
  threadChangesRefresh: "thread/changes/refresh",
  threadChangesContent: "thread/changes/content",
  threadChangesRelease: "thread/changes/release",
  sessionChangesDelete: "session/changes/delete",
  sessionDelete: "session/delete",
  conversationFork: "conversation/fork",
} as const
export type AppServerMethod = (typeof APP_SERVER_METHODS)[keyof typeof APP_SERVER_METHODS]

// ---------- initialize 握手（design §5 initialize 能力协商）----------

export const ClientInfoSchema = z.object({
  name: z.string(), // e.g. "loom-vscode" / "loom-intellij" / "loom-visual-studio" / "loom-cli"
  version: z.string(),
  host: z.string(), // e.g. "vscode" / "intellij" / "visual-studio" / "cli" / "loomx"
})
export type ClientInfo = z.infer<typeof ClientInfoSchema>

export const InitializeParamsSchema = z.object({
  protocolVersion: z.string(), // 宿主请求的协议版本（"v1"）
  clientInfo: ClientInfoSchema,
  capabilities: z.array(z.string()), // forward-compat（已知值见 KNOWN_HOST_CAPABILITIES）
})
export type InitializeParams = z.infer<typeof InitializeParamsSchema>

export const ServerInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
})
export type ServerInfo = z.infer<typeof ServerInfoSchema>

export const InitializeResultSchema = z.object({
  protocolVersion: z.string(), // 内核确认 / 降级后的版本
  serverInfo: ServerInfoSchema,
  capabilities: z.array(z.string()), // forward-compat（已知值见 KNOWN_SERVER_CAPABILITIES）
})
export type InitializeResult = z.infer<typeof InitializeResultSchema>

// ---------- auth/update（远端 Runner / daemon 内存凭据热更新与登出清空）----------

/**
 * 允许通过 auth/update 动态更新或清空的环境变量白名单。
 * 拒绝非白名单键，防止借凭据更新通道改写 PATH / LD_PRELOAD 等系统执行环境。
 */
export const REMOTE_SYNCABLE_ENV_KEYS = [
  "LOOM_API_CUSTOM_HEADERS",
  "LOOM_API_AUTH_TOKEN",
  "LOOM_API_API_KEY",
  "LOOM_API_BASE_URL",
  "ICODE_PROXY_URL",
  "LOOM_INTERNAL_AUTH_BINDING",
  "LOOM_INTERNAL_AUTH_SCOPE",
  "LOOM_BASH_STREAM_OUTPUT",
  "LOOM_MAX_RETRIES",
  "LOOM_ENABLE_STREAM_WATCHDOG",
  "LOOM_STREAM_IDLE_TIMEOUT_MS",
  "LOOM_DISABLE_NONESSENTIAL_TRAFFIC",
  "DISABLE_AUTOUPDATER",
  "LOOM_OAUTH_TOKEN",
  "LOOM_USE_BEDROCK",
  "LOOM_USE_VERTEX",
  "LOOM_USE_FOUNDRY",
  "LOOM_API_MODEL",
  "LOOM_API_SMALL_FAST_MODEL",
  "LOOM_API_DEFAULT_OPUS_MODEL",
  "LOOM_API_DEFAULT_SONNET_MODEL",
  "LOOM_API_DEFAULT_HAIKU_MODEL",
  "LOOM_SUBAGENT_MODEL",
  "LOOM_API_CUSTOM_MODEL_OPTION",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "LOOM_INSECURE_TLS_SKIP_HOSTNAME",
  "LOOM_PROVIDER_MANAGED_BY_HOST",
  "ICODE_USER_ID",
  "ICODE_ADE_ID",
  "LOOM_SERVER_URL",
  "LOOM_ADE_RESOURCE_ID",
  "LOOM_WORKSPACE_ID",
  "LOOM_ADE_ROLE",
  "LOOM_PROJECT_ID",
  "LOOM_ACP_SUBSESSION_ENDPOINT",
  "LOOM_SUBSESSION_CREATE_MODE",
  "LOOM_LLM_TUNNEL_ENDPOINT",
  "LOOM_LLM_TUNNEL_REQUIRED",
  "LOOM_LLM_TUNNEL_FALLBACK",
  "LOOM_LLM_TUNNEL_DISABLE",
  "LOOM_REQUIRE_AUTO_MODEL_ROUTING",
  "LOOM_MODEL_ROUTING_REVISION",
  "LOOM_EXPERT_MODE",
  "LOOM_ADE_NAME",
  "LOOM_EXTRA_BODY",
  "LOOM_DISABLE_CONTEXT_MDS",
  "LOOM_PROJECT_CONFIG_DIRNAME",
  "LOOM_MAX_CONTEXT_TOKENS",
  "LOOM_MAX_OUTPUT_TOKENS",
  "LOOM_LOG_CAPTURE_PAYLOAD",
  "LOOM_LOG_PAYLOAD_ALLOWED_HOSTS",
  "LOOM_LOG_PAYLOAD_MAX_BYTES",
  "LOOM_MAX_CONCURRENT_SUBAGENTS",
  "LOOM_ASSUME_SANDBOX",
  "LOOM_APP_SERVER_SUBACTIVITY_TICK_MS",
] as const
export type RemoteSyncableEnvKey = (typeof REMOTE_SYNCABLE_ENV_KEYS)[number]

const REMOTE_SYNCABLE_ENV_KEY_SET = new Set<string>(REMOTE_SYNCABLE_ENV_KEYS)

export const AuthUpdateParamsSchema = z
  .object({
    env: z.record(z.string(), z.string()).optional(),
    clear: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.clear && (!val.env || Object.keys(val.env).length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["env"],
        message: "auth/update requires non-empty env when clear is not true",
      })
    }
    if (val.env) {
      for (const key of Object.keys(val.env)) {
        if (!REMOTE_SYNCABLE_ENV_KEY_SET.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["env", key],
            message: `Disallowed env key in auth/update: ${key}`,
          })
        }
      }
    }
  })
export type AuthUpdateParams = z.infer<typeof AuthUpdateParamsSchema>

export const AuthUpdateResultSchema = z.object({
  ok: z.boolean(),
  updatedKeys: z.array(z.string()),
})
export type AuthUpdateResult = z.infer<typeof AuthUpdateResultSchema>

// ---------- thread / turn 方法（design §6 app-server core）----------

/**
 * 图片块——typed 固化（design R7：状态/消息上移到协议层时避免丢图 + VS 泛型不变性坑）。
 * media type 在协议层用 camelCase mediaType，与 webview 层一致。turn/send 与 thread.start.initialMessages 共用。
 */
export const TurnImageSchema = z.object({
  mediaType: z.string(), // e.g. "image/png"
  data: z.string(), // base64
})
export type TurnImage = z.infer<typeof TurnImageSchema>

/**
 * thread.start.initialMessages 的历史条目（D3-A，北极星 Phase 6 P4）：恢复历史会话时把宿主权威历史
 * 灌进 daemon thread 的 mutableMessages（经内核 createUserMessage/createAssistantMessage）。content 拍平为
 * text + 可选 images（宿主 SessionMessage.content 即纯文本 + images 字段），避免跨边界传复杂 content block 数组。
 */
export const InitialMessageSchema = z.object({
  role: z.string(), // forward-compat: "user" / "assistant"
  text: z.string(),
  images: z.array(TurnImageSchema).optional(),
})
export type InitialMessage = z.infer<typeof InitialMessageSchema>

/** Kernel-confirmed client routing permission; ADE safety capabilities are checked separately. */
export const IntegrationDelegationPolicySchema = z.object({
  policyVersion: z.literal(1),
  requested: z.boolean().optional(),
  effective: z.boolean(),
  source: z.string(), // kernel_setting / session_policy / default
})
export type IntegrationDelegationPolicy = z.infer<typeof IntegrationDelegationPolicySchema>

export const ThreadStartParamsSchema = z.object({
  cwd: z.string(), // per-thread（decision-robust：每实例 daemon 与共享 daemon 都成立）
  // 宿主预生成 threadId。用于 thread/start ACK 超时后的 best-effort thread/stop 回收：
  // 宿主即使没收到 start 响应，也仍有稳定 id 可引用晚创建的 daemon thread。
  // 缺省 = daemon 自行生成（向后兼容：老宿主不传也不报错）。
  threadId: z.string().optional(),
  // 宿主会话 id（M1）：daemon 用于内核诊断 jsonl 归属和 LBS extra body session_id 请求级归因。
  // 诊断 jsonl 落到与宿主侧 SessionLogger 同一 <sessionId>.jsonl，避免共享 daemon 多 thread 串号 / 落孤儿文件。
  // 缺省 = daemon 回落 env/_orphan（向后兼容：老宿主不传也不报错）。
  sessionId: z.string().optional(),
  model: z.string().optional(),
  // Per-thread restriction only: true cannot override a disabled execution kernel.
  integrationSubsessionDelegation: z.boolean().optional(),
  permissionMode: z.string().optional(), // forward-compat: default / plan / acceptEdits / bypassPermissions
  // 身份强化 / 宿主追加 system prompt 的文件路径（bugs#837，对齐 legacy `--append-system-prompt-file`）。
  // daemon 在本 thread 首轮 turn 前读盘 → 注入 ask() 的 appendSystemPrompt。缺省 = 不追加。
  // daemon 与宿主同机，路径在 daemon 文件系统下有效；读盘失败 daemon fail-safe 跳过（不阻断会话）。
  appendSystemPromptFile: z.string().optional(),
  // 必选产品身份提示词的独立通道。字段为 optional 仅用于 wire 向后兼容；Loom 品牌宿主必须传，
  // 并先确认 initialize capabilities 含 identity-system-prompt-v1。daemon 读盘失败必须拒绝 thread/start。
  identitySystemPromptFile: z.string().min(1).optional(),
  // 恢复历史会话时的初始消息（D3-A）。不传 = fresh thread（D3-C 新会话）。
  initialMessages: z.array(InitialMessageSchema).optional(),
  // Runner 私有的原生上下文检查点。daemon 恢复工具/图片/压缩消息，不经界面事件重建。
  // 不传时保持原有宿主历史注入行为；文件损坏或归属不符时拒绝启动，禁止静默丢弃历史。
  recoveryFile: z.string().min(1).optional(),
  persistenceMode: z.enum(["disabled", "create_or_resume", "resume_only"]).optional(),
  journalFile: z.string().min(1).optional(),
  lockFile: z.string().min(1).optional(),
  artifactsDir: z.string().min(1).optional(),
  projectKey: z.string().min(1).optional(),
  accountKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  disablePersistence: z.boolean().optional(),
  // 原生会话分叉 / 断点恢复：直接从指定内核 <resumeEngineSessionId>.jsonl 恢复完整原生消息链与压缩状态。
  // 文件缺失、损坏或消息链为空时拒绝启动（fail-closed），禁止静默回退到 initialMessages。
  resumeEngineSessionId: z.string().optional(),
  // 分叉子会话复制的受管资源（tool-results / user-inputs）路径映射，注入该 thread 的 appendSystemPrompt。
  forkResourceAliases: z.array(ConversationResourceAliasSchema).optional(),
  // runaway turn 数兜底（per-thread，对齐 legacy `--max-turns`，仅 daemon 每轮 ask() 消费）。
  // 宿主从 loom.cliMaxTurns / LOOM_VS_MAX_TURNS / IntelliJ cliMaxTurns 取值并 sanitize（非负整数）。
  // 0 / 缺省 = 不追加上限，退化到内核默认（无限 turn）；daemon 仅在 > 0 时把它喂给 ask()。
  maxTurns: z.number().optional(),
})
export type ThreadStartParams = z.infer<typeof ThreadStartParamsSchema>

export const ConversationForkParamsSchema = z.object({
  cwd: z.string(),
  checkpoint: ConversationForkCheckpointSchema,
  operationId: z.string(),
})
export type ConversationForkParams = z.infer<typeof ConversationForkParamsSchema>

export const ThreadStartResultSchema = z.object({
  threadId: z.string(),
  logId: z.string().optional(),
  integrationDelegationPolicy: IntegrationDelegationPolicySchema.optional(),
  restored: z.boolean().optional(),
  restoredMessageCount: z.number().int().nonnegative().optional(),
})
export type ThreadStartResult = z.infer<typeof ThreadStartResultSchema>

export const ThreadSummarySchema = z.object({
  threadId: z.string(),
  cwd: z.string(),
  busy: z.boolean(),
})
export type ThreadSummary = z.infer<typeof ThreadSummarySchema>

export const ThreadListResultSchema = z.object({
  threads: z.array(ThreadSummarySchema),
})
export type ThreadListResult = z.infer<typeof ThreadListResultSchema>

// thread/stop：宿主主动关闭一个 thread（中断在飞 turn + 释放内核 State/会话槽）。daemon 仍存活。
export const ThreadStopParamsSchema = z.object({
  threadId: z.string(),
})
export type ThreadStopParams = z.infer<typeof ThreadStopParamsSchema>

// thread/setPermissionMode：宿主运行时热切某 thread 的权限模式（对齐 legacy set_permission_mode control，
// 北极星 Phase 6 D4）。mode 用 z.string() forward-compat（default / acceptEdits / plan / bypassPermissions）；
// daemon 经内核 transitionPermissionMode SSOT 改本 thread 的 toolPermissionContext.mode（per-thread，不串其它 thread）。
export const ThreadSetPermissionModeParamsSchema = z.object({
  threadId: z.string(),
  mode: z.string(),
})
export type ThreadSetPermissionModeParams = z.infer<typeof ThreadSetPermissionModeParamsSchema>

export const TurnSendParamsSchema = z.object({
  threadId: z.string(),
  text: z.string(),
  messageId: z.string().optional(),
  images: z.array(TurnImageSchema).optional(),
})
export type TurnSendParams = z.infer<typeof TurnSendParamsSchema>

export const TurnInterruptParamsSchema = z.object({
  threadId: z.string(), // turn-level interrupt：按 threadId 作用域，不杀 daemon（design §6 / R4）
  runId: z.string().optional(),
})
export type TurnInterruptParams = z.infer<typeof TurnInterruptParamsSchema>

export const SessionDeleteParamsSchema = z.object({
  sessionId: z.string().min(1),
  accountKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
})
export type SessionDeleteParams = z.infer<typeof SessionDeleteParamsSchema>

export const SessionDeleteResultSchema = z.object({
  deleted: z.boolean(),
})
export type SessionDeleteResult = z.infer<typeof SessionDeleteResultSchema>

export const PermissionRespondParamsSchema = z.object({
  threadId: z.string(),
  requestId: z.string(),
  decision: z.string(), // forward-compat: allow / deny / allow-always
  // 用户在权限弹窗里编辑过的工具入参（allow 时）。缺省 = 用原始 input。审批语义命门：丢掉它会让 daemon
  // 按原始 input 执行用户已改过的工具调用（安全风险）。内核 permissionPromptToolResultToPermissionDecision
  // 把空对象视作「用原始」，故宿主可省略而非发 {}。
  updatedInput: z.record(z.string(), z.unknown()).optional(),
  // always_allow 选择产生的持久化权限规则（如 `Bash(git:*)`）。内核 applyPermissionUpdates + persistPermissionUpdates
  // 消费；缺省 = 仅本次放行不落规则。形状是宿主侧 permissionSuggestions（PermissionUpdate），内核 schema 容错解析。
  updatedPermissions: z.array(z.record(z.string(), z.unknown())).optional(),
})
export type PermissionRespondParams = z.infer<typeof PermissionRespondParamsSchema>

/** 通用 ack 结果（turn/interrupt、permission/respond 等无返回体的方法）。 */
export const OkResultSchema = z.object({
  ok: z.boolean(),
})
export type OkResult = z.infer<typeof OkResultSchema>

// ---------- thread/reloadCommands + mcp/status（A2：slash 命令 / MCP 状态控制面 daemon parity）----------
//
// daemon 路径补 legacy reload_plugins / mcp_status 控制面：flag-on 时斜杠菜单 + MCP 面板不再空。
// 数据已在 daemon 内（getCommandsForCwd per-thread + runtime.mcp daemon 级），经这两 method 回传宿主。
// 字段与 webview `SlashCommandInfo` / SDK `McpStatusUpdate.servers` 对齐（宿主侧复用既有渲染）。

/** 斜杠命令（对齐内核 reload_plugins 的 commands[] + webview SlashCommandInfo）。 */
export const SlashCommandInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  argumentHint: z.string().optional(),
  source: z.string(), // forward-compat: builtin / mcp / plugin / bundled / user / project ...
  scope: z.string().optional(), // plugin/skill 来源附加标识；daemon 缺省不附
})
export type SlashCommandInfo = z.infer<typeof SlashCommandInfoSchema>

/** subagent 定义摘要（对齐内核 reload_plugins 的 agents[]）。 */
export const AgentInfoSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  model: z.string().optional(),
})
export type AgentInfo = z.infer<typeof AgentInfoSchema>

export const ThreadReloadCommandsParamsSchema = z.object({
  threadId: z.string(),
})
export type ThreadReloadCommandsParams = z.infer<typeof ThreadReloadCommandsParamsSchema>

export const ThreadReloadCommandsResultSchema = z.object({
  commands: z.array(SlashCommandInfoSchema),
  agents: z.array(AgentInfoSchema),
})
export type ThreadReloadCommandsResult = z.infer<typeof ThreadReloadCommandsResultSchema>

/** MCP 工具注解（read-only / 破坏性 / open-world，供宿主渲染工具风险标识）。 */
export const McpServerToolAnnotationsSchema = z.object({
  readOnly: z.boolean().optional(),
  destructive: z.boolean().optional(),
  openWorld: z.boolean().optional(),
})
export type McpServerToolAnnotations = z.infer<typeof McpServerToolAnnotationsSchema>

export const McpServerToolSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  annotations: McpServerToolAnnotationsSchema.optional(),
})
export type McpServerTool = z.infer<typeof McpServerToolSchema>

/** MCP server 连接配置摘要（type 决定哪些字段有值；daemon 仅 user-scope stdio/http 等）。 */
export const McpServerConfigSchema = z.object({
  type: z.string(), // forward-compat: stdio / sse / http / ws / sdk / loom-proxy
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
})
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>

/** MCP server 状态（对齐内核 McpServerStatus / SDK McpServerInfo，供宿主 MCP 面板渲染）。 */
export const McpServerStatusSchema = z.object({
  name: z.string(),
  status: z.string(), // forward-compat: pending / connected / failed / needs-auth / disabled
  config: McpServerConfigSchema.optional(),
  tools: z.array(McpServerToolSchema).optional(),
  error: z.string().optional(),
  scope: z.string().optional(),
})
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>

export const McpStatusResultSchema = z.object({
  mcpServers: z.array(McpServerStatusSchema), // 字段名对齐 legacy mcp_status（normalizer 归一 mcpServers→servers）
})
export type McpStatusResult = z.infer<typeof McpStatusResultSchema>

/** mcp/reconnect 入参（A2(a)）：serverName 仅信息性——daemon 全量 re-prefetch user-scope MCP（覆盖该 server 重试）。 */
export const McpReconnectParamsSchema = z.object({
  serverName: z.string().optional(),
})
export type McpReconnectParams = z.infer<typeof McpReconnectParamsSchema>
/** mcp/reconnect 结果：重连后刷新的 MCP 状态（复用 McpStatusResult 形状，宿主据此刷新面板）。 */
export const McpReconnectResultSchema = McpStatusResultSchema
export type McpReconnectResult = z.infer<typeof McpReconnectResultSchema>

// ---------- session changes 五个 RPC（spec 2026-09-07-composer-diff-summary §6.2）----------
//
// 身份与版本语义：
// - sessionKey 由 thread/start.sessionId 与规范化 cwd 共同确定；threadId 由 daemon 解析为已绑定
//   服务，不作为存储自由寻址参数。
// - revision 只在同一 storeId 下递增；请求版本已被回收时返回 revision_expired（错误码语义在
//   daemon 层，schema 只约束形状）。
// - 详情读取走 lease：lease 读取只接受内容标识（contentId），不接受文件系统路径。

/** 非负整数（计数 / 版本 / 字节偏移统一口径）。 */
const nonNegativeInt = z.number().int().nonnegative()

/** thread/changes/read：无 fileId 返回最新汇总；带 fileId 必须同时携带 storeId / revision。 */
export const ThreadChangesReadParamsSchema = z
  .object({
    threadId: z.string(),
    fileId: z.string().optional(),
    storeId: z.string().optional(),
    revision: z.number().int().nonnegative().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.fileId !== undefined && (v.storeId === undefined || v.revision === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "带 fileId 的读取必须同时携带 storeId / revision（固定版本详情），缺字段拒绝",
      })
    }
  })
export type ThreadChangesReadParams = z.infer<typeof ThreadChangesReadParamsSchema>

/** 详情一侧内容：exists=false（文件不存在）与 exists=true 且空内容严格区分。 */
export const SessionChangesContentRefSchema = z
  .object({
    exists: z.boolean(),
    contentId: z.string().optional(),
    totalBytes: nonNegativeInt.optional(),
    encoding: z.string().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.exists && v.contentId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contentId"],
        message: "exists=false 不允许带 contentId（不存在 ≠ 空内容）",
      })
    }
    if (v.exists && v.contentId !== undefined && v.totalBytes === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["totalBytes"],
        message: "带 contentId 的一侧必须携带 totalBytes（宿主核对完整字节数后才构造 diff）",
      })
    }
  })
export type SessionChangesContentRef = z.infer<typeof SessionChangesContentRefSchema>

/** 详情快照（带 fileId 的 read 结果内层）：该版本两侧内容的描述 + 租约。 */
export const SessionChangesDetailSchema = z.object({
  sessionKey: z.string(),
  storeId: z.string(),
  revision: nonNegativeInt,
  fileId: z.string(),
  baselineId: z.string(),
  left: SessionChangesContentRefSchema,
  right: SessionChangesContentRefSchema,
  leaseId: z.string(),
})
export type SessionChangesDetail = z.infer<typeof SessionChangesDetailSchema>

export const ThreadChangesReadResultSchema = z.union([
  z.object({ snapshot: SessionChangesSnapshotSchema }).strict(),
  z.object({ detail: SessionChangesDetailSchema }).strict(),
])
export type ThreadChangesReadResult = z.infer<typeof ThreadChangesReadResultSchema>

/** thread/changes/refresh：核实已跟踪文件并返回当前状态；完成后推送新状态。 */
export const ThreadChangesRefreshParamsSchema = z.object({
  threadId: z.string(),
})
export type ThreadChangesRefreshParams = z.infer<typeof ThreadChangesRefreshParamsSchema>

export const ThreadChangesRefreshResultSchema = z.object({
  snapshot: SessionChangesSnapshotSchema,
})
export type ThreadChangesRefreshResult = z.infer<typeof ThreadChangesRefreshResultSchema>

/** thread/changes/content：按字节读取内容块；只接受内容标识，不接受路径。 */
export const ThreadChangesContentParamsSchema = z.object({
  threadId: z.string(),
  leaseId: z.string(),
  contentId: z.string(),
  offset: nonNegativeInt,
  maxBytes: z.number().int().min(1).max(65_536),
})
export type ThreadChangesContentParams = z.infer<typeof ThreadChangesContentParamsSchema>

export const ThreadChangesContentResultSchema = z.object({
  contentId: z.string(),
  base64: z.string(),
  totalBytes: nonNegativeInt,
  /** null = 已到末尾；否则下一块起始偏移。 */
  nextOffset: z.number().int().nonnegative().nullable(),
})
export type ThreadChangesContentResult = z.infer<typeof ThreadChangesContentResultSchema>

/** thread/changes/release：幂等释放详情读取租约。 */
export const ThreadChangesReleaseParamsSchema = z.object({
  threadId: z.string(),
  leaseId: z.string(),
})
export type ThreadChangesReleaseParams = z.infer<typeof ThreadChangesReleaseParamsSchema>

/** session/changes/delete：宿主已确认删除的会话域清理；活动服务拒绝删除（错误码在 daemon 层）。 */
export const SessionChangesDeleteParamsSchema = z.object({
  sessionId: z.string(),
  cwd: z.string(),
})
export type SessionChangesDeleteParams = z.infer<typeof SessionChangesDeleteParamsSchema>

// ---------- ServerNotification 事件 union（turn 流出的 typed 事件，daemon → 宿主 → webview）----------
export * from "./events.js"

// ---------- translator-map SSOT（Phase 2.1/2.2，codegen 映射声明）----------
export * from "./translator-map.js"

// ---------- 控制面 RPC 超时常量 SSOT（2026-06-24 Phase 8，codegen 三端常量）----------
export * from "./timeouts.js"
