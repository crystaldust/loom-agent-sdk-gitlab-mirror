# Loom Agent SDK 多账户会话隔离（userId）设计说明

- 日期：2026-11-18
- 状态：已实现（已通过审校修复与本机全量单测、Runtime Bun 测试、真实二进制 E2E 及交付构建验证）
- 前置基线：[SDK 会话日志与恢复设计说明](2026-11-18-sdk-session-journal-design.md)

## 1. 目标与边界

为 Loom Agent SDK 增加可选的 `userId` 参数，在宿主客户端切换登录账号或并发托管多账户时，对持久化会话、消息历史、会话锁、运行态产物目录与恢复状态做严格账户级隔离。

非目标与保持不变项：

1. 不传 `userId`（`undefined`）时行为与目录布局 100% 保持向后兼容，继续使用默认无账户命名空间。
2. 通用 SDK 运行时配置（`~/.loom/agent-sdk/runtime/`）保持全局共享，不按账户拆分。
3. 不引入全局可变单例（如全局 `init({ userId })` 状态），支持同一进程内同时运行多个不同 `userId` 会话。
4. 不将原始 `userId`（例如邮箱、用户名）明文落盘为目录名或写入日志/环境变量；内部统一映射为定长 64 位小写十六进制 SHA-256 摘要 `accountKey`。

## 2. 公开 API 设计

在以下 5 个 SDK 入口增加可选 `userId?: string` 参数：

| 入口 | 参数变更 | 行为说明 |
|---|---|---|
| createAgentSession(options) | SessionOptions 增加可选 userId 字段 | 未传走默认无账户空间；传入则把会话创建与恢复隔离到对应 accountKey 空间 |
| listSessions(options?) | 增加可选 userId 字段 | 仅枚举对应空间内的会话；默认空间跳过 users 目录，互不可见 |
| getSessionMessages(options) | 增加可选 userId 字段 | 仅在对应空间内查找并分页读取该会话的持久化 turn 历史 |
| hasPersistedSession(options) | 增加可选 userId 字段 | 仅判断对应空间内是否存在该会话 |
| deletePersistedSession(options) | 增加可选 userId 字段 | 仅删除对应空间内的会话日志、锁文件、artifacts 与 tmp 残留 |

`userId` 校验规则（fail-closed）：

- 允许不传（`undefined`）。
- 一旦传入（含显式传 `null`、空字符串或非字符串）：必须是 `typeof userId === 'string'`、合法 Unicode 标量序列（拒绝孤立 UTF-16 代理项）、`.trim().length > 0`、不包含 C0/DEL/C1 控制字符或零宽/BOM/双向控制字符（`\u0000`–`\u001f`、`\u007f`–`\u009f`、`\u200b`、`\u2060`、`\ufeff`、`\u202a`–`\u202e`、`\u2066`–`\u2069`），且 UTF-8 字节长度不超过 1024。
- 任一条件不满足直接抛出 `AgentSdkError('invalid_config', ...)`，不会悄然降级为默认无账户空间。
- 保留精确 UTF-8 字节与大小写，不做自动 `trim()` 或 NFC/NFD 归一化：`'Alice'` 与 `'alice'` 映射到不同 `accountKey`。

## 3. 存储布局与并发隔离

`computeAccountKey(userId)`: `sha256(userId)`，输出 64 位小写 hex 字符串。

| 存储项 | 未传 userId（默认空间） | 传入 userId（accountKey） | 说明 |
|---|---|---|---|
| 会话日志 | ~/.loom/projects/agent-sdk/projectKey/sessionId.jsonl | ~/.loom/projects/agent-sdk/users/accountKey/projectKey/sessionId.jsonl | 按 accountKey 隔离 |
| 会话锁 | ~/.loom/agent-sdk/locks/sessionId.lock | ~/.loom/agent-sdk/users/accountKey/locks/sessionId.lock | 锁互不冲突 |
| 持久化产物 | ~/.loom/agent-sdk/artifacts/sessionId/ | ~/.loom/agent-sdk/users/accountKey/artifacts/sessionId/ | 跨账户独立 |
| 运行时临时目录 | ~/.loom/agent-sdk/tmp/thread-sessionId.artifacts/ | ~/.loom/agent-sdk/users/accountKey/tmp/thread-sessionId.artifacts/ | 跨账户独立 |
| 通用运行时配置 | ~/.loom/agent-sdk/runtime/ | ~/.loom/agent-sdk/runtime/ | 全局共享不变 |

关键约束：

1. **进程内租约键**：`SessionOwner` 的进程内租约键由 `(realHomeDir, sessionId)` 升级为 `(realHomeDir, accountKey ?? '', sessionId)`，使 Alice 与 Bob 使用相同 `sessionId` 并发调用 `createAgentSession` 时互不触发 `session_busy`；`persistence: 'disabled'` 模式下默认使用 `tmp/thread-<sessionId>.artifacts`，若同进程同账户同 `sessionId` 已有活跃 `disabled` 实例则分配带实例后缀的独立临时目录，避免跨实例互读临时产物。
2. **默认空间扫描边界**：当未传 `userId` 时，共享枚举器 `enumerateSdkProjectDirs`（供 `listSessions`、`locateUniqueJournalCandidate`、`deletePersistedSessionState` 复用）与 Runtime 侧 `scanSessionTmpFiles` / `deletePersistedSessionUnderLock` 对 `~/.loom/projects/agent-sdk/users` 先做 `lstat` 校验（符号链接或非常规目录均按 `session_recovery_failed` fail-closed），确认为正常目录后跳过不进入扫描 `users/` 子目录。
3. **旧版清理器与共享运行目录安全**：Runtime `cleanupOldSessionFiles` 仅扫描 `projects/<dir>/*.jsonl` 一级子目录，不会误删 `projects/agent-sdk/users/<accountKey>/<projectKey>/<sessionId>.jsonl`；`LOOM_DIRECT_PROVIDER=1` 模式下禁用向共享 `LOOM_CONFIG_DIR/logs/sessions` 写入 HTTP/trace 日志，并剥离 `DEBUG`/`DEBUG_SDK`、固定注入 `LOOM_LOG_CAPTURE_PAYLOAD='off'`，避免敏感正文落盘或同 `sessionId` 跨账户混写共享 `runtime/`。
4. **游标绑定**：`listSessions` 的分页 cursor 载荷增加 `accountKey?: string` 字段；解码时必须与本次调用的 `accountKey` 完全一致，跨账户或跨默认空间复用 cursor 时以 `invalid_config` 拒绝。`getSessionMessages` 游标已绑定 `logId`，天然跨账户隔离。

## 4. Journal 头、环境变量、RPC 与保护边界

1. **Journal 首行绑定**：`SessionCreatedRecordSchema` 新增可选字段 `accountKey?: string`（64 位小写 hex，`.strict()` 保持不变）。创建账户隔离会话时写入 `accountKey`；打开与读取恢复时在截断尾行和创建 `artifactsDir` 之前先校验 `header.accountKey === expectedAccountKey`（默认空间要求 `header.accountKey === undefined`，scoped 空间要求严格相等），不匹配以 `session_recovery_failed` fail-closed。
2. **子进程环境透传**：`buildSanitizedBaseEnv` / `buildIsolatedRuntimeEnv` / `buildMaintenanceRuntimeEnv` 在 `accountKey` 存在时注入 `LOOM_AGENT_SDK_ACCOUNT_KEY=<accountKey>`（仍剥离外部继承的其它 `LOOM_*` 与 `DEBUG` / `DEBUG_SDK` 变量并固定注入 `LOOM_LOG_CAPTURE_PAYLOAD=off`）；未传 `userId` 时不注入。
3. **App-Server RPC 契约**：`ThreadStartParamsSchema` 与 `SessionDeleteParamsSchema`（SDK 侧与 `loom-host-protocol` 侧同步）新增可选 `accountKey`（64 位 hex）。Runtime `directProviderRpc` 对持久化及非持久化分支均校验 `params.accountKey === envAccountKey`、`sessionId` / `threadId` 合法性、`LOOM_AGENT_SDK_HOME` 与 `artifactsDir` 归属（`disablePersistence: true` 时强制 `artifactsDir` 落在对应账户 `tmpDir` 内）；`sessionJournal.ts`、`appServerDaemon.ts`、`appServerTurnRunner.ts` 统一消费 `SdkStoragePaths` 分段与 `accountKey`。
4. **模型工具与行业资料保护边界**：`directProviderState.ts` 中 `getProtectedSdkRoots()` 与 `getProtectedSdkGlobExclusions()` 始终保护公共根路径 `~/.loom/projects/agent-sdk` 与 `~/.loom/agent-sdk`（`baseSdkProjectsDir` 与 `baseSdkStateDir`）；工具 `validateInput()` 前置调用 `checkDirectProviderToolInputPath` 拦截存在性与内容探测侧信道，`scanAndPrepareDomainKnowledge` 在枚举及读取入口文档前过滤命中 `isProtectedSdkPath` 的受保护目录与符号链接，确保任意账户均无法读取或泄漏默认空间及其它账户信息。

## 5. 实施与验收标准

实施切片：

1. SDK 公共类型、导出函数与 `internalDeps` 存储路径模型、`journalSchema`、`protocol/v1` 及 `loom-host-protocol`。
2. SDK `env.ts`、`journalFiles.ts`、`sessionStore.ts`、`appServerClient.ts`、`sessionOwner.ts`。
3. Runtime `directProviderRpc.ts`、`directProviderState.ts`、`sessionJournal.ts`、`appServerDaemon.ts`、`appServerTurnRunner.ts`。
4. Electron 示例主进程/预加载层可选 `userId` 透传与技术文档同步。
5. 单元测试、Runtime Bun 测试、E2E 集成测试与交付构建/Smoke 验证。

验收命令：

- `npm run typecheck`
- `npm test`（含新增多账户隔离、游标绑定、租约隔离、非法 `userId` fail-closed 与跨账户保护边界测试）
- `cd runtime && bun test src/cli/sessionJournal.test.ts` 等受影响 Runtime Bun 测试套件
- `npm run pack:delivery`（确认 tarball 与同步文档校验通过）
- `examples/electron` 依赖检查（`npm ci --dry-run`）与 Electron smoke 验证
