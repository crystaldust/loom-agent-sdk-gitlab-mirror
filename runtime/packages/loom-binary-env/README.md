# @loom/binary-env

构造 spawn icode binary 时的 env 集合 —— **叶子包，零内部依赖**。

> 主项目 4 个 spawner（扩展 adapter / 扩展 debug / SDK transport / loom-cli repl）以及 IntelliJ / Visual Studio 宿主的同构实现都共享这一份契约。这是消除 cross-host env drift 的唯一抽象点。

## 构造环境

```ts
import { buildIcodeEnv, type BuildIcodeEnvInput, type IcodeEnv } from "@loom/binary-env"

const env = buildIcodeEnv({
  token: "...",                    // 必填，写入 ANTHROPIC_CUSTOM_HEADERS
  proxyUrl: "https://...",         // LBS 代理地址，写入 ANTHROPIC_BASE_URL + ICODE_PROXY_URL
  userId: "42",                    // 写入 ICODE_USER_ID + CLAUDE_CODE_EXTRA_BODY.user_id
  adeId: "7",                      // 写入 ICODE_ADE_ID + ANTHROPIC_API_KEY=`ade-7`
  sessionId: "abc",                // 可选，写入 ICODE_SESSION_ID
  adeName: "Senior Developer",     // 可选，写入 LOOM_ADE_NAME
  extraSkillDirs: ["/path/skills"],// 写入 LOOM_EXTRA_SKILL_DIRS（path.delimiter 拼接）
  reuseClaudeSkills: true,         // true → LOOM_EXTRA_USER_SKILL_DIRS=~/.claude/skills
  llmTunnelEndpoint: "wss://.../worker/api/acp/connect", // 模型推理必需
  workspaceId: "workspace-id",     // ACP session/new 必需
  enableStreamWatchdog: true,      // 见下方注意事项
  // streamIdleTimeoutMs 缺省别传：内核默认 330s（remote 120s）是 SSOT（streamGuards.ts），
  // 显式传值会盖掉用户 export 的 CLAUDE_STREAM_IDLE_TIMEOUT_MS 回滚逃生口
})

// 然后跟当前 process.env 合并后 spawn：
spawn(binaryPath, args, { env: { ...process.env, ...env } })
```

返回的 `IcodeEnv` 是 `Record<string, string>`，调用方负责合并到 `process.env`。

## 它写了什么 env

固定写入（不论入参）：
- `ANTHROPIC_API_KEY` = `ade-{adeId}` 或兜底 `icode-proxy`
- `CLAUDE_CONFIG_DIR` = `~/.loom`（**所有 spawn 必须用 ~/.loom，不能落到 ~/.claude**，见 root CLAUDE.md 插件隔离记忆）
- `LOOM_BASH_STREAM_OUTPUT=1`
- `CLAUDE_CODE_MAX_RETRIES=2`
- `LOOM_LLM_TUNNEL_REQUIRED=1`、`LOOM_LLM_TUNNEL_FALLBACK=0`、`LOOM_LLM_TUNNEL_DISABLE` 为空串，要求模型请求只使用 ACP
- `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` + `DISABLE_AUTOUPDATER=1`（关掉所有 phone-home，详见源码注释）

条件写入：
- 有 `token` → `ANTHROPIC_CUSTOM_HEADERS=Authorization: Bearer {token}`（**漏这一行就 401**，IntelliJ/VS 1.1.3 踩过）
- 有 `proxyUrl` → `ANTHROPIC_BASE_URL` + `ICODE_PROXY_URL`
- 有 `extraSkillDirs` → `LOOM_EXTRA_SKILL_DIRS`（Windows 用 `;`，POSIX 用 `:`，**禁止写死 `:`**，盘符冒号会被错切）
- `reuseClaudeSkills=true` → `LOOM_EXTRA_USER_SKILL_DIRS=~/.claude/skills`
- 有 `userId | adeId | sessionId` 任一 → 合并到 `CLAUDE_CODE_EXTRA_BODY` JSON
- `enableStreamWatchdog=true` → `CLAUDE_ENABLE_STREAM_WATCHDOG=1` + `CLAUDE_STREAM_IDLE_TIMEOUT_MS`；
  `=false` → `CLAUDE_ENABLE_STREAM_WATCHDOG=0`（显式关闭）

## enableStreamWatchdog 的选择

binary 自带一个内置 stream watchdog，监控 LLM streaming chunk idle（不是 stdout idle）。
2026-06-12 起内核 **default-on**（2026-07-28 起默认 330s = 服务端链条容忍度 300s + 30s，
remote 120s；SSOT 见 resources/icode streamGuards.ts），本字段语义：

| 传值 | 效果 |
|---|---|
| true | 注入 `=1`（兼容老版本 binary 的 opt-in；新 binary 下与不传等效）；idle 阈值缺省不注入 |
| false | 注入 `=0` 显式关闭（排障逃生口） |
| 不传 | 不注入，跟随内核默认（开） |

当前四宿主（VSCode SDK / loom-cli repl / IntelliJ / VS）均显式传 true。watchdog 触发后
先重发流式（预算 1）再回落非流式，不退出进程，不会让 host-side watchdog 收到 unexpected exit。

binary 内部消费见 `resources/icode/src/services/api/streamGuards.ts`。

## 谁在用

```
src/adapter/tabSessionAdapter.ts        ← 扩展主路径
src/plugins/service.ts                   ← 插件子进程
src/debug/dumpIcodeEnv.ts                ← `Loom: Dump CLI Env` 命令
packages/icode-sdk/src/transport/subprocess.ts
packages/loom-cli/src/repl.ts
```

IntelliJ / Visual Studio 宿主里**没有** import 它（无法跨语言），而是**手写复刻**一份等价实现。drift 风险靠下面的 parity 测试拦截。

## 不变式 / 自检

1. **零内部依赖** — `loomHomeDir()` 在 `buildIcodeEnv.ts` 顶部 inline 一行（4 行）复刻 `@loom/config/paths.ts` 的同名函数。这是有意的设计：让 binary-env 永远不会循环依赖任何 `@loom/*`。drift 自检：
   ```
   test/integration/binary-env-config-parity.test.ts
   ```

2. **跨宿主 parity** — 改任何字段必须同时改：
   - `test/integration/host-spawn-env-parity.test.ts`（仓内 enforce）
   - `test/visual-studio-contract/csharpCliStartup.test.ts`（C# 宿主契约）
   - IntelliJ 端 Kotlin process factory（人工同步）
   - Visual Studio 端 `LoomCliProcessStartInfoFactory.ApplyEnvironment`（人工同步）

   忘了任何一处，gitlab CI 的 host-spawn-env-parity 测试会红。

3. **不要在这里读 `process.env`** — `buildIcodeEnv` 是纯函数，所有上下文从入参来。调用方负责把它和 `process.env` 合并。

## 测试

```bash
npm run test --prefix packages/loom-binary-env
```

主项目层面的跨宿主 parity 测试在 `test/integration/`，跑 `npm test` 时一起执行。
