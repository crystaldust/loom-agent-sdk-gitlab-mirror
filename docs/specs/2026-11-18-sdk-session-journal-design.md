# 独立 SDK 会话日志与历史读取修复设计

日期 2026-11-18。设计审查基线为 `feat/session-recovery` 上的 `5c50f33`。本文是待实施的修复设计。

## 当前缺口与修复目标

传统 Loom Runtime 有 `projects/<编码项目路径>/<sessionId>.jsonl` 写入逻辑。独立 SDK 启动 Runtime 时固定设置 `LOOM_DIRECT_PROVIDER=1`，而 `recordTranscript()` 在此模式入口直接返回。当前启用持久化时写入的是 `<configDir>/sessions/<sessionId>.json`，只有可恢复的模型上下文。上下文压缩和取消或失败轮次回滚都会使该文件无法提供完整的聊天正文。[SDK 启动环境](../../src/env.ts#L49) · [传统写入入口](../../runtime/icode/src/utils/sessionStorage.ts#L1550) · [当前检查点](../../runtime/icode/src/cli/threadRecovery.ts#L260) · [当前恢复设计](2026-11-18-session-recovery-design.md)

此前在 `755a53c` 上用现有 macOS arm64 编译 Runtime 和本地 SSE 夹具运行了两条定向集成用例。跨进程续跑和默认关闭持久化的路径检查均通过，用例确认 SDK 配置目录下没有产生传统 `projects/` 转录文件。在 `5c50f33` 上复核了触发这一行为的入口及写入条件。[启用持久化断言](../../tests/integration/sessionRecovery.e2e.test.ts#L355) · [关闭持久化断言](../../tests/integration/sessionRecovery.e2e.test.ts#L803)

修复后，由独立 SDK 随附的 Runtime 在同一会话日志中追加原始对话和恢复记录。SDK 从这份日志投影会话列表和聊天正文，Runtime 从日志里的已提交检查点恢复模型。选择追加日志可以保留压缩前的消息，也避开单个 JSON 文件逐轮重写累计正文的成本。直接打开传统 Runtime 转录开关会复用旧的文件归属和续跑机制，本设计采用 SDK 自己的记录格式及读取边界。

## 固定路径与会话归属

- SDK 从操作系统的账户主目录解析 `~/.loom`。历史父目录固定为 `~/.loom/projects`，SDK 日志统一放在其 `agent-sdk` 子目录。传统 Loom 的历史扫描和过期清理会遍历 `projects` 下的一级目录并处理直属 JSONL。SDK 项目目录放在第二级，日志避开传统扫描和清理范围。Runtime 的配置、锁、临时文件和外置产物放在独立的 `~/.loom/agent-sdk/`，其中 `runtime/` 是固定的 Runtime 配置目录。[传统历史扫描](../../runtime/icode/src/utils/sessionStorage.ts#L4175) · [传统过期清理](../../runtime/icode/src/utils/cleanup.ts#L233)
- 每个会话的主存档是 `~/.loom/projects/agent-sdk/<projectKey>/<sessionId>.jsonl`。首次建档时，`projectKey` 取初始工作区规范绝对路径的 UTF-8 SHA-256 十六进制值。日志头保存该工作区和不可复用的 `logId`。续跑可以换工作区，日志仍归属首次建档的项目。
- SDK 仅识别专用目录下符合命名规则且带 SDK 格式标识的日志。同一 `sessionId` 在 SDK 的所有项目目录中唯一，合法字符及 Windows 保留名限制沿用当前规则。按 ID 打开时查找各项目下的同名文件，并校验日志头版本、文件名、归属项目和 `threadId`。重复 ID、身份不符及路径上的其他格式文件均报 `session_recovery_failed` 并保留原文件。旧检查点 JSON 和传统 Loom 日志不参与读取、迁移或清理。
- 公开接口移除 `configDir`。从账户主目录推导固定路径，外部 `LOOM_CONFIG_DIR` 不影响它。Runtime 和 ripgrep 由包内定位，`runtimePath`、`ripgrepPath` 下沉为内部依赖。应用提供 `workspaceRoot`、模型、指令、行业资料、输出目录和会话标识等业务参数。测试通过内部依赖使用临时目录。
- 普通会话默认使用 `create_or_resume`，创建后即进入历史列表。明确打开已有会话继续聊时用 `resume_only`。业务需要临时会话时显式使用 `disabled`，会话文本不落盘。保留三种模式，把默认行为从关闭改为记录。

## SDK 公开接口

```ts
export type HistoryRunStatus = 'pending' | 'completed' | 'failed' | 'cancelled' | 'interrupted'

export interface PersistedSessionSummary {
  sessionId: string
  workspaceRoot: string
  createdAt: number
  updatedAt: number
}

export interface PersistedMessage {
  messageId: string
  role: 'user' | 'assistant'
  text: string
  timestamp: number
}

export interface PersistedTurn {
  runId: string
  status: HistoryRunStatus
  messages: PersistedMessage[]
}

export declare function listSessions(options?: { limit?: number; cursor?: string }): Promise<{
  sessions: PersistedSessionSummary[]
  nextCursor: string | null
}>

export declare function getSessionMessages(options: {
  sessionId: string
  before?: string
  limitTurns?: number
}): Promise<{ turns: PersistedTurn[]; nextCursor: string | null }>

export declare function hasPersistedSession(options: { sessionId: string }): Promise<boolean>
export declare function deletePersistedSession(options: { sessionId: string }): Promise<boolean>
```

`createAgentSession({ ...options, sessionId, persistence: 'resume_only' })` 沿用现有续跑入口，调用方须显式提供 `sessionId`。宿主在 Electron 主进程调用列表和正文接口，并把结果经 IPC 返回渲染层。两个读取接口及存在性查询只读本机文件，浏览历史无需启动 Runtime 或配置模型。宿主可用持久化消息的 `messageId` 与实时事件合并，刷新后继续展示已写入的消息。

## 日志记录与写入时序

UTF-8 JSONL，每行是一条完整记录，以 LF 结尾。每行的第一个字段固定为 `type`，让反向扫描器能识别记录类型并跳过检查点。记录按会话内递增的 `seq` 写入，带毫秒时间戳，轮次记录同时带 `runId`。记录间引用使用同一文件内、指向更早完整行的字节偏移，读取时核对记录类型和身份。

| 记录类型 | 内容与时机 |
|---|---|
| session.created | 第一行。记录 SDK 格式标识、版本、sessionId、threadId、logId、工作区、创建时间。空会话也建档。 |
| turn.started | SDK 分配 runId，Runtime 在接纳一轮前写入原始用户文本，用户消息 ID 等于 runId。保存转入 QueryEngine 及行业资料注入之前的文本。 |
| message.completed | 追加 Runtime 归一化后的每个最终助手文本块。写入后再转发完成事件，增量仍通过现有实时事件发送。 |
| context.base / context.patch | 原生模型上下文全量基线或增量，记录有效的 maxTurns 值以及工具调用、工具结果、压缩标记和摘要。写在对应的成功终态之前。 |
| turn.finished | 写入 completed、failed、cancelled 或 interrupted。completed 携带本轮上下文记录的偏移，其余状态没有上下文提交。 |

**聊天原文以 `turn.started` 和 `message.completed` 中的消息为准。** 如果模型上下文里的某个正文块与已写的用户或助手文本完全相同，检查点用 `textRef` 引用该记录的偏移和消息 ID。改写过的文本、压缩摘要、内部工具块保留原生结构。SDK 解码后只向上层返回用户和助手正文，模型上下文中的工具结果、内部提示和运行产物不进入正文 API。

助手消息 ID 需要定位到具体文本块。Runtime 归一化器为同一块的增量、最终文本和磁盘记录使用同一个公开 `messageId`，在一轮内对同一块去重。现有归一化器可能为多个文本块发出同一个上游消息 ID，所以不能直接拿上游 ID 当唯一键。[归一化入口](../../runtime/icode/src/cli/appServerNormalizer.ts#L1120)

**Runtime 持有唯一写入权。** 创建时在锁内通过同目录临时文件发布已同步的完整日志头，并在 `thread/start` 响应中携带 `logId`。追加使用同一文件句柄，短写按顺序补齐，LF 作为每条记录的最后一个字节写入，提交点调用 `fsync`。在现有 `turn/send` 路径，Runtime 先追加并同步 `turn.started`，再发带 `logId` 与 `runId` 的私有接纳通知并开始模型调用。持久化模式下 SDK 确认接纳后才发布 `run.state: started` 并让 `send()` 返回 `runId`，`turn/send` 的最终 ACK 仍在整轮结束后返回。助手完成块在发布对应事件前写入，终态同步时确认此前的正文。只读接口可以先看到完整记录，写入方只有在同步成功后才确认持久化。[现有接纳和事件入口](../../runtime/icode/src/cli/appServerDaemon.ts#L673) · [现有 send](../../src/sessionOwner.ts#L517)

持久化轮次的终态由 Runtime 统一判定，模型过程使用本轮工作副本。Runtime 收齐内核结果、致命错误及尚未修正的 `submit_result` 失败，进入封口时确定唯一终态。封口前被 Runtime 接纳的取消决定该轮为 `cancelled`。取消请求必须匹配当前 `runId`，封口后的请求等待结算，不能影响本轮终态或下一轮。`cancel().confirmed` 仍表示该轮已结算，结果状态以终态为准。成功时先验证并同步上下文记录，再追加和同步 `turn.finished`，然后提交内存上下文、发布终态、释放忙态并返回 ACK。失败、取消和中断只写终态，沿用上一轮已提交的原生上下文。SDK 直接消费 Runtime 终态。[当前 Runtime 保存时序](../../runtime/icode/src/cli/appServerTurnRunner.ts#L1376) · [当前 SDK 终态判定](../../src/sessionOwner.ts#L1066)

模型超时或断流导致整轮失败时，同一活跃会话可以在内存中保留经过脱敏并限制大小的续聊记录。每条用户请求携带自己的工具完成记录，后续新增的限制即使在工具执行前超时也会保留。单独发送「继续」时合并该轮完成的工具，并保留上一条实质请求的原文。「继续」优先接续最新请求，只有该请求引用较早任务时才使用相应记录。

工具证据保留已确认的操作和用户问答，优先保留可能影响现场的操作。工具 ID 重复或证据超出容量时标明记录不完整，工作区与进程状态按需实地核验。下一轮将这些记录作为模型参考数据，成功提交后清除。会话重开时从已提交的检查点恢复。

## 三条读取路径

### 1. 会话列表

`listSessions()` 枚举 SDK 项目目录下的 `*.jsonl`，打开候选文件，读取有界的第一行和文件属性。首行提供会话 ID、原始工作区和创建时间，日志文件的修改时间用作 `updatedAt`。列表无需读取正文或模型检查点，也不创建目录或索引文件。空根目录返回空列表。

按 `updatedAt` 和 `sessionId` 倒序排列，默认 30 条、最多 100 条。游标保存上一页最后一条的排序键，下页取比它更旧的条目。新写入可能在两次请求之间改变排序，刷新第一页可重新取得最新列表。单个文件头损坏时省略该项，重复 ID 时省略全部冲突项，目录级读取故障报错。仅在发现更多匹配项时返回游标，格式无效的游标或非法页大小报 `invalid_config`。首版每次枚举会话文件，成本与会话数量相关。

### 2. 聊天正文

`getSessionMessages()` 按 `sessionId` 定位日志。先从同一已打开句柄取得文件大小，再反向找到该大小内最后一个实际存在的 LF。只重读到该 LF 为止的完整前缀，丢弃找边界时读到的尾部字节。后续写者只能截去最后一个完整 LF 之后的残行，已选定的前缀在该句柄生命周期内保持原字节内容。这样读取和断尾恢复可以并行，无需复制整份日志。

正文分页按轮次进行，默认取最近 20 轮、最多 50 轮，页内轮次和消息按日志 `seq` 正序返回，避免墙钟回拨改变顺序。反向读取时跳过模型检查点的内容，只解码聊天与轮次记录。检查点较大时仍需扫描经过的字节。读满后向前探查是否还有更早一轮，仅在还有数据时返回 `nextCursor`。遇到已结束行里的聊天或终态记录损坏，返回 `session_recovery_failed`。

游标包含 `logId` 和本页最早一轮 `turn.started` 的字节偏移。下一页从该轮之前开始读取，排除锚点整轮，避免长回复跨页后丢失轮次状态。游标与当前日志身份不符或锚点无效时返回 `invalid_config`。空会话返回空页，找不到会话报 `session_not_found`。

有 `turn.started` 但尚无完整终态的轮次显示为 `pending`。主进程可结合当前 `session.getState()` 和实时事件展示流式状态。关闭或刷新界面后依然能读取已经写入的用户消息和助手完成块。失败和取消轮次的已完成正文也按原顺序返回。

### 3. 模型续跑

Runtime 先取得会话独占写锁，再按 ID 定位和打开日志。`resume_only` 缺档返回 `session_not_found`，`create_or_resume` 仅在锁内确认缺档后创建新日志。打开已有合法日志时 `restored` 为 true。确无成功轮次时用空模型上下文恢复，`restoredMessageCount` 为 0。统计口径是恢复后的原生模型消息数。

读取时从尾部找到最近一个状态为 `completed` 的 `turn.finished`，再按其中的偏移载入上下文记录。缺少检查点引用或引用无效时报错。首个成功轮次、发生上下文压缩的成功轮次，以及距上次全量基线满 16 个成功轮次时写全量基线。其他成功轮次写增量，指向同一日志的上一个成功终态，并记录与上一版上下文相同的最长前缀长度和替换后的尾部。Runtime 校验引用指向更早的完整记录、上下文和终态属于同一轮、补丁前缀长度合法。随后从最近全量基线正序应用补丁，解析 `textRef`，校验原生消息和工具调用配对，再载入 `mutableMessages`。同时恢复 `maxTurns`，本次显式设置仍优先。SDK 启动后重新计算活跃状态，文件读取授权随新 Runtime 重新建立，行业资料继续在新任务时刷新。

对话原文继续留在日志中，压缩只推进模型检查点。比如第一轮成功、第二轮取消，重开时聊天页能看到两轮已完成的消息，模型从第一轮检查点接续。读取过程中发现已提交终态引用的检查点或文本记录损坏时，返回 `session_recovery_failed` 并保留原文件。读取公共聊天页时独立验证该页经过的聊天记录，仍可浏览与坏检查点无关的正文。

## 崩溃、并发与删除

- Runtime 在 `~/.loom/agent-sdk/locks/<sessionId>.lock` 持有系统级独占锁，独立于工作区归属。Linux 和 macOS 用 `flock`，Windows 用 `LockFileEx`，沿用仓库已有系统锁的接口思路。沿用 SDK 进程内租约提前报告冲突。运行期追加、断尾修复及删除共用系统锁，进程退出后由操作系统释放。锁文件保留为稳定锁目标，删除会话时仅清理正文及产物。[仓库系统锁实现参考](../../runtime/icode/src/authStore/native/auth-store-native.c#L66)
- 只读接口从完整前缀取数据。下一次独占打开时只截去无 LF 的末尾残行。已有起始但没有终态时补写 `interrupted`，保留该轮已完整写入的正文。没有成功终态引用的上下文记录不生效。因传输中断丢失接纳通知或最终 ACK 时，SDK 先收束子进程并读尽可读输出，再按同一 `logId + runId` 核对起始和终态。发现完整起始按已记录处理，发现有效终态就用其状态，缺终态按中断收敛。该核对只确认当前可读状态。找不到起始时拒绝 `send()` 并报告不确定的传输结果，SDK 不自动重发。同 ID 重建出的新日志不能给旧轮次定性。历史 API 提供消息和轮次状态，实时 `RunResult` 的结构化结果及文件仍从当前进程收到的事件取得。
- 用户正文未能同步时拒绝接纳。接纳后遇到追加或同步失败，停止该会话后续写入和新轮次，交付已有实时结果并报告 `session_persistence_failed`。磁盘写入状态不明时由下次持锁打开校验完整记录。已披露写入错误的轮次，其运行结果只确认模型执行状态。
- 目录、项目标识、会话标识及普通文件检查沿用现有安全边界，读写和删除都拒绝路径中的符号链接与联接点，打开后复核句柄身份。主存档及 SDK 自有产物按用户私有权限创建。保护范围覆盖 SDK 日志和内部状态，`Read`、`Write`、`Edit` 和 `submit_result` 拒绝这些路径，`Glob` 和 `Grep` 遍历父目录时跳过受保护子树。内核仅允许从当前会话的外置目录读取已授权的用户输入和工具结果。引用外置文件的检查点在该文件完成写入并同步后才提交。正文读取器只解析已验证日志句柄中的记录。[现有会话产物限制](../../runtime/icode/src/utils/permissions/filesystem.ts#L1092)
- `hasPersistedSession()` 检查唯一日志及文件头。删除由带相同独占锁的私有 Runtime 维护入口完成，无需启动模型会话。活跃会话返回 `session_busy`。删除先使主日志不可见，再清理同 ID 的 SDK 自有产物，清理失败可重试。只有不存在主日志且清理完成后，才允许用相同 ID 建档。新日志生成新的 `logId`，以前的正文游标失效。

## 实施落点与验收

SDK 在现有公开入口增加列表和正文函数，把固定路径、日志身份校验和公开读取从 `SessionOwner` 拆到会话存储模块。Runtime 复用现有模型上下文校验及归一化入口，替换 direct-provider 的 `recoveryFile` 读写和完成封口。私有协议新增日志能力检查与接纳通知，SDK 和 Runtime 成套交付。传统引擎转录的短路保持原样，由独立 SDK 的写入路径生成上述日志。Electron 示例从主进程调用 SDK 的只读函数，流式界面状态继续用事件和 `getState()`。

- 普通会话创建时即产生一份主日志，列表可见空会话。连续多轮、工具并行、超长输入和多个助手文本块分别核对文件、实时事件及正文读取。显式关闭持久化的会话不会出现历史日志。
- 同一会话从不同工作区续跑，日志归属保持一致。强制触发压缩后，SDK 仍能翻页读取压缩前原文，模型首个请求从最新已提交上下文恢复。普通回合的补丁引用已存正文。
- 在模型开始前、助手块之间、检查点与终态之间、终态与 ACK 之间分别模拟中断，核对正文、终态和首个续跑请求。取消发生在封口前后、`submit_result` 同轮修正、磁盘写失败分别取证。
- 测试不存在的目录、损坏日志、半行修复与分页并发、非法游标、两进程同时续跑和删除。用同一临时用户根同时放入传统日志和 SDK 日志，分别运行传统过期清理和 SDK 列表，验证存储隔离。工作区取用户根时，工具仍不能读取或修改其他会话日志。
- 在 macOS 和 Windows 验证本地路径及文件锁，在目标 Linux Electron 验证关闭应用后重启，能通过 SDK 直接读取列表和正文并续跑。
