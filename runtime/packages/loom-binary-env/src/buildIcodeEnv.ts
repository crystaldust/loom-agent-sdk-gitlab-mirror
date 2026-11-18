import { homedir } from "os"
import { delimiter as pathDelimiter, join } from "path"
import type { AuthBinding } from "@loom/host-protocol/auth-store/v1"

// Keep configuration reads independent of @loom/config. The protocol import
// above is erased at build time; this package has no internal runtime imports.
// 与 @loom/config/paths.ts:loomHomeDir 同名同实现；drift 自检在主项目 test/
function loomHomeDir(): string {
  return join(homedir(), ".loom")
}

/**
 * 凭证 / 路由 / 模型隔离：host shell 里 export 过这些 env 时（用户自己用过个人 Claude /
 * 自建网关 / pin 过模型），spawn 用 `{ ...process.env, ...buildIcodeEnv() }` 会把它们
 * 带进 loom 会话，顶掉 loom 注入的 token、proxy、模型默认。统一中和成空串（falsy）：
 * 干净机器等价无操作，脏机器则覆盖污染，让 CLI 回落到自身默认（由 LBS proxy 路由）。
 * 所有读取处都是 truthy 判断，空串与未设置等价。
 *
 * 前 4 个：个人 OAuth + 第三方 provider 开关。后 7 个：个人模型覆盖 —— CLI 直读
 * process.env（model.ts / modelOptions.ts / agent.ts），而 `--model` 只覆盖主模型，
 * 小快模型 / 子 agent 模型 / 各档默认不受 --model 管，必须中和。
 * 注：传入 input.model 时，其中 6 个模型档（除 LOOM_API_CUSTOM_MODEL_OPTION）会在中和后
 * 被改写为该模型名（见下方 model pin 段），让部署用自定义模型名时不落到 firstParty 默认。
 *
 * 与 CLI resources/icode/src/utils/managedEnvConstants.ts:PROVIDER_MANAGED_ENV_VARS
 * 目的相关但不一一对应（drift 自检见 test/integration/binary-env-managed-env-parity.test.ts）：
 * - 本清单不含 LOOM_API_BASE_URL / LOOM_API_API_KEY / LOOM_API_AUTH_TOKEN —— 这些由
 *   buildIcodeEnv 自己设值（spawn env 覆盖 host shell），无需再中和。
 * - PROVIDER_MANAGED 里的 3P endpoint / region / 凭证、以及 `*_NAME` / `*_DESCRIPTION` /
 *   `*_AWS_REGION` 等，仅在对应 provider 开关或基模型变量生效时才被读；provider 开关与
 *   基变量已在本清单中和，它们随之失效，无需逐个列出。
 * - LOOM_API_CUSTOM_MODEL_OPTION 不在 PROVIDER_MANAGED（CLI 视其为 SAFE 变量），但仍中和
 *   host 侧拷贝，挡住个人 shell 凭空给模型列表加一个选项。
 */
export const NEUTRALIZED_HOST_ENV_VARS = [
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
] as const

/**
 * 网络层 host env 隔离：用户为个人 Claude 代理 / 自建网关 / mitmproxy 配的代理 + 自签 CA
 * 会被 bun binary 子进程继承，让 loom 请求被强制走个人代理或只信用户那套 CA：
 *  - HTTPS_PROXY / HTTP_PROXY / ALL_PROXY：LBS 请求被中间人转发，可能被监控/缓存/失败
 *  - NO_PROXY：通常配合 *_PROXY 使用，一并中和避免歧义
 *  - NODE_EXTRA_CA_CERTS / SSL_CERT_FILE / CURL_CA_BUNDLE：bun TLS 层只信用户白名单，
 *    公网 LBS（公网 CA 签发）TLS 握手失败
 * 默认全中和（空串），bun 回落到系统默认（系统 CA store + 直连）；
 * 私有化部署 LBS 自签证书 / 必须走企业代理的场景，由调用方通过
 *   input.extraCaCertsPath / input.httpsProxy 显式 opt-in 覆盖。
 *
 * 与 NEUTRALIZED_HOST_ENV_VARS（inference 路由 / 凭证 / 模型）语义分开：
 * parity 自检（binary-env-managed-env-parity）只针对前者比对 CLI PROVIDER_MANAGED；
 * 网络/TLS 不是 CLI 的概念，归本清单不参与该 drift 检查。
 */
export const NEUTRALIZED_NETWORK_ENV_VARS = [
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "LOOM_INSECURE_TLS_SKIP_HOSTNAME",
] as const

/** Loom 宿主模型请求只使用 ACP。内核保留 SSE 实现，但宿主不允许启用或降级到它。 */
export const REQUIRED_LLM_TUNNEL_ENV = {
  LOOM_LLM_TUNNEL_REQUIRED: "1",
  LOOM_LLM_TUNNEL_FALLBACK: "0",
  LOOM_LLM_TUNNEL_DISABLE: "",
} as const

export interface BuildIcodeEnvInput {
  /** Immutable shared credential lifecycle captured when the host starts this runtime. */
  authBinding?: AuthBinding
  authScope?: "production" | "development" | "e2e"
  token: string
  proxyUrl: string
  userId: string
  adeId: string
  sessionId?: string
  /**
   * 本地 jsonl 落盘归属 id（覆盖 LOOM_SESSION_ID；仅影响 icode 内核 sessionLogger / emitKernelTrace
   * 的 <id>.jsonl 文件名，**不**影响后端关联用的 ICODE_SESSION_ID / LOOM_EXTRA_BODY.session_id）。
   * 缺省 = sessionId（GUI 宿主每 tab 唯一，jsonl 与后端同 id）。loom-cli standalone 传 "_loom_cli"
   * 把内核 jsonl 桶化到伪桶，避免每次 `loom -p` chat 都产生一个独立孤儿 jsonl（issue #12），
   * 同时保留唯一 sessionId 给后端做请求级会话关联。
   */
  logSessionId?: string
  adeName?: string
  extraSkillDirs: string[]
  reuseClaudeSkills: boolean
  /**
   * binary 内置 stream watchdog 开关。2026-06-12 起内核 default-on（fix/model-wait-unbounded）：
   * - true → 注入 LOOM_ENABLE_STREAM_WATCHDOG=1（保留对老版本 binary 的 opt-in 兼容，
   *   新 binary 下与不传等效）；idle 值缺省**不再注入**（见 streamIdleTimeoutMs jsdoc）
   * - false → 注入 LOOM_ENABLE_STREAM_WATCHDOG=0 显式关闭（排障逃生口）
   * - 不传 → 不注入，跟随内核默认（开，330s / remote 120s）
   * binary watchdog 触发后先重发流式（预算 1，2026-07-27 起）再回落非流式，
   * 不是直接退出进程，故不会让宿主误判 unexpected exit。四宿主 caller 均显式传 true：
   *
   * - VSCode 扩展（SDK transport, subprocess.ts）：经 SessionConfig.enableStreamWatchdog
   *   传 true。SDK 另有 host-side idle watchdog（idleHardMs 600s）作最后兜底，binary 330s
   *   先介入（早期"默认 false 怕 SDK unexpected exit"的顾虑因走 fallback 不退出已弱化）。
   * - loom-cli repl：裸 spawn binary（repl.ts 直接调 buildIcodeEnv），没有 host-side idle
   *   watchdog，只靠 binary 内置兜底。
   * - IntelliJ / VS：用 ProcessBuilder spawn，各有自实现的 host-side idle watchdog
   *   （LoomCliProcessWatchdog.kt / LoomCliProcessClient.Watchdog.cs，idleHardMs 默认 600s，
   *   与本文件 VSCode 行对齐；收到任意 stdout 行即 kick，故内核 keep_alive 心跳同样兜住它们），
   *   binary 330s 先介入。改 idleHardMs 默认需三宿主同步（见 LoomCliProcessTypes.kt/.cs）。
   *
   * binary 内部消费见 resources/icode/src/services/api/streamGuards.ts
   */
  enableStreamWatchdog?: boolean
  /** watchdog idle 超时（毫秒）。**缺省不注入**（2026-07-28 收缩）：内核默认
   *  330s（remote 120s，SSOT streamGuards.ts SERVER_ALIGNED_TIMEOUT_MS），且不
   *  注入才能让用户 export 的 LOOM_STREAM_IDLE_TIMEOUT_MS 透传（回滚逃生口）。
   *  只在显式配置正数时注入覆盖；0/负数不注入。关闭走 enableStreamWatchdog=false */
  streamIdleTimeoutMs?: number
  /**
   * Loomx 端启用「配置完全隔离」时设 true。开启后输出 env 会含：
   *  - LOOM_DISABLE_CONTEXT_MDS=1：关 CLAUDE.md / .claude/CLAUDE.md / .claude/rules 自动加载
   *  - LOOM_PROJECT_CONFIG_DIRNAME=.loom：项目级配置目录改读 .loom/
   * 默认 false，保持 loom-vscode 等其他调用方现有行为。
   */
  isolatedConfig?: boolean
  /**
   * 当前会话选中的底层模型名（ADE config.models[].name，由后端按真实 provider/model 填）。
   * 私有化部署用自定义模型名（如 "qwen3.5-plus" / "claude-opus-4-6-cc"），CLI 的 firstParty
   * 默认名（claude-sonnet-4-6 等）在这些部署不存在 → 404。传入后把所有模型档位都 pin 到它，
   * 让主循环 / 各档默认 / 小快 / 子 agent 全部指向部署真实存在的模型。
   * 不传（undefined / 空串）则维持全中和，CLI 回落到自身默认（适用于本就路由 firstParty 名的部署）。
   */
  model?: string
  /**
   * 自签 CA 证书 bundle 文件路径，覆盖默认中和（NODE_EXTRA_CA_CERTS）。
   * 私有化部署 LBS 用自签证书时显式 opt-in，让 bun TLS 层信任该 CA。
   * 由上层从 `loom.extraCaCerts` setting 读取（VSCode）/ env / config（loom-cli）。
   * 不传则维持中和，bun 回落到系统 CA store（公网 LBS 必通）。
   */
  extraCaCertsPath?: string
  /**
   * HTTPS 代理 URL，覆盖默认中和（HTTPS_PROXY / HTTP_PROXY / ALL_PROXY 全设为该值）。
   * 企业内网强制走出口代理 / 私有化客户网络隔离时显式 opt-in。
   * 由上层从 `loom.httpsProxy` setting 读取（VSCode）/ env / config（loom-cli）。
   * 不传则维持中和，子进程直连（不被 host shell 的代理变量污染）。
   * NO_PROXY 仍保持中和，避免与显式代理设置冲突；如需 bypass 走 host shell 自管。
   */
  httpsProxy?: string
  /**
   * 仅当 LBS 用自签证书且 hostname/IP 不在 SAN 列表（标签 C1/C2 应急）才打开。
   * 开启后注入 LOOM_INSECURE_TLS_SKIP_HOSTNAME=1，目标语义：CLI 子进程仍校验 CA chain，
   * 仅跳过 hostname 校验，比 NODE_TLS_REJECT_UNAUTHORIZED=0 安全得多（保留 chain 防御）。
   *
   * 状态：主路径已通。4 宿主 spawn env wiring（注入 + 中和）+ CLI 内核消费均已落地——
   * 内核 resources/icode/src/utils/mtls.ts 的 3 个 TLS 构造点（getMTLSAgent /
   * getWebSocketTLSOptions / getTLSFetchOptions）与 proxy.ts 的 2 个代理隧道点（createHttpsProxyAgent /
   * getProxyAgent）在 shouldSkipTlsHostnameCheck() 为真时挂 checkServerIdentity:()=>undefined，
   * 跳过 hostname identity 但保留 CA chain 校验。守护测试 mtls.skipHostname.test.ts。
   * 覆盖范围 = 主模型/LBS 出站 + MCP 数据传输 + 各 WS + HTTPS 代理隧道；niche bare-fetch 路径
   * （bridge SSE / direct-connect / MCP OAuth / telemetry）不覆盖，详见 mtls.ts 该 helper 的限制说明。
   * 区别于全局 LOOM_INSECURE_TLS=1（loom-cli applyInsecureTlsOptIn 设 NODE_TLS_REJECT_UNAUTHORIZED=0，
   * 整关校验，更危险，两者别混用）。
   *
   * 优先方案：运维加 SAN 重签 cert（治本，零客户端配置）；本开关仅应急（C1/C2）。
   *
   * 由上层从 `loom.insecureTlsSkipHostname` setting 读取（VSCode）/ `LOOM_INSECURE_TLS_SKIP_HOSTNAME=1`
   * env（loom-cli）/ loom-host.json（IntelliJ/VS，Phase 5B）。不传则维持中和。
   */
  skipTlsHostnameCheck?: boolean
  /**
   * 单次请求 output token 上限（注入 LOOM_MAX_OUTPUT_TOKENS）。
   * 调用方先用 getAdeMaxOutputTokens 算出最终数值再传入, buildIcodeEnv 只做透传。
   * 缺失 / 非正数: 不注入, 让 CLI 回落自身默认。
   */
  maxOutputTokens?: number
  /**
   * 上下文窗口阈值（注入 LOOM_MAX_CONTEXT_TOKENS, 供 CLI autocompact 计算）。
   * 调用方先用 getAdeEffectiveContextLimit = min(maxTokens, maxInputTokens) 算出最终数值再传入。
   * 缺失 / 非正数: 不注入, 让 CLI 回落自身默认。
   */
  maxContextTokens?: number
  /**
   * 报文采集策略（注入 LOOM_LOG_CAPTURE_PAYLOAD；off/summary/debug）。
   * 2026-06-10 裁决：接口请求报文默认全量采集（仅本地落盘）。缺失时不注入，
   * 内核 env 缺省同样默认 debug —— 老宿主拉起新内核行为一致。
   */
  capturePayload?: string
  /** 报文采集 host 白名单（逗号 join 注入 LOOM_LOG_PAYLOAD_ALLOWED_HOSTS）。空 = 全部 host，不注入。 */
  payloadAllowedHosts?: string[]
  /** 报文预览截断字节数（注入 LOOM_LOG_PAYLOAD_MAX_BYTES）。非正数不注入，内核默认 8192。 */
  payloadMaxBytes?: number
  /**
   * 单 session 内并发执行的 subagent 数上限（注入 LOOM_MAX_CONCURRENT_SUBAGENTS）。
   * 不传 / 非正数：不注入，内核走全局工具并发窗口。
   */
  maxConcurrentSubagents?: number
  /**
   * 「确认当前容器为可信沙箱」逃生口（注入 LOOM_ASSUME_SANDBOX=1）。安全相关、fail-closed：
   * 仅 true 时注入；false / undefined / 上层读不到都不注入 → 内核 isRootWithoutSandbox()
   * （per-thread daemon 守卫）与 setup.ts boot 守卫均按「非 sandbox」降级 / 拒绝 bypass 自动放行。
   * 来源：loom-host.json `assumeSandbox`（VSCode/IntelliJ/VS）/ `LOOM_ASSUME_SANDBOX` env（loom-cli）。
   * 与 IS_SANDBOX=1 / LOOM_BUBBLEWRAP 同属逃生口集（内核两道守卫的逃生口集一致）。
   */
  assumeSandbox?: boolean
  /**
   * app-server daemon subactivity normalizer 心跳间隔（注入 LOOM_APP_SERVER_SUBACTIVITY_TICK_MS）。
   * daemon 在 appServerDaemon.ts 读 env 决定 InternalSubactivityTracker tick；不传走 daemon 默认 5000ms
   * （与 SDK SubactivityTracker:70 同源）。VSCode 经 `loom.subactivityTickMs` 设置注入；IntelliJ/VS 不注入
   *（无对应设置）走默认。`0` 显式禁用 timer（测试/关闭心跳）；非数字 → daemon 走 5000ms 默认。
   * 与 maxOutputTokens / maxContextTokens 同模式：调用方算好数值传入，buildIcodeEnv 只做透传。
   */
  subactivityTickMs?: number
  /**
   * 注入 skill 自建子会话的 env 契约（spec docs/specs/2026-07-05-subagent-session-mapping-design.md §5.3）：
   * LOOM_SERVER_URL（尾斜杠清洗）/ LOOM_ADE_RESOURCE_ID / LOOM_WORKSPACE_ID / LOOM_ADE_ROLE。
   * 恒注入：任一缺失写空串中和宿主 shell 残留（内核 trim 判空仍视为缺失并结构化报错）。
   * workspaceId 由宿主 spawn 前有界等待 ADE 内置物理工作区注册结果取得。
   */
  serverUrl?: string
  adeResourceId?: number
  workspaceId?: string
  adeRole?: string
  /**
   * 当前宿主私有的 ADE 集成凭证缓存路径。只传路径，不传 secret；缺省恒注入空串中和宿主
   * shell 残留。iCode 的 Git helper 按 server/user/ADE/URL 再做运行时校验。
   */
  integrationCredentialsPath?: string
  /**
   * 当前 ADE 绑定项目 id（LBS adeList projectId），注入 LOOM_PROJECT_ID —— 子会话 env 契约
   * 第 7 键（spec docs/specs/2026-07-10-subsession-project-id-design.md）：内核把它带进子会话
   * 创建 payload（REST body / ACP session/new _meta）。恒注入：缺失写空串中和（同上 4 字段理由）；
   * ADE 未绑项目 / 老 LBS 不下发 → 空串照发，服务端字段可选，行为与现状一致。
   */
  projectId?: number
  /**
   * 子会话 ACP 通道（spec docs/specs/2026-07-05-subagent-session-acp-design.md §5.3）：
   * endpoint 为宿主派生的完整 ws(s) URL；createMode 为建会话策略（宿主与 iCode 均默认 acp）。
   * 未传时仍恒注入空串中和宿主 shell 残留；iCode 将空串归一为 acp。
   */
  acpSubsessionEndpoint?: string
  subsessionCreateMode?: "http" | "acp"
  /** LLM 推理 ACP 端点；缺失时内核明确报错，不降级到 SSE。 */
  llmTunnelEndpoint?: string
  /** 当前 ADE 是否启用 Auto 路由。true 时必须禁用旧 SSE/HTTP fallback，避免静默换模型。 */
  requireAutoModelRouting?: boolean
  /** 当前 ADE 的权威模型路由版本；缺失恒注入空串，不伪造默认版本。 */
  routingRevision?: string
  /**
   * 专家模式（spec docs/specs/2026-07-09-expert-mode-kb-exclusive-gating-design.md）：
   * true 注入 LOOM_EXPERT_MODE=1 —— 内核 ask_knowledge_base 仅在「专家模式 且 endpoint 非空」时
   * 对模型可见（默认模式永不调用知识库）；专家模式内部 = 默认优先查库
   * （spec 2026-08-04-expert-mode-kb-default-first-design.md，使用强度变更不改可见性判据）。
   * 恒注入空串中和（同子会话字段理由）；知识库链路复用子会话 env（endpoint 等），无独立 RAG env。
   */
  expertMode?: boolean
}

export type IcodeEnv = Record<string, string>

/**
 * 构造 spawn icode binary 时的 env 集合。
 * 4 个 spawner（扩展 adapter / 扩展 debug / SDK transport / loom-cli repl）共享，
 * 是扩展和 CLI 唯一的 env 构造点（消除 drift 风险）。
 */
export function buildIcodeEnv(input: BuildIcodeEnvInput): IcodeEnv {
  const env: IcodeEnv = {}
  // Always neutralize inherited host values. A nested runtime must explicitly
  // preserve its originating binding rather than adopt another account.
  env.LOOM_INTERNAL_AUTH_BINDING = input.authBinding ? JSON.stringify(input.authBinding) : ""
  env.LOOM_INTERNAL_AUTH_SCOPE = input.authBinding ? input.authScope ?? "production" : ""

  if (input.token) {
    env.LOOM_API_CUSTOM_HEADERS = `Authorization: Bearer ${input.token}`
    // 同时显式设 LOOM_API_AUTH_TOKEN：这是 CLI 唯一能稳定关掉个人 OAuth 的开关。
    // 否则当用户机器钥匙串里存在 Claude OAuth（登录过个人 Loom）时，
    // client.ts 的 isClaudeAISubscriber() 会改用个人 OAuth token 当 Authorization，
    // 顶掉上面注入的 loom token → LBS worker 回 401 "Invalid or expired token"。
    // 占位 LOOM_API_API_KEY 未经 approve、不算 hasExternalApiKey，关不掉 OAuth；
    // 而 LOOM_API_AUTH_TOKEN 在 auth.ts:isAnthropicAuthEnabled 里是直查 env 的硬开关。
    // 钥匙串条目按 LOOM_CONFIG_DIR 路径哈希命名，删 ~/.loom 删不掉它，故必须从源头堵。
    env.LOOM_API_AUTH_TOKEN = input.token
  }

  env.LOOM_API_API_KEY = input.adeId ? `ade-${input.adeId}` : "icode-proxy"

  if (input.proxyUrl) {
    env.LOOM_API_BASE_URL = input.proxyUrl
    env.ICODE_PROXY_URL = input.proxyUrl
  }

  env.LOOM_CONFIG_DIR = loomHomeDir()
  env.LOOM_BASH_STREAM_OUTPUT = "1"
  env.LOOM_MAX_RETRIES = "2"

  if (input.enableStreamWatchdog) {
    env.LOOM_ENABLE_STREAM_WATCHDOG = "1"
    // ⚠️ 只有显式配置才注入具体值（2026-07-28 review 后收缩）：宿主 spawn env 是
    // {...process.env, ...本函数}，无条件注入会盖掉用户 export 的
    // LOOM_STREAM_IDLE_TIMEOUT_MS——spec §5.6 的免发版回滚逃生口就此失效。
    // 缺省不注入 = 内核默认（330s / remote 120s，SSOT streamGuards.ts）+
    // 用户 env 可透传，三宿主同口径（IntelliJ/VS 已同步移除硬编码注入）。
    if (typeof input.streamIdleTimeoutMs === "number" && input.streamIdleTimeoutMs > 0) {
      env.LOOM_STREAM_IDLE_TIMEOUT_MS = String(input.streamIdleTimeoutMs)
    }
  } else if (input.enableStreamWatchdog === false) {
    // 内核已 default-on，显式 false 必须注入 "0" 才真正关闭（否则成 no-op）
    env.LOOM_ENABLE_STREAM_WATCHDOG = "0"
  }

  // 一键关掉 binary 的所有 "phone home" 行为：auto-updater / release notes /
  // trusted device / fast mode metrics / schedule cron 上报等。
  // loom 自维护 binary，不接 anthropic 源；私有化客户机房没公网时这些检查会
  // 拖慢启动并报错；走 LBS proxy 也没必要让 binary 直连外网。
  env.LOOM_DISABLE_NONESSENTIAL_TRAFFIC = "1"
  // 二重保险：单独再关 auto-updater（即使非"essential traffic"模式也能关）
  env.DISABLE_AUTOUPDATER = "1"

  // 凭证 / 路由 / 模型隔离：中和会让 CLI 改用"个人/第三方凭证或个人模型"的 host env。
  // 清单与说明见 NEUTRALIZED_HOST_ENV_VARS。钥匙串里的个人 OAuth 另由上面的 LOOM_API_AUTH_TOKEN
  // 令 isAnthropicAuthEnabled=false 而不被取用。详见 docs/superpowers/specs/2026-05-25-cli-credential-isolation-design.md
  for (const k of NEUTRALIZED_HOST_ENV_VARS) env[k] = ""

  // 模型 pin：把已知的 ADE 模型名注入到所有模型档位（主 / 各档默认 / 小快 / 子 agent）。
  // CLI 直读 process.env 这些变量（model.ts），--model 只覆盖主循环管不到旁路（记忆召回 /
  // haiku / 子 agent 等），各档默认在 firstParty 下硬编码成 claude-sonnet-4-6 —— 私有化部署
  // 没有这个名字就 404。注入真实模型名后每条路径都指向部署存在的模型；注入了值同样覆盖 host
  // 污染，隔离保护不丢。LOOM_API_CUSTOM_MODEL_OPTION 不在此列（它只往选择列表加项，保持中和）。
  // model 为空时不进此分支，维持上面的全中和（干净回落）。
  if (input.model) {
    env.LOOM_API_MODEL = input.model
    env.LOOM_API_SMALL_FAST_MODEL = input.model
    env.LOOM_API_DEFAULT_OPUS_MODEL = input.model
    env.LOOM_API_DEFAULT_SONNET_MODEL = input.model
    env.LOOM_API_DEFAULT_HAIKU_MODEL = input.model
    env.LOOM_SUBAGENT_MODEL = input.model
  }

  // 网络层隔离：中和 host shell 的代理 + TLS CA env。
  // 清单与说明见 NEUTRALIZED_NETWORK_ENV_VARS。中和后 bun 回落到系统默认（系统 CA + 直连）。
  for (const k of NEUTRALIZED_NETWORK_ENV_VARS) env[k] = ""

  // opt-in 覆盖：私有化部署 LBS 自签证书 / 必须走企业代理时显式传入。
  // 覆盖在中和之后，确保 host shell 污染不会绕过 loom 设置（顺序对调会让 host 值仍在）。
  if (input.extraCaCertsPath) {
    env.NODE_EXTRA_CA_CERTS = input.extraCaCertsPath
  }
  if (input.httpsProxy) {
    // 三档全设：bun / curl / Node fetch 不同模块读取的变量不一致，全设兜底；
    // NO_PROXY 仍保持中和（用户若需 bypass 由自己的部署文档说明，避免在此引入歧义）。
    env.HTTPS_PROXY = input.httpsProxy
    env.HTTP_PROXY = input.httpsProxy
    env.ALL_PROXY = input.httpsProxy
  }
  if (input.skipTlsHostnameCheck) {
    env.LOOM_INSECURE_TLS_SKIP_HOSTNAME = "1"
  }

  // 声明 loom 为 inference 路由的 host owner：CLI 会从所有 settings 源（用户 / 项目 /
  // 企业 managed-settings / 全局 config 的 env 块）剥离 provider/model 路由变量，挡住
  // settings 侧的个人或企业路由覆盖。host env 侧的污染由上面的中和兜底（两层互补）。
  env.LOOM_PROVIDER_MANAGED_BY_HOST = "1"

  if (input.userId) env.ICODE_USER_ID = input.userId
  if (input.adeId) env.ICODE_ADE_ID = input.adeId
  // 注入 skill 自建子会话 env 契约（spec 2026-07-05-subagent-session-mapping §5.3）。
  // 恒注入：缺失时写空串而非省略——spawn env 以 {...process.env, ...computed} 合并，
  // 省略会让宿主 shell 残留的同名变量透传进子进程（loom-in-loom 场景把子会话建到
  // 错误 workspace/服务器），空串中和后 skill 的「缺失即报错」检测（-z 判空）依然成立。
  env.LOOM_SERVER_URL = input.serverUrl ? input.serverUrl.replace(/\/+$/, "") : ""
  env.LOOM_INTEGRATION_CREDENTIALS_PATH = input.integrationCredentialsPath ?? ""
  env.LOOM_ADE_RESOURCE_ID = input.adeResourceId !== undefined ? String(input.adeResourceId) : ""
  env.LOOM_WORKSPACE_ID = input.workspaceId ?? ""
  env.LOOM_ADE_ROLE = input.adeRole ?? ""
  env.LOOM_PROJECT_ID = input.projectId !== undefined ? String(input.projectId) : ""
  // 子会话 ACP 通道（spec 2026-07-05-subagent-session-acp §5.3）：恒注入空串中和；
  // 未传时恒注入空串中和宿主 shell 残留；iCode 将空串归一为 acp。
  env.LOOM_ACP_SUBSESSION_ENDPOINT = input.acpSubsessionEndpoint ?? ""
  env.LOOM_SUBSESSION_CREATE_MODE = input.subsessionCreateMode ?? ""
  // 恒注入端点并覆盖旧开关，所有模型请求必须通过 ACP。缺端点同样禁止 HTTP 降级。
  // IntelliJ / VS 自实现 spawner 不走本函数，须同步该策略。
  env.LOOM_LLM_TUNNEL_ENDPOINT = input.llmTunnelEndpoint ?? ""
  Object.assign(env, REQUIRED_LLM_TUNNEL_ENV)
  env.LOOM_REQUIRE_AUTO_MODEL_ROUTING = input.requireAutoModelRouting ? "1" : ""
  env.LOOM_MODEL_ROUTING_REVISION = input.routingRevision?.trim() ?? ""
  // 专家模式（spec 2026-07-07 expert-mode-skill-resource-link）：恒注入空串中和
  env.LOOM_EXPERT_MODE = input.expertMode ? "1" : ""
  if (input.sessionId) {
    env.ICODE_SESSION_ID = input.sessionId
    // icode 内 sessionLogger / loadLoomSkills 占位符读 LOOM_SESSION_ID（与外部 ICODE_* 约定不一致的历史命名）
    // 注 alias 让 icode 侧 logSpawn/logReady/${LOOM_SESSION_ID} 能关联宿主当前 session，不再落 _orphan。
    // logSessionId 覆盖本地 jsonl 归属（loom-cli standalone 桶化到 _loom_cli，issue #12）；缺省同 sessionId。
    env.LOOM_SESSION_ID = input.logSessionId ?? input.sessionId
  }
  if (input.adeName) env.LOOM_ADE_NAME = input.adeName

  // 路径分隔符：用 path.delimiter（Windows ";"，POSIX ":"）跟 CLI 端的
  // split(path.delimiter) 对齐；写死 ":" 会让 Windows 上 "C:\a" 这种含冒号的盘符路径
  // 被错误切分。同 visual-studio 端 LoomCliProcessStartInfoFactory.ApplyEnvironment。
  if (input.extraSkillDirs.length > 0) {
    env.LOOM_EXTRA_SKILL_DIRS = input.extraSkillDirs.join(pathDelimiter)
  }
  // 用 path.join 拼平台正规分隔符，避免 Windows 上 "C:\Users\x/.loom/skills" 混合分隔符
  if (input.reuseClaudeSkills) {
    env.LOOM_EXTRA_USER_SKILL_DIRS = join(homedir(), ".loom", "skills")
  }

  if (input.userId || input.adeId || input.sessionId) {
    const extra: Record<string, string> = {}
    if (input.userId) extra.user_id = input.userId
    if (input.adeId) extra.ade_id = input.adeId
    if (input.sessionId) extra.session_id = input.sessionId
    env.LOOM_EXTRA_BODY = JSON.stringify(extra)
  }

  // Loomx 端「配置完全隔离」opt-in：关 CLAUDE.md 自动加载 + 项目级目录改读 .loom/
  // 详见 docs/superpowers/specs/2026-05-27-loom-project-config-dirname-design.md（loomx 仓库）
  if (input.isolatedConfig) {
    env.LOOM_DISABLE_CONTEXT_MDS = "1"
    env.LOOM_PROJECT_CONFIG_DIRNAME = ".loom"
  }

  // ADE token 上限注入: 调用方负责先算 effective values (min/优先级), buildIcodeEnv 只做透传。
  // CLI binary 识别这两个 env 用于 autocompact 阈值与单次请求 max_tokens 兜底。
  if (typeof input.maxContextTokens === "number" && input.maxContextTokens > 0) {
    env.LOOM_MAX_CONTEXT_TOKENS = String(input.maxContextTokens)
  }
  if (typeof input.maxOutputTokens === "number" && input.maxOutputTokens > 0) {
    env.LOOM_MAX_OUTPUT_TOKENS = String(input.maxOutputTokens)
  }

  // 报文采集（内核 sessionLogger 按策略写 network_detail）：宿主把日志设置透传给内核。
  if (input.capturePayload) env.LOOM_LOG_CAPTURE_PAYLOAD = input.capturePayload
  if (input.payloadAllowedHosts && input.payloadAllowedHosts.length > 0) {
    env.LOOM_LOG_PAYLOAD_ALLOWED_HOSTS = input.payloadAllowedHosts.join(",")
  }
  if (typeof input.payloadMaxBytes === "number" && input.payloadMaxBytes > 0) {
    env.LOOM_LOG_PAYLOAD_MAX_BYTES = String(input.payloadMaxBytes)
  }

  // subagent 并发上限：CLI 内核 toolOrchestration 用此 env 做并发信号量。
  // 恒注入（同上面子会话 7 键的理由）：spawn env 以 {...process.env, ...computed} 合并，条件注入会让
  // 宿主 shell 残留的同名变量透传进子进程 —— 用户在设置页把上限设成 0（UI 明写「0 = 不限」）时，
  // loom-in-loom / CI export 过该变量的环境下内核仍读到旧值，「不限」静默失效（2026-07-20 审计）。
  // 0 / 不传 → 注入 "0"，内核 semaphore 的 `n > 0 ? n : 0` 收敛为不限，语义与省略一致且能中和继承值。
  env.LOOM_MAX_CONCURRENT_SUBAGENTS =
    typeof input.maxConcurrentSubagents === "number" && input.maxConcurrentSubagents > 0
      ? String(input.maxConcurrentSubagents)
      : "0"

  // 可信沙箱逃生口（安全 fail-closed）：仅 true 时注入 LOOM_ASSUME_SANDBOX=1。
  // 内核两道守卫（setup.ts boot + permissionSetup.isRootWithoutSandbox per-thread）据此放行
  // root 下的 bypass 自动放行；不传 / false → 不注入 → 守卫保持「非 sandbox」降级（默认安全）。
  if (input.assumeSandbox) {
    env.LOOM_ASSUME_SANDBOX = "1"
  }

  // app-server daemon subactivity tick：仅当显式提供时注入（含 0，表禁用 timer）；不提供时由 daemon 默认 5000ms 兜底。
  // 用 Number.isFinite 区分 undefined（不注入）与 0/正整数（注入）—— 注意 0 是有效"关心跳"的显式 opt-out，
  // 不能用 truthy 判别（与 daemon 端 falsy-zero 修复对齐）。
  if (typeof input.subactivityTickMs === "number" && Number.isFinite(input.subactivityTickMs) && input.subactivityTickMs >= 0) {
    env.LOOM_APP_SERVER_SUBACTIVITY_TICK_MS = String(input.subactivityTickMs)
  }

  return env
}
