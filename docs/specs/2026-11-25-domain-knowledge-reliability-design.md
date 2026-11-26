# Loom Agent SDK 知识库可靠性与检索优化设计

- 日期：2026-11-25
- 状态：已实现（已通过本机单测、真实 Runtime 集成测试及同版本三平台交付与品牌门禁验证）
- 基线版本：`@loom/agent-sdk` `0.4.6`（`main` `b1647e3`）

## 1. 背景与目标

围绕 `domainKnowledgeDir` 的实际联调暴露出两类影响体验与稳定性的问题：

1. **知识库检索无结论时偶现静默停止（约 1/10）**：模型调用 `Grep`/`Glob`/`Read` 检索知识库返回空结果后，偶发返回 `stop_reason: "end_turn"` 且不含任何可见正文（0 个内容块、空白文本或仅 `thinking` 块）。现有链路中 `claude.ts`、`queryHelpers.ts`、`appServerNormalizer.ts` 与 `sessionOwner.ts` 逐层将该空终态判为合法成功，最终以 `status: "completed"`、`text: ""` 静默结束。同时，`domainKnowledge.ts` 的策略提示仅禁止猜测与伪造，未明确规定检索无命中时的收尾动作与检索次数收敛边界。
2. **多轮上下文线性膨胀与中文检索易漏检**：
   - `appServerTurnRunner.ts` 每轮都将完整的 `<domain_knowledge_reference>`（目录摘要上限 16 KiB + 入口文档上限 8 KiB，合计最高 24 KiB）拼入用户消息并沉淀进 `mutableMessages` 与持久化日志，多轮会话呈线性膨胀，挤占上下文并降低 Prompt Cache 命中率。
   - 目录清单仅输出相对路径（如 `- sub/protocol.md`），不含文档标题与关键词，中文口语化提问与文档措辞不一致时，正则 `Grep` 易出现假阴性漏检。

本期目标：

1. **消除直连模式空正文 `end_turn` 静默停止**：增加有界轮内自愈（最多 1 次）与 fail-closed 错误收口。
2. **明确知识库未命中兜底策略与检索收敛规则**：新增向后兼容的可选配置 `SessionOptions.domainKnowledgeMode?: 'hybrid' | 'strict'`（默认 `'hybrid'`），并约束空查次数上限。
3. **将知识库参考块迁入 `appendSystemPrompt`**：与 `skillsDirs` 的 `<available_skills>` 同构，消除多轮重复注入，多轮上下文占用从线性降为常量。
4. **引入零基础设施轻量元数据索引**：在既有安全扫描预算内提取 `.md` 标题、摘要与关键词，提高首跳文件定位与中文检索命中率。

### 非目标与保持不变项

- 不建设向量数据库、全文检索索引（如 SQLite FTS5）或远端知识服务，不在受保护目录外散落状态。
- 保持 `domainKnowledgeDir` 仅索引 `.md` 文件的既有契约（`totalMarkdownFiles` 与空目录判定不变），保持 `RunResult.referenceFiles` 仅记录实际 `Read` 的知识库 `.md` 文件。
- 不在本期扩展多目录 `domainKnowledgeDirs` 或免 Runtime 的 `listDomainKnowledge()` 枚举接口。
- 不改动 `sdkResourceScan.ts` 的一次性 Worker 隔离架构与 10 秒扫描超时守卫。

## 2. 架构选型与对比

### 2.1 空正文 `end_turn` 处置方案对比

| 方案 | 实现方式 | 边界、错误路径与维护成本 | 结论 |
|---|---|---|---|
| 方案 A：仅修改提示词强化“必须回复” | 在系统提示词中强调不得空返 | 无法阻断模型偶发空包或仅思考块导致的静默成功，底层放行漏洞仍在 | 不采用 |
| 方案 B：在 claude.ts 流式层把零块 end_turn 当流断重发 | 去掉 claude.ts 对零内容 end_turn 的放行并走传输层重试 | 无法区分合法的 submit_result 后静默结束，也覆盖不到空文本块或仅 thinking 块，且无消息上下文纠偏 | 不采用 |
| 方案 C：在 query.ts 直连模式收尾处做有界空响应自愈加 fail-closed 收口 | 复用既有 run_recovery 通道与 recovering_output 阶段，无可见文本且非合法 submit_result 收尾时清理空块并追发一次 meta 续轮，仍为空则以 stream_interrupted 失败结束 | 完整覆盖 0 块、空白文本、仅思考块三类场景，精准豁免纯结构化 submit_result，复用既有可观测阶段与可重试错误码 | 采用 |

### 2.2 知识库参考块多轮去重方案对比

| 方案 | 实现方式 | 边界、错误路径与维护成本 | 结论 |
|---|---|---|---|
| 方案 A：保留在用户消息前缀，发请求前剥离旧轮参考块 | 每次构造 API 请求时正则清除历史 user 消息里的参考块 | 改写历史前缀会击穿 Prompt Cache，持久化日志仍存冗余，且存在误删用户输入中同名标签的风险 | 不采用 |
| 方案 B：迁入当轮 appendSystemPrompt，与 available_skills 同构 | 每轮重扫后将策略与最新参考块统一拼入 appendSystemPrompt，用户消息保持纯净文本 | 天然单份常量开销、外部改盘下一轮即生效、压缩后自动保留、系统前缀字节稳定利于 Prompt Cache；同步更新 Electron 示例 Mock SSE 解析即可 | 采用 |

### 2.3 未命中兜底策略配置方式对比

| 方案 | 实现方式 | 边界、错误路径与维护成本 | 结论 |
|---|---|---|---|
| 方案 A：不新增配置，仅升级默认提示词 | 固定要求先声明未命中再给通用参考，严格拒答由宿主自行写 instructions | 零协议字段变动；但需严格仅库作答的宿主写入 instructions 后易与 SDK 默认语句冲突 | 不采用 |
| 方案 B：新增可选 SessionOptions.domainKnowledgeMode | 支持 hybrid（默认，未命中声明后可通用补充）与 strict（仅依据知识库与工作区，未命中清晰拒答），未传默认 hybrid | 100% 向后兼容，避免策略冲突；未配置 domainKnowledgeDir 时传该项按 invalid_config 拒绝，边界清晰 | 采用 |

## 3. 详细设计

### 3.1 直连模式空正文 `end_turn` 自愈与 fail-closed 收口

```mermaid
flowchart TD
  TurnEnd["模型单次响应结束 (needsFollowUp = false)"] --> Guard{"直连模式且未取消且非 API 错误?"}
  Guard -->|"否"| Existing["沿用既有错误或结束分支"]
  Guard -->|"是"| HasText{"本次迭代 assistantMessages 含非空白 text?"}
  HasText -->|"是"| Done["正常结束 (completed)"]
  HasText -->|"否"| SubmitExempt{"紧邻上步仅为已通过校验的 submit_result?"}
  SubmitExempt -->|"是"| Done
  SubmitExempt -->|"否"| CanRetry{"emptyResponseRecoveryCount 小于 1?"}
  CanRetry -->|"是"| Recover["清理空块 tombstone -> 发 run_recovery(empty_response) -> 注入 meta 续轮提示重入"]
  CanRetry -->|"否"| FailClosed["清理空块 tombstone -> 产出 stream_interrupted 错误 -> 以 failed 结束"]
```

关键约束：

1. **按“当前收尾迭代”判定可见正文**：`hasVisibleAssistantText(assistantMessages)` 检查当前迭代所有 `assistantMessages` 中是否存在 `block.type === 'text' && block.text.trim().length > 0`。即使前一跳曾输出“正在查阅知识库”再调用工具，若工具返回后当前收尾迭代无可见文本，仍须触发自愈。
2. **合法 `submit_result` 豁免**：由 `query.ts` 在每步工具执行完毕切向 `next_turn` 时计算并携带 `lastToolBatchSubmittedValidResult`（当且仅当该批工具非空、全部为 `submit_result`、无 `unresolvedSubmitError` 且所有 `tool_result` 均非 `is_error` 时为 `true`，其余步骤为 `false`）。避免在 `DirectProviderThreadState` 残留跨轮可变状态。
3. **上下文洁净与角色交替**：进入恢复或 fail-closed 前，对本次迭代产出的空/空白/纯 `thinking` 的 `assistantMessages` 发出 `tombstone`，由 `QueryEngine` 从 `mutableMessages` 与本轮 `messages` 中剔除；重入时以 `[...messagesForQuery, recoveryMessage]` 构造下一轮消息（不附加已作废的空 `assistantMessages`），由 `normalizeMessagesForAPI` 合并进尾部 `user` 轮次，保证合法的角色交替。
4. **有界自愈与可观测性**：
   - `MAX_EMPTY_RESPONSE_RECOVERY_LIMIT = 1`（整轮总上限 1 次，不在 `next_turn` 重置）。
   - 复用内部 `run_recovery` 通知帧，将 `kind` 扩展为 `'max_output_tokens' | 'empty_response'`；SDK 层仍映射为既有 `RunPhase: 'recovering_output'`（`detail: { attempt: 1, maxAttempts: 1 }`）。
   - 恢复耗尽仍为空正文时，产出 `isApiErrorMessage: true` 的错误消息（`apiError: 'stream_interrupted'`，消息正文不含 `timeout` 字样避免被误归类为 `model_timeout`），最终以 `status: 'failed'`、`error.code: 'stream_interrupted'`（可重试）收尾。

### 3.2 知识库未命中兜底策略与检索收敛

- 公开类型 `DomainKnowledgeMode = 'hybrid' | 'strict'`，挂载到 `SessionOptions.domainKnowledgeMode?: DomainKnowledgeMode` 并从包根导出。
- 校验契约：`domainKnowledgeMode` 仅接受 `'hybrid'` 或 `'strict'`，且未配置 `domainKnowledgeDir` 时传入该项须按 `invalid_config` 同步拒绝（SDK 入口、`ThreadStartParamsSchema`、`directProviderRpc` 三处保持一致）。
- 提示词规则：
  - 检索收敛：先结合索引表中的路径、标题与关键词定位文件，同一问题最多 2 至 3 次有针对性的 `Glob`/`Grep`/`Read` 检索；未命中立即停止重复搜索，禁止空回复。
  - `hybrid`（默认）：领域问题在知识库未查到结论时，必须先明确说明知识库未覆盖或未找到相关依据，再基于通用知识给出参考解答并区分来源；仅对项目或设备专属且无法消歧的关键事实使用 `AskUserQuestion`。普通通用问答可直接作答。
  - `strict`：领域或业务问题在知识库（及工作区代码）中无明确依据时，必须以清晰文本说明知识库未覆盖该内容并拒绝使用通用知识推测或补全，可引导补充资料或在必要时调用 `AskUserQuestion` 澄清，绝不静默结束。

### 3.3 参考块迁入 `appendSystemPrompt` 与边界防注入

- `appServerTurnRunner.ts` 使用 `buildDomainKnowledgeSystemPrompt(scan, dpState.domainKnowledgeMode ?? 'hybrid')` 将策略说明与 `<domain_knowledge_reference>...</domain_knowledge_reference>` 一并注入当轮 `appendSystemPrompt`，不再拼入用户消息 `effectiveText`。
- 拼装前先对路径、标题、摘要、关键词及入口文档正文中的 `</domain_knowledge_reference>`（大小写不敏感）做转义中和，再执行 UTF-8 字节边界截断，防止提前闭合边界标签逃逸参考区。
- 同步更新 `examples/electron/main.ts` 的 Mock SSE Server，改为优先从 `body.system` 提取 `<domain_knowledge_reference>`（保留 `lastMsg.content` 回退），并兼容带元数据后缀的文件行格式。

### 3.4 零基础设施轻量元数据索引

| 维度 | 约束与规则 | 超限或异常行为 |
|---|---|---|
| 读取文件范围 | 仅限已通过路径与软链校验的 .md 常规文件，按相对路径字典序处理 | 超出前 200 个文件（MAX_METADATA_FILES = 200）时跳过读头，仅输出相对路径 |
| 单文件读盘上限 | 每文件最多读前 2 KiB（MAX_METADATA_READ_BYTES = 2048） | 单轮额外总 I/O 上限 400 KiB |
| 安全打开方式 | O_RDONLY 与 O_NOFOLLOW 与 O_NONBLOCK，fstatSync 校验普通文件，校验 realpath 在 realRoot 内且非受保护路径 | 防 FIFO 挂起、TOCTOU 符号链接替换与越界泄漏 |
| 解析白名单 | 仅解析 frontmatter 中的 title、summary/description、keywords/aliases/tags；无 title 时回退正文首个非代码块 H1 标题 | 忽略未知或越权字段；支持 BOM 与 CRLF；无标题无摘要时退回纯路径 |
| 字符裁剪与净化 | 折叠空白换行并剔除控制字符；title 上限 80 字符、summary 上限 120 字符、keywords 最多 6 项且总计 80 字符 | 防止单行撑爆 16 KiB 目录预算，先转义闭合 XML 标签再截断 |
| 失败降级 | 单个普通文档读头失败或 frontmatter 格式异常 | 该条降级为纯路径显示，不中断整轮（入口文档读盘失败仍 fail-closed 报 error） |
| 既有预算保持 | 目录树总预算 16 KiB、入口文档 8 KiB、最大深度 8、最多扫描 2000 条目 | 超限继续按 UTF-8 字节边界安全截断并标 truncated = true |

## 4. 验收标准

- `npm run typecheck` 通过。
- 单元测试覆盖元数据提取（frontmatter、H1 回退、代码块跳过、BOM/CRLF、FIFO/软链防越界、预算截断、XML 标签转义、单文件不可读降级）、`hybrid`/`strict` 提示词与入参校验、`run_recovery(empty_response)` 协议与可观测映射。
- 真实编译 Runtime + 可控 HTTP/SSE 集成测试覆盖：
  1. `Grep` 无命中后模型返回 0 块 `end_turn`、空白文本或仅 `thinking` 块 → 触发 1 次 `recovering_output` 并成功恢复回复；
  2. 恢复后仍返回空 `end_turn` → 不静默 `completed`，以 `status: 'failed'`、`error.code: 'stream_interrupted'` 收尾且不污染上下文；
  3. `submit_result` 成功后返回空 `end_turn` → 正常豁免并 `completed`；
  4. 多轮会话中请求体 `messages` 不出现 `<domain_knowledge_reference>`，`system` 中始终只有最新一份且文档改盘后下一轮立即生效；
  5. `domainKnowledgeMode`（`hybrid`/`strict`）正确透传至 `system`，缺少 `domainKnowledgeDir` 时报 `invalid_config`。
- `npm run build:runtime:host`、`npm run test:integration`、`npm run pack:delivery -- --allow-same-version` 与全量 `npm test` 通过。
