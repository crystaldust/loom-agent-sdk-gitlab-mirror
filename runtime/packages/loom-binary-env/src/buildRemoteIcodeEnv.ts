import { buildIcodeEnv, type BuildIcodeEnvInput, type IcodeEnv } from "./buildIcodeEnv"
import type { RunnerV1 } from "@loom/host-protocol"

/**
 * 必须从远端 Runner / daemon 注入环境中剥离的本机专属变量：
 * - LOOM_INTERNAL_AUTH_BINDING / LOOM_INTERNAL_AUTH_SCOPE：本机钥匙串/文件存储绑定，远端 Linux
 *   无本机存储，非空会触发 installSharedAuthRuntimeGuard 报 storage_unavailable 退出（置空串中和）。
 * - LOOM_CONFIG_DIR / LOOM_EXTRA_SKILL_DIRS / LOOM_EXTRA_USER_SKILL_DIRS / LOOM_INTEGRATION_CREDENTIALS_PATH /
 *   NODE_EXTRA_CA_CERTS：指向本机（macOS / Windows）文件系统路径，不能传到远端 Linux。
 * - LOOM_INTERNAL_HOST_LIVENESS_FD：本机父子进程管道 fd，远端由 Runner 自己管理 daemon 生命周期。
 * - ICODE_SESSION_ID / LOOM_SESSION_ID：共享 daemon 下由每个 thread 的 thread/start 携带 sessionId。
 */
export const STRIPPED_REMOTE_HOST_PATH_ENV_VARS = [
  "LOOM_CONFIG_DIR",
  "LOOM_EXTRA_SKILL_DIRS",
  "LOOM_EXTRA_USER_SKILL_DIRS",
  "LOOM_INTEGRATION_CREDENTIALS_PATH",
  "LOOM_INTERNAL_HOST_LIVENESS_FD",
  "ICODE_SESSION_ID",
  "LOOM_SESSION_ID",
  "LOOM_ARTIFACT_RUNTIME_DIR",
  "LOOM_ARTIFACT_SKILL_DIR",
] as const

export type BuildRemoteIcodeEnvInput = Omit<
  BuildIcodeEnvInput,
  | "authBinding"
  | "authScope"
  | "sessionId"
  | "logSessionId"
  | "extraSkillDirs"
  | "reuseClaudeSkills"
  | "integrationCredentialsPath"
  | "extraCaCertsPath"
> & {
  /** 远端服务器上的 CA 证书路径（仅当在远端机器上有效时显式传入）。 */
  remoteExtraCaCertsPath?: string
}

/**
 * 构造同步到远端 Runner / app-server daemon 的环境变量集合。
 * 复用 buildIcodeEnv 的单一来源逻辑，强制清空本机认证存储绑定并剥离本机文件路径变量。
 */
export function buildRemoteIcodeEnv(input: BuildRemoteIcodeEnvInput): IcodeEnv {
  const env = buildIcodeEnv({
    ...input,
    authBinding: undefined,
    authScope: undefined,
    sessionId: undefined,
    logSessionId: undefined,
    extraSkillDirs: [],
    reuseClaudeSkills: false,
    integrationCredentialsPath: undefined,
    extraCaCertsPath: input.remoteExtraCaCertsPath,
  })

  // 显式置空串中和远端宿主的继承变量，禁止触发远端本地凭据存储守卫
  env.LOOM_INTERNAL_AUTH_BINDING = ""
  env.LOOM_INTERNAL_AUTH_SCOPE = ""

  for (const key of STRIPPED_REMOTE_HOST_PATH_ENV_VARS) {
    delete env[key]
  }

  return env
}

export type BuildRemoteExecutionContextInput = BuildRemoteIcodeEnvInput & {
  workspaceId: string
  thinkingBudgetTokens?: number
  integrationSubsessionDelegation?: boolean
}

/** Account updates must never carry workspace, ADE or model routing fields. */
export function buildRemoteAccountAuthEnv(input: BuildRemoteIcodeEnvInput): RunnerV1.RunnerAccountAuthEnv {
  const env = buildRemoteIcodeEnv(input)
  return {
    LOOM_API_CUSTOM_HEADERS: env.LOOM_API_CUSTOM_HEADERS ?? "",
    LOOM_API_AUTH_TOKEN: env.LOOM_API_AUTH_TOKEN ?? "",
    LOOM_OAUTH_TOKEN: "",
    LOOM_INTERNAL_AUTH_BINDING: "",
    LOOM_INTERNAL_AUTH_SCOPE: "",
  }
}

/** Explicit construction keeps new or unknown env fields out of persisted task state. */
export function buildRemoteExecutionContext(input: BuildRemoteExecutionContextInput): RunnerV1.RunnerExecutionContext {
  return {
    proxyUrl: input.proxyUrl,
    ...(input.integrationSubsessionDelegation !== undefined
      ? { integrationSubsessionDelegation: input.integrationSubsessionDelegation }
      : {}),
    userId: input.userId,
    adeId: input.adeId,
    workspaceId: input.workspaceId,
    serverUrl: input.serverUrl,
    adeResourceId: input.adeResourceId,
    adeRole: input.adeRole,
    projectId: input.projectId,
    acpSubsessionEndpoint: input.acpSubsessionEndpoint,
    subsessionCreateMode: input.subsessionCreateMode,
    llmTunnelEndpoint: input.llmTunnelEndpoint,
    model: input.model,
    requireAutoModelRouting: input.requireAutoModelRouting,
    routingRevision: input.routingRevision,
    expertMode: input.expertMode,
    maxContextTokens: input.maxContextTokens,
    maxOutputTokens: input.maxOutputTokens,
    enableStreamWatchdog: input.enableStreamWatchdog,
    streamIdleTimeoutMs: input.streamIdleTimeoutMs,
    thinkingBudgetTokens: input.thinkingBudgetTokens,
    maxConcurrentSubagents: input.maxConcurrentSubagents,
    isolatedConfig: input.isolatedConfig,
    capturePayload: input.capturePayload,
    payloadAllowedHosts: input.payloadAllowedHosts,
    payloadMaxBytes: input.payloadMaxBytes,
    subactivityTickMs: input.subactivityTickMs,
    skipTlsHostnameCheck: input.skipTlsHostnameCheck,
    remoteExtraCaCertsPath: input.remoteExtraCaCertsPath,
  }
}

/** Rebuild this task's environment through the same host injection SSOT. */
export function buildRemoteTaskEnv(
  context: RunnerV1.RunnerExecutionContext,
  authEnv: RunnerV1.RunnerAccountAuthEnv,
): IcodeEnv {
  const env = buildRemoteIcodeEnv({ ...context, token: "" })
  env.LOOM_API_CUSTOM_HEADERS = authEnv.LOOM_API_CUSTOM_HEADERS ?? ""
  env.LOOM_API_AUTH_TOKEN = authEnv.LOOM_API_AUTH_TOKEN ?? ""
  env.LOOM_OAUTH_TOKEN = authEnv.LOOM_OAUTH_TOKEN ?? ""
  if (context.thinkingBudgetTokens !== undefined && context.thinkingBudgetTokens > 0) {
    env.MAX_THINKING_TOKENS = String(context.thinkingBudgetTokens)
  }
  return env
}

export function splitRemoteIcodeEnv(input: BuildRemoteExecutionContextInput): {
  authEnv: RunnerV1.RunnerAccountAuthEnv
  executionContext: RunnerV1.RunnerExecutionContext
} {
  return { authEnv: buildRemoteAccountAuthEnv(input), executionContext: buildRemoteExecutionContext(input) }
}
