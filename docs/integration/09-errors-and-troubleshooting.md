# 09. 错误码参考、诊断与排错指南

本章按职责域分表说明 `@loom/agent-sdk` 的全部 17 个公开错误码、同步异常与运行终态双通道、脱敏规范及常见故障排查流程。

## 1. 错误传播双通道

1. **Promise / RPC 拒绝通道 (`AgentSdkError`)**：发生在调用入参校验、`createAgentSession()` 建档/启动、4 个会话管理接口（`listSessions` / `getSessionMessages` / `hasPersistedSession` / `deletePersistedSession`）、`send()` / `respond()` / `dispose()` 边界（注意 `cancel()` 在正常与超时/吞错场景均收敛返回 `{ confirmed: boolean }`）。
2. **异步运行终态与状态事件通道 (`run.completed` / `session.state` / `diagnostic`)**：`session.send()` 接纳并 resolve `{ runId }` 后，运行期内出现的行业资料故障、模型鉴权/限流/超时/断流、提交校验失败、协议畸形或子进程崩溃，一律通过 `run.completed`（`result.error`）报告；不可继续的故障同时伴随 `session.state` (`unavailable`)。

```ts
import { AgentSdkError, type AgentErrorCode, type RunResult } from '@loom/agent-sdk'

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

  switch (code) {
    case 'invalid_config':
    case 'model_auth_error':
    case 'model_request_error':
    case 'domain_knowledge_unavailable':
    case 'invalid_result_submission':
    case 'session_not_found':
    case 'session_recovery_failed':
      return 'fix_input_or_config'
    case 'model_rate_limited':
    case 'model_timeout':
    case 'stream_interrupted':
      return 'retry_later'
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

## 2. 全部 17 个 `AgentErrorCode` 分组参考

### 2.1 配置与入参校验

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| invalid_config | Promise reject（createAgentSession、历史读写删、send、respond） | 缺少回调；workspaceRoot 不存在或不可读；outputDir 不可写或为符号链接；domainKnowledgeDir 为空串/空白；instructions 非字符串；permissionMode 非 default/bypassPermissions；sessionId/userId 不合规；limit（1-100）/limitTurns（1-50）越界或游标跨账户/logId 失效；ModelConfig 缺失或含多余字段；baseUrl 带 /v1/messages 或凭证；空文本 send；respond 参数不合法；disabled 模式下 ~/.loom 路径异常 | 若已创建则保持 ready | 提示核对路径、配置字段、userId 或游标后重试 |

### 2.2 Runtime 启动、协议与崩溃

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| runtime_unavailable | Promise reject（createAgentSession、有存档待删时的 deletePersistedSession） | 未配置 external 或 asarUnpack 导致找不到平台二进制；无 0755 可执行权限；noexec 分区或系统 ELF 验签策略拦截；glibc 过低；启动握手失败 | 未创建成功或删除失败 | 核对打包配置、权限、挂载与系统兼容策略 |
| protocol_mismatch | Promise reject（createAgentSession、deletePersistedSession、send、respond）或 run.completed / session.state | SDK 与 Runtime 版本不匹配或缺少所需能力声明；Runtime 返回完整换行 JSON 畸形/schema 非法或帧 ID 错配；拒绝合法回填（注：崩溃截断的未换行半截尾片会被丢弃而非报本码） | 握手/帧错误变为 unavailable；仅 respond() 返回 ok=false 拒绝时保持 ready | 避免混用不同版本二进制；变为 unavailable 时调用 dispose() 后重建 |
| runtime_crashed | Promise reject（createAgentSession、deletePersistedSession、send、respond）或 run.completed / session.state | Runtime 子进程意外退出、stdout 提前关闭或本地管道故障 | unavailable | 保存脱敏诊断，调用 dispose() 清理后重建新会话 |

### 2.3 会话持久化、并发锁与恢复

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| session_busy | Promise reject（send、createAgentSession、deletePersistedSession） | 上一轮尚未结束时并发 send；或同一账户空间下的同一 sessionId 已有同进程/跨进程持有 OS 文件锁（含创建、销毁收尾期间） | 保持既有活跃会话 ready | activeRun !== null 时禁用发送；仅单实例打开同一 (sessionId, userId)，删除前先 await dispose() |
| session_closed | Promise reject（send、respond）或 run.completed | dispose() 开始或完成后继续调用 send/respond；或 dispose 强行中断在途任务时的终态错误码 | closed（不可复用） | 废弃旧实例引用，按需调用 createAgentSession() 新建 |
| session_not_found | Promise reject（createAgentSession resume_only、getSessionMessages） | 对应账户空间下 ~/.loom/projects/agent-sdk/ 中找不到指定 sessionId 的合法历史存档（未启动 Runtime） | 未创建或读取失败 | 检查 userId 是否切换错空间、刷新列表改选其他历史、或使用 create_or_resume 新建 |
| session_recovery_failed | Promise reject（createAgentSession、历史读写删四接口） | ~/.loom 受保护目录链路存在符号链接/非常规文件；多项目存在同 sessionId 重复；残留 artifacts；单会话读写遇到 projectKey 或 accountKey 归属不匹配；JSONL 头、检查点或记录结构损坏（注：listSessions 会静默省略单个受损日志，仅在目录异常时报错） | 保持原受损文件不覆写 | 核实或确认无需保留后，调用对应 userId 下的 deletePersistedSession() 清理重建 |
| session_persistence_failed | Promise reject（send）或 diagnostic | 运行期间向主日志写入或 fsync 失败（磁盘满、只读挂载、权限变更），触发当前会话持久化写锁 | 当前会话锁定后续 send() | 提醒排查磁盘或权限后调用 dispose()，关闭后再恢复会话 |

### 2.4 模型网关与流传输

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| model_auth_error | run.completed | 远端模型返回 HTTP 401 或鉴权失败 | 保持 ready | 提示核对 apiKey、端点权限与余额 |
| model_rate_limited | run.completed / diagnostic | 模型网关返回 HTTP 429 限流 | 保持 ready | 展示退避提示（diagnostic 会在自动重试时提前发出） |
| model_timeout | run.completed / Promise reject（createAgentSession、deletePersistedSession、respond） | 模型首字节或 SSE 空闲超时；或内部初始化/删除/交互回填控制 RPC 超时（cancel 超时收敛为 confirmed=false，不抛本码） | 通常保持 ready | 核对网络连通性与 requestTimeoutMs；确认上一轮终态后再重发 |
| model_request_error | run.completed | HTTP 400 或 5xx（如 maxOutputTokens 超出服务端上限、model 名称无效、服务端 overloaded） | 保持 ready | 核对 model 与预算参数后重试 |
| stream_interrupted | run.completed | SSE 连接未收到 message_stop 即被关闭（EOF）、premature close 或 ECONNRESET（注：SSE 空闲超时归入 model_timeout） | 保持 ready | 告知用户回复不完整；重试前检查已执行工具副作用 |

### 2.5 工具执行、行业资料与结果提交

| 错误码 | 报告通道 | 常见原因 | 会话状态影响 | 宿主处理建议 |
|---|---|---|---|---|
| domain_knowledge_unavailable | Promise reject（createAgentSession）或 run.completed | 非空 domainKnowledgeDir 不存在、非目录、不可读或含 Win32 非法链接；运行中目录或入口文档失效/逃逸 | 创建时失败；运行中单轮失败 | 检查行业资料路径、权限及入口 Markdown 是否损坏 |
| tool_execution_error | run.completed | 非模型/网络类的任务级工具故障（如缺少同级 rg 二进制导致无法检索） | 保持 ready | 检查 Runtime 同级 rg 完整性与权限 |
| invalid_result_submission | run.completed | 本轮调用 submit_result 校验失败且直至结束未被有效提交覆写（且未先发生取消或致命错） | 保持 ready | 根据 error.message 核对文件存在性与路径位置后重试 |

## 3. 错误脱敏与诊断日志规范

SDK 内置 `scrubApiKey()` 脱敏过滤器，自动覆盖错误字符串与最多保留最后 `8192` 字符的 `stderr` 缓冲（将明文 `apiKey`、`sk-...`、`Bearer ...`、`x-api-key: ...` 替换为 `[REDACTED]`）。宿主自己落盘日志时禁止序列化整个 `SessionOptions` 或 `ModelConfig`，仅保留 `baseUrl`、`model`、`error.code` 与 `error.message`，并订阅 `diagnostic` 事件辅助定位 `api_retry` 等前兆问题。

## 4. 常见故障排查手册

### 快速索引

| 报错现象或错误码 | 跳转条目 |
|---|---|
| runtime_unavailable（提示 ASAR / EACCES / 动态库） | Q1（ASAR）、Q2（rg）、Q3（Linux 挂载与安全策略） |
| invalid_config / 404 / HTTP 400 / 断流 / 代理不通 | Q4（baseUrl）、Q5（模型参数）、Q6（SSE 中断）、Q7（代理/CA） |
| Windows 路径拒绝 | Q8（Windows 本地路径守卫） |
| session_busy / session_not_found / session_recovery_failed / session_persistence_failed | Q9（锁冲突）、Q10（userId 不匹配）、Q11（存档损坏清理与写锁恢复） |

### Q1：打包进 Electron 后报错 `runtime_unavailable`（提示 binary inside app.asar）
- 核对 bundler 已设置 `external: ['@loom/agent-sdk']`；`electron-builder` 已配置 `"asarUnpack": ["node_modules/@loom/agent-sdk/bin/**"]`；解包目录中对应平台二进制权限为 `0755`。

### Q2：对话正常，但 `Grep` 搜索报 `Runtime ripgrep is missing or not executable`
- 检查 `rg`（Windows 下 `rg.exe`）是否与 `loom-runtime` 位于同一物理目录且保留 `0755` 权限，避免只拷走了单个 `loom-runtime`。

### Q3：Linux 目标机报 `EACCES`、`ENOENT` 或无法启动
- 检查所在挂载分区是否带 `noexec`（`mount | grep noexec`）、目标系统 ELF 验签策略（如安全拦截审计日志），以及直接在目标机运行 `ldd ./loom-runtime` 和 `./loom-runtime` 验证动态库是否完备（正常应输出只支持 SDK app-server 模式并退出码 1）。

### Q4：`baseUrl` 报 `invalid_config` 或网关返回 404
- 确保填写 API 根路径（如 `https://api.deepseek.com/anthropic`），不要自己拼接 `/v1/messages` 或 query 参数。

### Q5：模型返回 HTTP 400 或 HTTP 5xx（`model_request_error`）
- 检查 `maxOutputTokens` 是否超过网关单次输出上限（如 `8192`）或 `model` 名称拼写是否正确；5xx / `overloaded_error` 确认上游恢复后重试。

### Q6：流式输出半途断开并报错 `stream_interrupted`
- 检查中间 Nginx/网关是否开启了缓冲或 `proxy_read_timeout` 过短（需关闭 proxy buffering），并适当增大 `model.requestTimeoutMs`。

### Q7：宿主已配 `HTTPS_PROXY` 或自签证书环境变量，Runtime 仍不通网络
- 出于隔离安全，SDK 会剔除宿主代理与 `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` 变量。企业内网代理或私有 CA 须将根证书安装到系统信任库或走系统级透明网关并在目标环境实测。

### Q8：Windows 报错拒绝访问路径
- Windows 下硬拦截 UNC（`\\server\share`）、设备命名空间（`\\?\`、`\\.\`）、冒号备用流、尾部点/空格（含 `...` 段）、DOS 保留名与任何 symlink/junction；`8.3` 短路径（`~1`）会触发人工审批。请保证工作区与系统账户 `.loom` 目录均位于真实本地盘符（如 `D:\projects\my-app`）。

### Q9：新建/恢复/删除历史会话时触发 `session_busy`
- **原因**：同一账户下的同一个 `sessionId` 同时只允许一个持久化进程持有 OS 排他锁；正在关闭收尾或删除操作期间再次打开/删除同一会话也会报 `session_busy`。
- **解决**：切换或删除当前正活跃的会话前，务必先 `await currentSession.dispose()`，确认旧实例释放完毕再重建或调用 `deletePersistedSession()`（不同 `userId` 或 `disabled` 模式不争抢该锁）。

### Q10：磁盘明明聊过天，`listSessions()` 为空或 `resume_only` 报 `session_not_found`
- **原因**：最常见为创建时与恢复时传入的 `userId` 不一致（包含前后空格、大小写不同，因为 SDK 按精确 UTF-8 字节区分账户；或建档时传了 `userId` 而查询时未传）。也可能是当时开启了 `persistence: 'disabled'` 未落盘。
- **解决**：统一由登录态服务提供规范化的精确 `userId` 字符串并在 `createAgentSession` 与历史查询接口间透传同一个值；注意不能把账户 A 的 `nextCursor` 传给账户 B（会报 `invalid_config`）。

### Q11：单条会话打开报 `session_recovery_failed` 或运行中途报 `session_persistence_failed`
- **处理 `session_recovery_failed`**：若确认某个局部损坏日志或崩溃遗留残留不需要保留（SDK 绝不私自覆写破坏原文件），在对应 `userId` 下显式调用 `await deletePersistedSession({ sessionId, userId })` 清理坏档与产物目录即可恢复；若是 `~/.loom` 目录被误设为符号链接导致整树失败，需先恢复普通本地目录。
- **处理 `session_persistence_failed`**：发生磁盘写满或只读挂载后当前会话会进入只读锁定（拒收后续 `send()`），请提示用户腾出磁盘空间或修复目录权限，调用 `await session.dispose()` 后再用同一 `sessionId` 重新打开即可从最近一次已提交检查点继续。

---

上一章：[08. 本机行业资料目录集成](08-domain-knowledge.md) | 下一章：[10. Electron IPC 接线与目标环境验收](10-electron-ipc-and-deployment.md)
