import { z } from "zod"
import { ModelRoutingCapabilitySchema } from "./modelRouting.js"
import { AuthIdentitySchema, AuthStoreErrorSchema, AuthVersionSchema, MigrationCandidateSummarySchema } from "../auth-store/v1/index.js"

export const SharedAuthStatusDataSchema = z.object({
  phase: z.enum(["loading", "ready", "unavailable", "migrationRequired"]),
  errorCode: AuthStoreErrorSchema.shape.code.optional(),
  cleanupPending: z.boolean().optional(),
})
export type SharedAuthStatusData = z.infer<typeof SharedAuthStatusDataSchema>

export const AuthMigrationStateDataSchema = z.object({
  version: AuthVersionSchema,
  currentState: z.enum(["uninitialized", "active", "signedOut", "invalidated"]),
  currentService: z.string().optional(),
  currentIdentity: AuthIdentitySchema.optional(),
  candidates: z.array(MigrationCandidateSummarySchema),
  cleanupPending: z.boolean().optional(),
})
export type AuthMigrationStateData = z.infer<typeof AuthMigrationStateDataSchema>

export const SessionAccountStateDataSchema = z.object({
  readOnly: z.boolean(),
  accountKey: z.string().optional(),
  reason: z.string().optional(),
})
export type SessionAccountStateData = z.infer<typeof SessionAccountStateDataSchema>

export const AuthStateDataSchema = z.object({
  isLoggedIn: z.boolean(),
  serverUrl: z.string().optional(),
  username: z.string().optional(),
  nickname: z.string().optional(),
  selectedAdeId: z.number().optional(),
  selectedAdeName: z.string().optional(),
  extensionVersion: z.string().optional(),
  modelRoutingCapability: ModelRoutingCapabilitySchema.optional(),
  sharedAuth: SharedAuthStatusDataSchema.optional(),
})
export type AuthStateData = z.infer<typeof AuthStateDataSchema>

export const LoginHistoryDataSchema = z.object({
  version: z.literal(1),
  lastServerUrl: z.string().optional(),
  lastUsername: z.string().optional(),
  serverUrls: z.array(z.string()),
  usernames: z.array(z.string()),
  updatedAt: z.string().optional(),
})
export type LoginHistoryData = z.infer<typeof LoginHistoryDataSchema>

// 底层模型能力声明，由后端按真实 provider/model 填写。
// 缺省视为 Claude 原生能力（向后兼容老服务端），客户端会按 name/aliasName 启发兜底。
//
// 各字段控制范围（解耦）：
//   - isClaudeNative=false → 关 Anthropic-only 服务（haiku 预热 / token 上报）。
//     启发可判（aliasName 前缀 + name 关键词，准确率高）。
//   - supportsThinking=false → 关 MAX_THINKING_TOKENS。仅在模型确实不支持
//     thinking 时声明（如 GPT-4 / Llama3 普通版）。启发不参与判定，因为
//     Gemini/GLM-Z1/Qwen3-thinking/DeepSeek-R1/Kimi K1.5/GPT-5/o-series 等
//     非 Claude 模型也支持 thinking，启发分不出。
//   - supportsPromptCache=false → 当前客户端无对应 env 注入，留作记录字段。
//   - contextWindow / maxOutputTokens → 真实容量，缺失时退到 CLI 默认。
export const AdeModelCapabilitySchema = z.object({
  isClaudeNative: z.boolean().optional(),
  contextWindow: z.number().optional(),
  maxOutputTokens: z.number().optional(),
  supportsThinking: z.boolean().optional(),
  supportsPromptCache: z.boolean().optional(),
})
export type AdeModelCapability = z.infer<typeof AdeModelCapabilitySchema>

export const AdeInstanceDataSchema = z.object({
  id: z.number(),
  name: z.string(),
  resourceId: z.number().optional(),
  adeRoleName: z.string().optional(),
  /** 英文 role 枚举 key（如 SeniorDeveloper）：服务端 AdeFactory 注册表以它为键（loom-dev 实测），
   *  adeRoleName 是中文显示名仅供 UI；LOOM_ADE_ROLE / 子会话 ade_role 必须用本字段 */
  adeRoleKey: z.string().optional(),
  /** ADE 绑定项目 id（LBS 原样数字）：注入 LOOM_PROJECT_ID / 子会话 create payload project_id
   *  的唯一来源（spec 2026-07-10-subsession-project-id）；projectName 仅供 UI 展示 */
  projectId: z.number().optional(),
  projectName: z.string().optional(),
  podStatus: z.string().optional(),
  autoModelRouter: z.boolean().optional(),
  modelPoolId: z.number().optional(),
  routingRevision: z.string().optional(),
  models: z.array(z.object({
    id: z.number(),
    modelId: z.number().optional(),
    modelType: z.string().optional(),
    name: z.string(),
    status: z.string(),
    // 显示名（后端响应已存在，如 "Qwen-qwen3.5-plus" / "OpenAI-claude-opus-4-6-cc"）。
    // 前缀作为 provider 启发信号，比 name 更稳。
    aliasName: z.string().optional(),
    provider: z.string().optional(),
    labels: z.array(z.string()).optional(),
    // 后端选填；缺失时客户端按 aliasName/name 启发兜底
    capability: AdeModelCapabilitySchema.optional(),
    // 后端透传的真实模型配置（apiBase/apiKey 不会出现在客户端）。三档 token 上限：
    //   - maxTokens: 上下文窗口总长（一轮 input+output 累计的硬上限）。
    //   - maxInputTokens: 单次请求 input 硬上限。客户端将以 min(maxTokens, maxInputTokens)
    //     作为 effective context limit, 让 ContextMeter 与 CLI autocompact 提前在输入侧触发。
    //   - maxOutputTokens: 单次请求 output 硬上限。覆盖 capability.maxOutputTokens（新部署优先）。
    // 三档不是和等于关系, 是三个独立硬上限, 实际请求受最严格者制约。
    config: z.object({
      maxTokens: z.number().optional(),
      maxInputTokens: z.number().optional(),
      maxOutputTokens: z.number().optional(),
    }).optional(),
  })).optional(),
})
export type AdeInstanceData = z.infer<typeof AdeInstanceDataSchema>
export type AdeModel = NonNullable<AdeInstanceData["models"]>[number]

/**
 * ADE 选中模型：status 归一（trim + lowercase）后取首个 "enable"；全部无 status 时才回落
 * models[0]（兼容老后端不下发 status），显式非 enable（如 "disable"）一律尊重后端信号返回
 * undefined。治 issue #857 类：自定义模型名部署下 status 大小写/空白漂移 → 模型名丢 →
 * firstParty 404。
 *
 * SSOT：host `src/auth/adeConfig.ts:getSelectedAdeModel(adeList, adeId)` 与 webview
 * `utils/adeDisplay.ts` 都消费本实现，保证「显示的模型」= 「注入 CLI 的模型」。
 * 注：`@loom/config adeUrl.ts` 版操作独立的 `AdeData` 类型（供 loom-cli），是另一份，保留。
 */
export function getSelectedAdeModel(ade: AdeInstanceData | undefined): AdeModel | undefined {
  const models = ade?.models
  if (!models || models.length === 0) return undefined
  // typeof 守卫：多数消费方（loomx loomAuth / host loomAuth）对 LBS 响应只做 as 断言
  // 不跑 zod parse，status 若被后端下发成数字/布尔（schema 违约），`?.` 只挡
  // null/undefined，`.trim` 会直接 TypeError——本函数在 start-session 主链路与
  // 渲染层 render 里被调用，抛错即会话拒启 / 白屏。违约值按「无 status」处理（fail-safe
  // 回落 models[0] 分支的既有语义），不放大也不掩盖。
  // 裁决：全违约（如数字枚举后端）= 无任何可解释信号，视同老后端不下发 status 回落
  // models[0]——若阻止回落，model 名丢 → CLI 回落 firstParty 默认名 → 私有化部署 404
  //（#857 类，比可能选错模型更劣）；混有可解释 disable 时仍尊重信号返回 undefined。
  const statusOf = (m: AdeModel): string | undefined =>
    typeof m.status === "string" ? m.status : undefined
  const enabled = models.find((m) => statusOf(m)?.trim().toLowerCase() === "enable")
  if (enabled) return enabled
  const noneHasStatus = models.every((m) => !statusOf(m) || statusOf(m)?.trim() === "")
  return noneHasStatus ? models[0] : undefined
}
