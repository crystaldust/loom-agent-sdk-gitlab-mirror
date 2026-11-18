# Loom Agent SDK 中 Claude 与 Anthropic 变量及痕迹排查报告

排查日期：2026-11-17（已于同日完成 P1–P5 全量替换与门禁固化）。排查对象为当前 `loom-agent-sdk` 仓库源码及编译产物（`src/`、`examples/`、`scripts/`、`runtime/icode/src/`、`runtime/packages/` 及 `dist/runtime/*/loom-runtime`）。

注：以下统计为品牌替换前基线盘点；当前源码层自研 `CLAUDE_*` / `ANTHROPIC_*` 变量及 `claude.ai` 域名已全部替换为 `LOOM_*` / `LOOM_API_*` 及 Loom 域名（仅保留 [env.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/env.ts) 中宿主环境变量剥离前缀常量与第三方 `@anthropic-ai/*` npm 包内置字符串），由 [brandCleanliness.test.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/tests/unit/brandCleanliness.test.ts) 门禁持续守护。

与旧版 `@aicoda/loom-cli` 相比，本项目已在 SDK 注入层通过前缀剥离与直连改造大幅收窄了外部环境变量渗透面；但底层 `runtime/` 仍复用自 LAC 内核（`dc5c452e9`），其运行时变量契约、HTTP 协议头及未激活模块编译闭包中仍保留完整的 Claude Code / Anthropic 变量体系。

## 一、总体对比与核心结论

| 检查维度 | SDK 宿主设置端（src/env.ts） | Runtime 源码层（runtime/） | 编译后二进制（dist/runtime/loom-runtime） |
|---|---|---|---|
| CLAUDE_CODE_ 前缀变量 | 17 个（5 个置空隔离 + 12 个显式设置） | 282 个 CLAUDE_ 标识符（含测试外全仓） | 183 个 CLAUDE_CODE_ 去重字符串 |
| 其他 CLAUDE_ 前缀变量 | 2 个（CLAUDE_CONFIG_DIR、CLAUDE_STREAM_IDLE_TIMEOUT_MS） | 计入上方 282 个 | 70 个去重字符串 |
| ANTHROPIC_ 前缀变量 | 8 个（2 个置空隔离 + 6 个端点与模型槽位） | 35 个 ANTHROPIC_ 标识符 | 34 个去重字符串 |
| 宿主环境剥离策略 | 按 ANTHROPIC_、CLAUDE_、LOOM_、ICODE_ 前缀全量剥离 | Direct-Provider 模式下跳过 OAuth / 云厂商分支 | 与源码静态闭包一致 |

核心变化点：

1. **鉴权凭证移出环境变量**：`ModelConfig.apiKey` 不再写入 `ANTHROPIC_API_KEY` 环境变量，而是随 `thread/start` 经本地 `stdin` JSON-RPC 管道注入 Runtime 内存（[directProviderState.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/runtime/icode/src/cli/directProviderState.ts)），在 [client.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/runtime/icode/src/services/api/client.ts#L153-L162) 同时作为 `apiKey`（`X-Api-Key`）和 `authToken`（`Authorization: Bearer`）发送，避免凭证经 `/proc/<pid>/environ` 或子进程泄漏。
2. **全前缀剥离代替白名单中和**：[env.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/env.ts#L3-L58) 在构造子进程环境前按 `ANTHROPIC_`、`CLAUDE_`、`LOOM_`、`ICODE_` 前缀清理所有宿主继承变量，再显式写入受控配置，防止开发机个人 Claude Code 变量穿透。
3. **Runtime 二进制仍保留完整变量面**：因 `appServerDaemon` 与 `appServerTurnRunner` 的静态依赖闭包覆盖约 94% 的内核模块，`dist/runtime/linux-x64/loom-runtime` 与 `dist/runtime/darwin-arm64/loom-runtime` 内仍包含 287 个去重后的 Claude / Anthropic 变量字符串（其中绝大部分位于未激活的 Bedrock / Vertex / Foundry、OAuth / Bridge、Plugins 等路径）。

## 二、SDK 宿主设置端清单（src/env.ts）

[buildIsolatedRuntimeEnv](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/env.ts#L43-L115) 共显式操作 **27 个**变量（19 个 `CLAUDE_*` + 8 个 `ANTHROPIC_*`），其余所有同前缀宿主环境变量均已被前置循环过滤移除。

### 2.1 显式注入生效值（20 个）

| 环境变量 | 注入值或来源 | 定义位置 | 作用说明 |
|---|---|---|---|
| CLAUDE_CONFIG_DIR | options.configDir | src/env.ts:61 | 隔离运行时配置根，不读取用户个人目录 |
| CLAUDE_CODE_DISABLE_THINKING | "1" | src/env.ts:80 | 禁用内核默认开启的 adaptive thinking |
| CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS | "1" | src/env.ts:83 | 收敛实验性 beta 头与工具声明 |
| CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK | "1" | src/env.ts:84 | 禁止流式异常后隐式重发非流式请求 |
| CLAUDE_CODE_DISABLE_BACKGROUND_TASKS | "1" | src/env.ts:85 | 关闭 Bash run_in_background 与超时转后台 |
| CLAUDE_CODE_DISABLE_AUTO_MEMORY | "1" | src/env.ts:86 | 禁止自动记忆加载与旁路检索请求 |
| CLAUDE_CODE_DISABLE_CLAUDE_MDS | "1" | src/env.ts:87 | 禁止扫描 CLAUDE.md 与 .claude/rules |
| CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC | "1" | src/env.ts:88 | 关闭自动更新与非必要遥测流量 |
| CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST | "1" | src/env.ts:90 | 声明模型由宿主托管，阻止读取本地 settings 路由 |
| CLAUDE_CODE_MAX_RETRIES | "2" | src/env.ts:91 | 限制底层网络自动重试次数 |
| ANTHROPIC_BASE_URL | normalizeBaseUrl(model.baseUrl) | src/env.ts:95 | 传入不含 /v1/messages 的端点根地址 |
| ANTHROPIC_MODEL | model.model | src/env.ts:96 | 固定主循环模型标识 |
| ANTHROPIC_SMALL_FAST_MODEL | model.model | src/env.ts:97 | 将小/快旁路槽位统一固定到主模型 |
| ANTHROPIC_DEFAULT_OPUS_MODEL | model.model | src/env.ts:98 | 固定 Opus 档位别名防止回退默认 Claude 型号 |
| ANTHROPIC_DEFAULT_SONNET_MODEL | model.model | src/env.ts:99 | 固定 Sonnet 档位别名 |
| ANTHROPIC_DEFAULT_HAIKU_MODEL | model.model | src/env.ts:100 | 固定 Haiku 档位别名 |
| CLAUDE_CODE_SUBAGENT_MODEL | model.model | src/env.ts:101 | 固定子代理槽位型号 |
| CLAUDE_CODE_MAX_CONTEXT_TOKENS | String(model.maxContextTokens) | src/env.ts:102 | 覆盖内核默认 200,000 上下文上限 |
| CLAUDE_CODE_MAX_OUTPUT_TOKENS | String(model.maxOutputTokens) | src/env.ts:103 | 覆盖内核默认 32,000 输出上限 |
| CLAUDE_STREAM_IDLE_TIMEOUT_MS | String(model.requestTimeoutMs) | src/env.ts:107 | 控制 SSE 流空闲看门狗超时 |

（注：上表含 19 个常驻设置项及按需设置的 CLAUDE_STREAM_IDLE_TIMEOUT_MS 共 20 个，加上下节 7 个显式置空隔离项合计 27 个，其中 `CLAUDE_CODE_` 前缀共 17 个、其他 `CLAUDE_` 前缀 2 个、`ANTHROPIC_` 前缀 8 个。另有无前缀变量 `DISABLE_AUTOUPDATER`、`DISABLE_INTERLEAVED_THINKING`、`MAX_THINKING_TOKENS`、`API_TIMEOUT_MS` 同处设置，不计入 `CLAUDE_` / `ANTHROPIC_` 清单。）

### 2.2 显式置空隔离（7 个）

在全前缀剥离之后，`src/env.ts:71-77` 仍将以下 7 个键显式设为空串 `""`，防止下层默认回落或外部读取：

- `CLAUDE_CODE_USE_BEDROCK`
- `CLAUDE_CODE_USE_VERTEX`
- `CLAUDE_CODE_USE_FOUNDRY`
- `CLAUDE_CODE_OAUTH_TOKEN`
- `ANTHROPIC_AUTH_TOKEN`
- `ANTHROPIC_CUSTOM_HEADERS`
- `CLAUDE_CODE_EXTRA_BODY`

## 三、Runtime 实际活跃链路消费的变量

在 Direct-Provider 执行链路（`cli.tsx` -> `appServerDaemon.ts` -> `appServerTurnRunner.ts` -> `QueryEngine.ts` -> `claude.ts` / `client.ts` / `BashTool.tsx` / `context.ts` / `thinking.ts` / `betas.ts`）中，代码实际读取的 `process.env.*` 共 **41 个** `CLAUDE_*` / `ANTHROPIC_*` 变量：

### 3.1 实际生效消费（Direct-Provider 路径触发）

| 环境变量 | 读取位置 | 运行时行为 |
|---|---|---|
| CLAUDE_CONFIG_DIR | runtime/icode/src/utils/envUtils.ts:10, 13 | 决定运行期配置、临时诊断日志根目录 |
| CLAUDE_CODE_DISABLE_BACKGROUND_TASKS | runtime/icode/src/tools/BashTool/BashTool.tsx:229 | 模块顶层冻结，移除 run_in_background 字段 |
| CLAUDE_CODE_DISABLE_THINKING | runtime/icode/src/services/api/claude.ts:1789 | 关闭默认 adaptive thinking 注入 |
| CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING | runtime/icode/src/services/api/claude.ts:1799 | 自适应思考开关（已被前者短路覆盖） |
| CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS | runtime/icode/src/utils/betas.ts:227, 247 | 收敛 beta 头与工具声明字段 |
| CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK | runtime/icode/src/services/api/claude.ts:3033 | 阻止流中断后静默转非流式重试 |
| CLAUDE_CODE_MAX_CONTEXT_TOKENS | runtime/icode/src/utils/context.ts:60-61 | 决定压缩阈值与上下文窗口大小 |
| CLAUDE_CODE_MAX_OUTPUT_TOKENS | runtime/icode/src/services/api/claude.ts:4022、query.ts:1490 | 约束请求 max_tokens 上限 |
| CLAUDE_STREAM_IDLE_TIMEOUT_MS | runtime/icode/src/services/api/streamGuards.ts:142 | 流空闲超时阈值 |
| ANTHROPIC_MODEL / SMALL_FAST / DEFAULT_OPUS / SONNET / HAIKU | runtime/icode/src/utils/model/model.ts:38-134 | 模型解析与旁路回退型号 |
| ANTHROPIC_CUSTOM_HEADERS | runtime/icode/src/services/api/client.ts:142 | 已由 SDK 置空，不注入额外头 |
| ANTHROPIC_BETAS | runtime/icode/src/utils/betas.ts:378-380 | 附加 beta 列表（未设置时为空） |
| CLAUDE_CODE_EXTRA_BODY | runtime/icode/src/services/api/claude.ts:324 | 已由 SDK 置空且 direct-provider 跳过 session_id |
| CLAUDE_CODE_EXTRA_METADATA | runtime/icode/src/services/api/claude.ts:577 | 请求 metadata 扩展（已剥离） |
| CLAUDE_AGENT_SDK_CLIENT_APP / CONTAINER_ID / REMOTE_SESSION_ID / ADDITIONAL_PROTECTION | runtime/icode/src/services/api/client.ts:120-147 | 已被 SDK 前缀剥离，不随请求发出 |
| CLAUDE_CODE_DISABLE_1M_CONTEXT / LEGACY_MODEL_REMAP / EAGER_FLUSH / IS_COWORK / BASH_SANDBOX_SHOW_INDICATOR / BASH_MAINTAIN_PROJECT_WORKING_DIR / REMOTE / SIMPLE / ENTRYPOINT / ABLATION_BASELINE | 上述活跃内核文件各分支 | 受前缀剥离保护，全部处于默认未设置状态 |

### 3.2 Direct-Provider 分支已绕过的消费点

在 [client.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/runtime/icode/src/services/api/client.ts#L153-L176) 中，`isDirectProviderMode()` 直接返回精简 `Anthropic` 实例并跳过以下分支读取的变量：

- `ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN`
- `CLAUDE_CODE_USE_BEDROCK`、`CLAUDE_CODE_SKIP_BEDROCK_AUTH`、`ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION`
- `CLAUDE_CODE_USE_FOUNDRY`、`CLAUDE_CODE_SKIP_FOUNDRY_AUTH`、`ANTHROPIC_FOUNDRY_API_KEY`
- `CLAUDE_CODE_USE_VERTEX`、`CLAUDE_CODE_SKIP_VERTEX_AUTH`、`ANTHROPIC_VERTEX_PROJECT_ID`

## 四、其余源码闭包与编译二进制变量面

对 `runtime/icode/src` 与 `runtime/packages` 非测试代码做全量静态扫描，共检出 **317 个**去重变量（`CLAUDE_*` 282 个、`ANTHROPIC_*` 35 个），涵盖下列未在首版启用的产品面模块：

| 模块分类 | 典型变量示例 | 是否在首版运行 |
|---|---|---|
| 云厂商直连适配（Bedrock / Vertex / Foundry） | ANTHROPIC_BEDROCK_BASE_URL、ANTHROPIC_FOUNDRY_BASE_URL、ANTHROPIC_FOUNDRY_RESOURCE、ANTHROPIC_VERTEX_BASE_URL | 否（被 isDirectProviderMode 短路） |
| OAuth / 远程会话 / CCR Bridge | CLAUDE_AI_BASE_URL、CLAUDE_BRIDGE_BASE_URL、CLAUDE_BRIDGE_OAUTH_TOKEN、CLAUDE_TRUSTED_DEVICE_TOKEN、CLAUDE_SESSION_INGRESS_TOKEN_FILE、CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR | 否（未启用登录或远程会话） |
| 插件 / 技能 / 钩子 / 团队协作 | CLAUDE_PLUGIN_ROOT、CLAUDE_PLUGIN_DATA、CLAUDE_PLUGIN_OPTION_、CLAUDE_SKILL_DIR、CLAUDE_PROJECT_DIR、CLAUDE_ENV_FILE、CLAUDE_CODE_AGENT_SWARMS | 否（已关闭插件、技能与子代理） |
| Chrome 集成 / Tmux / REPL | CLAUDE_IN_CHROME_MCP_SERVER_NAME、CLAUDE_IN_CHROME_SKILL_HINT、CLAUDE_CODE_TMUX_SESSION、CLAUDE_REPL_MODE、CLAUDE_SOCKET_PREFIX | 否（未启用界面集成与浏览器 MCP） |
| 历史 Claude 模型预设表 | CLAUDE_3_5_HAIKU_CONFIG、CLAUDE_3_7_SONNET_CONFIG、CLAUDE_OPUS_4_6_CONFIG、CLAUDE_SONNET_4_6_CONFIG、CLAUDE_HAIKU_4_5_CONFIG | 否（ModelConfig 显式指定模型与上限） |
| 流式与内部实验开关 | CLAUDE_STREAM_EMPTY_MAX_RETRIES、CLAUDE_STREAM_GATEWAY_MAX_RETRIES、CLAUDE_STREAM_WATCHDOG_MAX_RETRIES、CLAUDE_STREAM_REPETITION_MAX_RETRIES、CLAUDE_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS、CLAUDE_ENABLE_STREAM_REPETITION_GUARD | 按需读取内部默认值 |

对编译后的单文件可执行产物执行 `strings` 去重统计（宿主机 `dist/runtime/darwin-arm64/loom-runtime` 与目标机 `dist/runtime/linux-x64/loom-runtime` 结果完全一致）：

- `CLAUDE_CODE_*`：**183 个**
- 其他 `CLAUDE_*`：**70 个**
- `ANTHROPIC_*`：**34 个**
- 合计：**287 个**去重环境变量名字符串

## 五、环境变量之外的 Claude 路径、协议与标识痕迹

1. **配置与锁文件路径约定（未启用或已旁路）**：
   - `runtime/packages/loom-config/src/globalConfigLock.ts:24` 保留 `LEGACY_LOCK_FILE_NAME = ".claude.json.lock"`。
   - `runtime/icode/src/` 中留有 `~/.claude/keybindings.json`（`keybindings/loadUserBindings.ts`）、`~/.claude/projects/`（`memdir/memdir.ts`）、`.claude/settings.json`（`setup.ts`）、`.claude/skills`（`skills/loadSkillsDir.ts`）与 `.claude/scheduled_tasks.json`（`bootstrap/state.ts`）引用；首版因 `CLAUDE_CONFIG_DIR` 隔离、禁用内置扩展及 `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` 与 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`，实际运行不会读取宿主用户 `~/.claude`。
   - 需要留意的残留写入面：在 [runtime.e2e.test.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/tests/integration/runtime.e2e.test.ts) 验证中确认，对话转录 `.jsonl`（`projects/`）已阻断，但 `sessionLogger` 仍会在 `options.configDir/logs/sessions/` 下按日期写入会话诊断 `.jsonl`。
2. **HTTP 协议头与消息模型**：
   - 直连 Anthropic 客户端在 [client.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/runtime/icode/src/services/api/client.ts) 经由 `@anthropic-ai/sdk` 自动携带 `anthropic-version` 等协议头；`x-loom-sessionid` 在 `direct-provider` 分支已移除；`anthropic-beta` 通过 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS=1` 收敛。
   - `runtime/packages/loom-config/src/networkDetailWriter.ts:68` 与 `runtime/icode/src/entrypoints/sdk/emitKernelTrace.ts:35-37` 保留 `anthropic-beta`、`anthropic-dangerous-direct-browser-access`、`anthropic-version` 的日志屏蔽规则。
3. **MCP 类型与工具生态遗留**：
   - `runtime/icode/src/cli/handlers/mcp.tsx:178`、`entrypoints/sdk/coreSchemas.ts:153` 等保留 `"claudeai-proxy"` MCP 传输枚举（首版不加载 MCP）。
   - 内置技能提示词文件（如 `skills/bundled/keybindings.ts`、`skills/bundled/updateConfig.ts`、`skills/bundled/skillify.ts`）中含 `~/.claude/` 说明文本，首版未注册内置技能，对模型不可见。
4. **SDK 对外公共层与 Electron 示例层**：
   - `src/`（含 [types.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/types.ts)、[index.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/index.ts)、[sessionOwner.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/sessionOwner.ts)）与 `examples/electron/` 中**零 `CLAUDE_*` 公开 API**；除 `ModelConfig.protocol = "anthropic-messages"` 协议标识与 `src/env.ts` 内部子进程隔离映射外，已不向接入方暴露 Claude Code 概念。
