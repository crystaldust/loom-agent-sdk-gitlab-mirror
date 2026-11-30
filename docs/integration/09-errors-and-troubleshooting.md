# 09. 错误码参考、诊断与排错指南

本章按职责域分表说明 `@loom/agent-sdk` 的全部 22 个公开错误码、可重试判定辅助函数 `isRetryableErrorCode`、同步异常与运行终态双通道、脱敏规范及常见故障排查流程。

## 1. 错误传播双通道

1. **调用拒绝**：入参校验、会话启动、续聊首页读取、托管器切换、历史操作、技能枚举及轮次准入失败通过 Promise 拒绝报告。回收失败时，`dispose()` 也会拒绝（并保留 `lifecycle: 'closing'` 与 `SessionState.error`），支持再次重试。`AgentSdkError` 实例同步暴露只读 `retryable: boolean` 属性。
2. **轮次结果**：接纳后，模型鉴权、限流、上下文超限、内容安全拦截、输出长度超限、重复输出守卫、断流、资料/技能加载失败、提交校验失败和 Runtime 崩溃等通过 `run.completed` 的 `result` 报告（不再以假助手消息 `message.completed` 污染对话正文与持久化历史）。`run()` 返回同一个轮次结果，按 `status` 和 `error` 判断。不可继续的故障还会发出 `session.state(unavailable)` 并将根因保留在 `SessionState.error`。

控制 RPC 与轮次握手超时继续使用 `model_timeout` 错误码。直接抛出的 `AgentSdkError.timeout` 可提供 `phase`、`elapsedMs` 和 `budgetMs`，用于区分 Runtime 初始化、恢复和轮次准入。恢复前先核对是否已有成功提交的结果。发起取消后的确认结果以 `confirmed` 为准。

```ts
import {
  AgentSdkError,
  isRetryableErrorCode,
  type AgentErrorCode,
  type RunResult,
} from '@loom/agent-sdk'

// 参考分流策略：可直接用 isRetryableErrorCode(code) 快速判定可退避重试类别
export function classifyErrorAction(
  errOrCode: unknown,
): 'fix_input_or_config' | 'retry_later' | 'recreate_session' | 'wait_or_dispose' | 'check_run_state' {
  const code: AgentErrorCode | undefined =
    errOrCode instanceof AgentSdkError
      ? errOrCode.code
      : typeof errOrCode === 'string'
        ? (errOrCode as AgentErrorCode)
        : typeof errOrCode === 'object' &&
            errOrCode !== null &&
            'code' in errOrCode &&
            typeof (errOrCode as { code?: unknown }).code === 'string'
          ? ((errOrCode as { code: AgentErrorCode }).code)
          : undefined

  if (errOrCode instanceof AgentSdkError && errOrCode.timeout) return 'check_run_state'
  if (code && isRetryableErrorCode(code)) {
    return 'retry_later'
  }

  switch (code) {
    case 'invalid_config':
    case 'model_auth_error':
    case 'model_request_error':
    case 'context_length_exceeded':
    case 'content_filtered':
    case 'max_output_tokens_exceeded':
    case 'domain_knowledge_unavailable':
    case 'skills_unavailable':
    case 'invalid_result_submission':
    case 'session_not_found':
    case 'session_recovery_failed':
      return 'fix_input_or_config'
    case 'session_busy':
      return 'wait_or_dispose'
    case 'session_persistence_failed':
    case 'protocol_mismatch':
    case 'runtime_crashed':
    case 'session_closed':
    case 'runtime_unavailable':
      return 'recreate_session'
    case 'tool_execution_error':
    default:
      return 'check_run_state'
  }
}

export function extractRunFailure(result: RunResult): string | null {
  if (result.status === 'completed' || result.status === 'cancelled') return null
  return result.error ? `[${result.error.code}] ${result.error.message}` : `Run ended with ${result.status}`
}
```

## 2. 全部 22 个 `AgentErrorCode` 分组参考

> **可重试错误速览**：`isRetryableErrorCode(code)`（及 `AgentSdkError.retryable`）仅对以下 **4 个错误码**返回 `true`，其余 18 个均返回 `false`：`model_rate_limited`、`model_timeout`、`stream_interrupted`、`stream_repetition_detected`。

### 2.1 配置与入参校验

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| invalid_config | Promise reject（createAgentSession、resumeAgentSession、托管器、listSkills、历史读写删、send、run、respond）或同步抛出（subscribe） | 详见下方 4 类参数校验清单（会话与模型配置、历史分页与游标、运行输入与技能触发、订阅与交互回填） | 若已创建则保持 ready | 按错误消息核对路径、配置字段、技能参数、userId 或游标后重试 |

`invalid_config` 常见触发细项：
- **会话与模型配置**：缺少 `onEvent`；`workspaceRoot` 不存在或不可读；`outputDir` 不可写或为符号链接；`domainKnowledgeDir` 为空串/空白；`skillsDirs` 非数组/空数组/超 16 项/含空项或 `listSkills` 入参非法；`instructions` 非字符串；`permissionMode` 非法；`ModelConfig` 缺字段/含多余字段或 `baseUrl` 带 `/v1/messages`、凭证、query 或 fragment；`disabled` 模式下 `~/.loom` 路径异常。
- **会话标识与历史分页**：`sessionId` / `userId` 格式不合规或 `resume_only` 缺 `sessionId`；`limit`（1–100）/ `limitTurns`（1–50）/ `historyLimitTurns`（1–50）越界；游标格式非法、跨账户复用或 `logId` 失效。
- **运行输入与信号**：空文本；未配 `skillsDirs` 却传 `input.skill`、技能名非法或 `args` 超 16 KiB；`run(input, { signal })` 的 `signal` 非合法 `AbortSignal`。
- **订阅与交互**：`subscribe(listener)` 传入非函数；`respond()` 的 `interactionId`、`kind`、`decision` 或提问 `answers` 非法/重复键。

### 2.2 Runtime 启动、协议与崩溃

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| runtime_unavailable | Promise reject（createAgentSession、resumeAgentSession、托管器、有存档待删时的 deletePersistedSession）、SessionState.error 与 diagnostic（注：dispose 回收失败会在状态与诊断记本码，其 Promise 本身 reject 底层回收 Error） | 未配置 external 或 asarUnpack 导致找不到平台二进制；无 0755 可执行权限；noexec 分区或系统 ELF 验签策略拦截；glibc 过低；启动握手失败；dispose() 回收子进程树失败 | 未创建成功、删除失败，或停留在 closing 态可重试 dispose() | 核对打包配置、权限、挂载与系统兼容策略；回收失败时可重试 dispose() |
| protocol_mismatch | Promise reject（createAgentSession、resumeAgentSession、托管器、deletePersistedSession、send、run、respond）或 run.completed / session.state | SDK 与 Runtime 版本不匹配或缺少所需能力声明（如配置 skillsDirs 时缺少 sdk-skills-v1）；Runtime 返回完整换行 JSON 畸形/schema 非法或帧 ID 错配；拒绝合法回填（崩溃截断的未换行尾片会丢弃而非报本码） | 握手/帧错误变为 unavailable；仅 respond() 返回 ok=false 拒绝时保持 ready | 避免混用不同版本二进制；变为 unavailable 时调用 dispose() 后重建 |
| runtime_crashed | Promise reject（createAgentSession、resumeAgentSession、托管器、deletePersistedSession、send、run、respond）或 run.completed / session.state | Runtime 子进程意外退出、stdout 提前关闭或本地管道故障 | unavailable | 保存脱敏诊断，调用 dispose() 清理后重建新会话 |

### 2.3 会话持久化、并发锁与恢复

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| session_busy | Promise reject（send、run、创建、续聊、托管器切换、删除） | 已有在途轮次或会话切换，或同账户同会话的持久化锁尚未释放 | 既有会话保持原状态 | 等待轮次或切换完成，需主动中断时显式关闭 |
| session_closed | Promise reject（send、run、托管器）或轮次结果（注：正常关闭态下调 respond 会 resolve 为 ResponseReceipt，仅极窄传输竞态可能 reject 本码） | 会话或托管器处于 closing / closed 状态，或回收时中断已接纳的轮次 | closing 或 closed（不可再发起新轮次） | 等待关闭完成后按需创建新会话或托管器 |
| session_not_found | Promise reject（resume_only、resumeAgentSession、getSessionMessages） | 对应账户下找不到指定会话的历史文件 | 打开或读取失败 | 核对 userId，刷新列表改选历史，或创建新会话 |
| session_recovery_failed | Promise reject（创建、续聊、历史读写删） | 目录链异常、同会话 ID 重复、日志归属或 logId 失配、残留产物、日志或检查点受损 | 读取失败或会话启动失败 | 核对归属及日志，确认无需保留时再清理坏档 |
| session_persistence_failed | Promise reject（send、run）、session.persistence、RunResult.persistenceError 与 diagnostic | 日志写入或 fsync 失败（磁盘满、只读挂载、权限变更） | 当前会话保持 ready 但 SessionState.persistence.locked 为 true，阻断后续轮次 | 排查磁盘或权限，关闭后再恢复会话 |

### 2.4 模型网关、上下文限制与流传输

下表所有错误码除 `run.completed` 外，在自动压缩失败场景亦可能出现在 `context.compaction(phase='failed').error` 中；命中可重试错误退避时同步出现在 `model.retry` 与 `diagnostic` 中。

| 错误码 | 可重试 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|---|
| model_auth_error | 否 | run.completed / diagnostic / context.compaction | 远端模型返回 HTTP 401 或鉴权失败，SDK 使用固定凭证时只请求一次 | 保持 ready | 提示核对 apiKey、端点权限与余额 |
| model_rate_limited | 是 | run.completed / model.retry / diagnostic / context.compaction | 模型网关返回 HTTP 429 限流 | 保持 ready | 展示退避提示（model.retry 会在自动重试时提前发出） |
| model_timeout | 是 | run.completed / model.retry / diagnostic / context.compaction / 控制 RPC reject（创建、续聊、托管器、删除、respond） | 模型首字节或 SSE 空闲超时；或内部初始化/删除/交互回填控制 RPC 超时（cancel 超时收敛为 confirmed=false，不抛本码） | 通常保持 ready | 核对网络连通性与 requestTimeoutMs；确认上一轮终态后再重发 |
| model_request_error | 否 | run.completed / model.retry / diagnostic / context.compaction | HTTP 400 或 5xx（如 maxOutputTokens 超出服务端上限、model 名称无效、服务端 overloaded） | 保持 ready | 核对 model 与预算参数后重试 |
| context_length_exceeded | 否 | run.completed / context.compaction | 上下文触发本地 blocking limit 或远端返回 prompt is too long / HTTP 413 | 保持 ready | 提示上下文已达上限，引导精简输入或新建会话（绝不误报为崩溃） |
| content_filtered | 否 | run.completed | 模型或网关内容安全拦截（stop_reason 为 refusal 或 content_filter） | 保持 ready | 提示内容被安全策略拦截，引导修改请求内容 |
| max_output_tokens_exceeded | 否 | run.completed | 单轮输出触及 maxOutputTokens 且自动续写恢复次数耗尽 | 保持 ready | 提示拆分任务或适当调大 maxOutputTokens |
| stream_repetition_detected | 是 | run.completed | 流式输出命中重复死循环守卫且重发预算耗尽 | 保持 ready | 提示模型输出异常循环，引导重试或调整提示词 |
| stream_interrupted | 是 | run.completed / model.retry / diagnostic / context.compaction | SSE 连接未收到 message_stop 即被关闭（EOF）、premature close、ECONNRESET，或模型返回空正文且自动恢复后仍为空（SSE 空闲超时归入 model_timeout） | 保持 ready | 告知用户回复不完整；重试前检查已执行工具副作用 |

### 2.5 工具执行、行业资料、本地技能与结果提交

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| domain_knowledge_unavailable | Promise reject（createAgentSession、resumeAgentSession、托管器）或 run.completed | 非空 domainKnowledgeDir 不存在、非目录、不可读或含 Win32 非法链接；运行中目录或入口文档失效/逃逸 | 创建时失败；运行中单轮失败 | 检查行业资料路径、权限及入口 Markdown 是否损坏 |
| skills_unavailable | Promise reject（createAgentSession、resumeAgentSession、托管器、listSkills）或 run.completed | skillsDirs 中存在不存在、非目录、不可读、含 Win32 非法链接或指向受保护 ~/.loom SDK 目录内部的路径；运行中目录失效或 realpath 漂移；显式触发的技能不存在、SKILL.md 为符号链接/逃逸或 YAML frontmatter 未闭合 | 创建/枚举失败；运行中单轮失败 | 核对 skillsDirs 物理目录、权限、~/.loom 隔离及目标 SKILL.md 格式后重试 |
| tool_execution_error | run.completed | 非模型/网络类的任务级工具故障（如缺少同级 rg 二进制导致 Grep / Glob 无法检索） | 保持 ready | 检查 Runtime 同级 rg 完整性与权限 |
| invalid_result_submission | run.completed | 本轮调用 submit_result 校验失败且直至结束未被有效提交覆写（且未先发生取消或致命错） | 保持 ready | 根据 error.message 核对文件存在性与路径位置后重试 |

## 3. 错误脱敏与诊断日志规范

SDK 内部自动对错误字符串与结构化 `details` 执行脱敏过滤（不对外导出脱敏工具函数），覆盖全部错误消息、`diagnostic.details`（含 Runtime 意外崩溃时附带的最多末尾 `4096` 字符 `stderrTail`）以及内部最多保留最后 `8192` 字符的 `stderr` 缓冲（将明文 `apiKey`、`sk-...`、`Bearer ...`、`x-api-key` 键值与敏感凭证键名替换为 `[REDACTED]`，并保留 token 计数字段、序列化 `Error` 且阻断循环引用）。宿主自己落盘日志时禁止序列化整个 `SessionOptions` 或 `ModelConfig`，仅保留 `baseUrl`、`model`、`error.code` 与 `error.message`，并订阅 `model.retry` 与 `diagnostic` 事件辅助定位限流退避和进程崩溃根因。

## 4. 常见故障排查手册

Docker 的容器架构、绑定挂载、宿主代理和 ROS 日志问题见 [12 Docker 首次接入核对与排障](12-docker-workspaces.md#6-首次接入核对与排障)。

### 快速索引

| 报错现象或错误码 | 跳转条目 |
|---|---|
| runtime_unavailable（提示 ASAR / EACCES / 动态库） | Q1（ASAR）、Q2（rg）、Q3（Linux 挂载与安全策略） |
| invalid_config / 404 / HTTP 400 / 断流 / 代理不通 | Q4（baseUrl）、Q5（模型参数）、Q6（SSE 中断）、Q7（代理/CA） |
| Windows 路径拒绝 | Q8（Windows 本地路径守卫） |
| session_busy / session_not_found / session_recovery_failed / session_persistence_failed | Q9（锁冲突）、Q10（userId 不匹配）、Q11（存档损坏清理与写锁恢复） |
| domain_knowledge_unavailable / skills_unavailable | Q12（行业资料与本地技能目录/格式/ASAR 排查） |

### Q1：打包进 Electron 后报错 `runtime_unavailable`（提示 binary inside app.asar）
- 核对 bundler 已设置 `external: ['@loom/agent-sdk']`；`electron-builder` 已配置 `"asarUnpack": ["node_modules/@loom/agent-sdk/bin/**"]`；解包目录中对应平台二进制权限为 `0755`。

### Q2：对话正常，但 `Grep` / `Glob` 检索报 `Runtime ripgrep is missing or not executable`
- 检查 `rg`（Windows 下 `rg.exe`）是否与 `loom-runtime` 位于同一物理目录且保留 `0755` 权限，避免只拷走了单个 `loom-runtime`。

### Q3：Linux 目标机报 `EACCES`、`ENOENT` 或无法启动
- 检查所在挂载分区是否带 `noexec`（`mount | grep noexec`）、目标系统 ELF 验签策略（如安全拦截审计日志），以及直接在目标机运行 `ldd ./loom-runtime` 和 `./loom-runtime` 验证动态库是否完备（正常应输出只支持 SDK app-server 模式并退出码 1）。

### Q4：`baseUrl` 报 `invalid_config` 或网关返回 404
- 确保填写 API 根路径（如 `https://api.deepseek.com/anthropic`），不要自己拼接 `/v1/messages` 或 query 参数。

### Q5：模型返回 HTTP 400 或 HTTP 5xx（`model_request_error`）
- 检查 `maxOutputTokens` 是否超过网关单次输出上限（如 `8192`）或 `model` 名称拼写是否正确；5xx / `overloaded_error` 确认上游恢复后重试。

### Q6：流式输出半途断开并报错 `stream_interrupted`
- 检查中间 Nginx/网关是否开启了缓冲或 `proxy_read_timeout` 过短（需关闭 proxy buffering），并适当增大 `model.requestTimeoutMs`。
- 已收到增量再遇到断流时，SDK 保留已交付的部分输出，会话仍可接收下一轮输入。检查已执行的工具操作后再决定是否重新发起请求。

### Q7：宿主已配 `HTTPS_PROXY` 或自签证书环境变量，Runtime 仍不通网络
- 出于隔离安全，SDK 会剔除宿主代理与 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` 变量。企业内网代理或私有 CA 须将根证书安装到系统信任库或走系统级透明网关并在目标环境实测。

### Q8：Windows 报错拒绝访问路径
- Windows 下硬拦截 UNC（`\\server\share`）、设备命名空间（`\\?\`、`\\.\`）、冒号备用流、尾部点/空格（含 `...` 段）、DOS 保留名与任何 symlink/junction。`8.3` 短路径（`~1`）的审批规则见[路径安全与受保护文件明细](06-tools-and-permissions.md#3-路径安全与受保护文件明细)。请保证工作区与系统账户 `.loom` 目录均位于真实本地盘符（如 `D:\projects\my-app`）。

### Q9：新建/恢复/删除历史会话时触发 `session_busy`
- **原因**：同一账户下的同一个 `sessionId` 同时只允许一个持久化进程持有 OS 排他锁；正在关闭收尾或删除操作期间再次打开/删除同一会话也会报 `session_busy`。
- **解决**：托管器会关闭空闲旧会话。若有在途轮次，等待其结束，或由用户确认后用 `closeSession()` 关闭再切换或删档。直接管理会话时等待 `dispose()` 确认回收。

### Q10：磁盘明明聊过天，`listSessions()` 为空或 `resume_only` 报 `session_not_found`
- **原因**：最常见为创建时与恢复时传入的 `userId` 不一致（包含前后空格、大小写不同，因为 SDK 按精确 UTF-8 字节区分账户；或建档时传了 `userId` 而查询时未传）。也可能是当时开启了 `persistence: 'disabled'` 未落盘。
- **解决**：统一由登录态服务提供规范化的精确 `userId` 字符串并在 `createAgentSession` 与历史查询接口间透传同一个值；注意不能把账户 A 的 `nextCursor` 传给账户 B（会报 `invalid_config`）。

### Q11：单条会话打开报 `session_recovery_failed` 或运行中途报 `session_persistence_failed`
- **处理 `session_recovery_failed`**：若确认某个局部损坏日志或崩溃遗留残留不需要保留（SDK 绝不私自覆写破坏原文件），在对应 `userId` 下显式调用 `await deletePersistedSession({ sessionId, userId })` 清理坏档与产物目录即可恢复；若是 `~/.loom` 目录被误设为符号链接导致整树失败，需先恢复普通本地目录。
- **处理 `session_persistence_failed`**：发生磁盘写满或只读挂载后当前会话会进入只读锁定（拒收后续 `send()`），请提示用户腾出磁盘空间或修复目录权限，调用 `await session.dispose()` 后再用同一 `sessionId` 重新打开即可从最近一次已提交检查点继续。

### Q12：启动或运行报 `domain_knowledge_unavailable` / `skills_unavailable`
- **Electron 打包路径误入 `app.asar`**：内置的 `domainKnowledgeDir` 与 `skillsDirs` 必须位于真实物理文件系统（原生 `statSync` / `realpathSync` / `O_NOFOLLOW` 无法读取 ASAR 虚拟文件）；打包内置目录时应通过 `electron-builder` 的 `extraResources` 释放到 `process.resourcesPath` 物理路径。
- **位于受保护 `~/.loom` 目录内部**：`skillsDirs` 不允许指向或位于 `~/.loom/agent-sdk` 与 `~/.loom/projects/agent-sdk` 内部（指向其父目录虽不报配置错，但扫描与读取时会自动跳过受保护子树）；请将技能目录放在独立应用资源目录或业务目录。
- **技能未发现或显式触发失败**：先用 `await listSkills({ skillsDirs })` 检查 `skills` 与 `warnings`——常见原因包括目录结构未按 `<dir>/<skill-name>/SKILL.md` 组织、技能名不匹配 `/^[a-z0-9][a-z0-9._-]{0,63}$/`、`SKILL.md` 自身是符号链接、frontmatter 缺少非空 `description` 且正文无可用说明行，或 YAML frontmatter 起始 `---` 未闭合。

---

上一章：[08. 本机行业资料目录集成](08-domain-knowledge.md) | 下一章：[10. Electron IPC 接线与目标环境验收](10-electron-ipc-and-deployment.md)
