import { isEnvTruthy } from './envUtils.js'
import { appendIntegrationGitConfig } from '../services/integrations/gitCredentialHelper.js'

/**
 * Env vars to strip from subprocess environments when running inside GitHub
 * Actions. This prevents prompt-injection attacks from exfiltrating secrets
 * via shell expansion (e.g., ${LOOM_API_API_KEY}) in Bash tool commands.
 *
 * The parent claude process keeps these vars (needed for API calls, lazy
 * credential reads). Only child processes (bash, shell snapshot, MCP stdio, LSP, hooks) are scrubbed.
 *
 * GITHUB_TOKEN / GH_TOKEN are intentionally NOT scrubbed — wrapper scripts
 * (gh.sh) need them to call the GitHub API. That token is job-scoped and
 * expires when the workflow ends.
 */
const GHA_SUBPROCESS_SCRUB = [
  // Anthropic auth — claude re-reads these per-request, subprocesses don't need them
  'LOOM_API_API_KEY',
  'LOOM_OAUTH_TOKEN',
  'LOOM_API_AUTH_TOKEN',
  'LOOM_API_FOUNDRY_API_KEY',
  'LOOM_API_CUSTOM_HEADERS',

  // OTLP exporter headers — documented to carry Authorization=Bearer tokens
  // for monitoring backends; read in-process by OTEL SDK, subprocesses never need them
  'OTEL_EXPORTER_OTLP_HEADERS',
  'OTEL_EXPORTER_OTLP_LOGS_HEADERS',
  'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
  'OTEL_EXPORTER_OTLP_TRACES_HEADERS',

  // Cloud provider creds — same pattern (lazy SDK reads)
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AZURE_CLIENT_SECRET',
  'AZURE_CLIENT_CERTIFICATE_PATH',

  // GitHub Actions OIDC — consumed by the action's JS before claude spawns;
  // leaking these allows minting an App installation token → repo takeover
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'ACTIONS_ID_TOKEN_REQUEST_URL',

  // GitHub Actions artifact/cache API — cache poisoning → supply-chain pivot
  'ACTIONS_RUNTIME_TOKEN',
  'ACTIONS_RUNTIME_URL',

  // claude-code-action-specific duplicates — action JS consumes these during
  // prepare, before spawning claude. ALL_INPUTS contains anthropic_api_key as JSON.
  'ALL_INPUTS',
  'OVERRIDE_GITHUB_TOKEN',
  'DEFAULT_WORKFLOW_TOKEN',
  'SSH_SIGNING_KEY',
] as const

/**
 * Returns a copy of process.env with sensitive secrets stripped, for use when
 * spawning subprocesses (Bash tool, shell snapshot, MCP stdio servers, LSP
 * servers, shell hooks).
 *
 * Gated on LOOM_SUBPROCESS_ENV_SCRUB. claude-code-action sets this
 * automatically when `allowed_non_write_users` is configured — the flag that
 * exposes a workflow to untrusted content (prompt injection surface).
 */
// Registered by init.ts after the upstreamproxy module is dynamically imported
// in CCR sessions. Stays undefined in non-CCR startups so we never pull in the
// upstreamproxy module graph (upstreamproxy.ts + relay.ts) via a static import.
let _getUpstreamProxyEnv: (() => Record<string, string>) | undefined

/**
 * Called from init.ts to wire up the proxy env function after the upstreamproxy
 * module has been lazily loaded. Must be called before any subprocess is spawned.
 */
export function registerUpstreamProxyEnvFn(
  fn: () => Record<string, string>,
): void {
  _getUpstreamProxyEnv = fn
}

/**
 * 宿主身份位全集：由外层宿主注入、用来告诉**当前这个内核进程**「我跑在谁里面」的 env。
 *
 * 它们描述的是本进程的宿主，对子进程一律不成立，继承下去就是身份污染。新增判据用的宿主
 * 身份 env 必须加进本清单，**别只加判据函数** —— 判据在内核里读 process.env，而 process.env
 * 顺着每一次 spawn 往下传，判据自己拦不住继承。
 */
const HOST_IDENTITY_ENV = [
  'LOOM_APP_SERVER',
  'LOOM_INTERNAL_HOST_LIVENESS_FD',
  'LOOM_CONVERSATION_FORK_CHECKPOINTS',
] as const

/**
 * LOOM PATCH（spec 2026-08-13 防线 0；2026-08-14 扩到宿主身份位全集）：从一份**已复制**的 env
 * 里剥掉宿主身份位。函数名沿用 stripDaemonIdentity（下方 AST 扫描闸按名字认包裹函数，改名要
 * 同步改闸和二十余个调用点），实际剥的是 [HOST_IDENTITY_ENV] 全集。
 *
 * LOOM_APP_SERVER=1 若原样传给子进程，子进程链上任何一次 loom 调用都会命中 entrypoints/cli.tsx
 * 的 daemon 分支并永久阻塞在 stdin 上，成为无人回收、持有 workspace 目录句柄的僵尸进程
 * —— 这是「一次宿主关闭沉淀十余个 loom.exe」的自我复制通道。
 *
 * 真正会起内层 loom 的出口是本函数已有的那几个，其中最直白的是 [worktree] 的 tmux 分支
 * （注释原文：「这份 env 是给 tmux 里那个**内层 loom** 的」）与 [terminalPanel]。
 * ⚠️ 别把链路写成「Bash 工具子进程里用户敲 loom」——那个子进程没有 TTY，起不了 TUI；
 * 可达形态是命令自己造 TTY（`tmux new -d loom` 之类）或走上面那些内层 loom 出口。
 *
 * ⚠️ 2026-08-14 这里曾短暂有过第二个键 LOOM_NO_BACKGROUND_TASK_SURFACE，已随其判据一并删除
 * （论据被推翻，见 utils/abortReason.ts 的历史说明）。清单退回单键**不代表**这道防线可以撤：
 * 它是「新增宿主身份 env 必须同时加进本清单」这条规矩的载体，下一个身份位还得走这里。
 *
 * ⚠️ 抽成独立函数是因为 [subprocessEnv] **不是**唯一出口（2026-08-13 对抗式评审）：内核里另有
 * 一批直接摊 `...process.env` 的 spawn 点绕过它，其中 mcp/headersHelper 跑的是用户配置的任意
 * 命令、还带 shell: true，是这些旁路里最像自我复制通道的一个。防线 0 原本声称「只有
 * subprocessEnv 一个出口」，那个前提当时就已不成立。现在所有出口共用本函数，出口全集由
 * subprocessEnv.daemonIdentity.test.ts 的扫描用例枚举并拦住新增旁路（别在这里写死站点数量，
 * 会漂）。
 *
 * ⚠️ 入参必须是副本：直接对 process.env 调用会污染当前进程自身的 env，daemon 会就地失去身份
 * （cli.tsx 的分支判据、内核内按该 env 门控的输出形状都会失效）。
 */
export function stripDaemonIdentity<T extends NodeJS.ProcessEnv>(env: T): T {
  for (const key of HOST_IDENTITY_ENV) {
    delete (env as NodeJS.ProcessEnv)[key]
  }
  return env
}

export function subprocessEnv(): NodeJS.ProcessEnv {
  // CCR upstreamproxy: inject HTTPS_PROXY + CA bundle vars so curl/gh/python
  // in agent subprocesses route through the local relay. Returns {} when the
  // proxy is disabled or not registered (non-CCR), so this is a no-op outside
  // CCR containers.
  const proxyEnv = _getUpstreamProxyEnv?.() ?? {}

  // LOOM PATCH（spec 2026-08-13 防线 0）：daemon 身份绝不继承给子进程，理由见 stripDaemonIdentity。
  // 因此这里不能再返回 process.env 本体 —— 必须先复制，否则剥离会污染当前进程自身的 env。
  const env = stripDaemonIdentity({ ...process.env, ...proxyEnv })

  if (isEnvTruthy(process.env.LOOM_SUBPROCESS_ENV_SCRUB)) {
    for (const k of GHA_SUBPROCESS_SCRUB) {
      delete env[k]
      // GitHub Actions auto-creates INPUT_<NAME> for `with:` inputs, duplicating
      // secrets like INPUT_ANTHROPIC_API_KEY. No-op for vars that aren't action inputs.
      delete env[`INPUT_${k}`]
    }
  }
  return appendIntegrationGitConfig(env)
}
