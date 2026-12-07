/**
 * B2（深挖方案 docs/testing/deep-bug-hunting-strategy.md）：内核 normalizer 出口的 fail-closed 自校验。
 *
 * 背景：`resources/icode` 是独立 bun fork，**不能 import @loom/host-protocol 的 Zod schema**，且内核
 * `bun test` 不做类型检查（TS `as` 强转 / 漏字段运行时无人拦）。`appServerNormalizer.process()` 手工构造
 * `ServerEvent`，若漏字段 / 错 type / 字段类型不符，会静默流向三宿主 → 跨语言 deser 抛或 UI 静默缺渲染
 * （方案缺口 G2）。
 *
 * 取舍：不引入并行 Zod schema（正是 app-server 塌缩架构反对的「同一协议多份 schema」漂移）；改用**内核本地
 * 轻量结构校验**——只钉 type ∈ 已知集合 + 每事件 load-bearing 必填字段。纯函数、绝不 throw，由调用方按
 * 模式（off/warn/throw）决定后续，保「未识别帧不 emit、绝不 throw」的内核既有不变式在 prod 默认不变。
 *
 * 覆盖范围 = **完整 v1 ServerEvent wire union**（host-protocol `ServerEventSchema`），不只是 normalizer 产出子集：
 *   - 绝大多数成员由 appServerNormalizer 手工构造，「normalizer 输出恒合约」集成测试是它们的 forcing function
 *     —— 新增 normalizer union 成员漏同步本文件 KNOWN_SERVER_EVENT_TYPES，该事件被判 unknown_type，集成测试变红。
 *   - `permission_request` 是例外：它不经 normalizer，而由 appServerTurnRunner 的 can_use_tool 回调**直接** emit
 *     到宿主（default 模式审批请求）。它仍是 SDK Message / host-protocol union 的一等成员（wire 上会直发），故
 *     必须收进本文件；但没有 normalizer 测试覆盖它，需与 host-protocol v1 events.ts 手动保持同步。
 * 改某成员的必填字段时同步 REQUIRED_FIELDS。
 */

/**
 * 完整 v1 ServerEvent wire union 的全部 type 字面量（内核本地 SSOT，形状对齐 host-protocol v1 events.ts 的
 * `ServerEventSchema`，不 import host-protocol）。多数成员由 appServerNormalizer 产出；`permission_request` 由
 * appServerTurnRunner 直发（见上方 docstring「覆盖范围」）。注意：`text` / `thinking` / `tool_input` 是
 * SubagentTimelineEntry.kind / 内部 block 类型，**不是** ServerEvent 成员，不在此列。
 */
export const KNOWN_SERVER_EVENT_TYPES: ReadonlySet<string> = new Set([
  'assistant_text',
  'assistant_thinking',
  'partial_assistant_text',
  'partial_assistant_thinking',
  'tool_use',
  'tool_result',
  'tool_progress',
  'result',
  'api_retry',
  'error',
  'permission_request',
  'permission_cancel',
  'system_init',
  'subagent_update',
  'hook_event',
  'task_notification',
  'token_usage',
  'api_usage',
  'subactivity',
  'error_notice',
  'session_status',
  'kernel_trace',
  'ade_capabilities',
  'image_context',
  'session_changes',
  'domain_knowledge_status',
  'domain_knowledge_read',
  'skills_status',
  'skill_invoked',
  'submit_result_candidate',
  'submit_result_failed',
  'artifact_verify_request',
  'web_tool_request',
  'submission_validate_request',
  'turn_accepted',
  'turn_finished',
  'compaction_status',
  'message_discarded',
  'sdk_thinking_delta',
  'sdk_thinking_completed',
  'sdk_thinking_discarded',
  'tool_input_started',
  'tool_input_progress',
  'run_recovery',
])

type FieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'string|null'

/**
 * 每个事件「宿主会 deref / 渲染强依赖」的 load-bearing 必填字段（只列这些，optional 字段不进）。
 * 刻意不做全字段 schema——避免与 union 重复维护成第二份 schema；缺失/类型错才是会让宿主静默坏掉的部分。
 * 导出供守护测试断言「每个 KNOWN_SERVER_EVENT_TYPES 都有条目」——否则新增 type 漏填字段表会让
 * `REQUIRED_FIELDS[type] ?? []` 静默只校验 type（forcing function 的软缺口，review #5）。
 */
export const REQUIRED_FIELDS: Record<string, ReadonlyArray<readonly [string, FieldType]>> = {
  assistant_text: [['text', 'string'], ['messageId', 'string']],
  assistant_thinking: [['text', 'string'], ['messageId', 'string'], ['blockIndex', 'number']],
  partial_assistant_text: [['messageId', 'string'], ['blockIndex', 'number'], ['delta', 'string'], ['accumulated', 'string']],
  partial_assistant_thinking: [['messageId', 'string'], ['blockIndex', 'number'], ['delta', 'string'], ['accumulated', 'string']],
  tool_use: [['toolUseId', 'string'], ['name', 'string'], ['input', 'object']],
  tool_result: [['toolUseId', 'string'], ['result', 'string'], ['isError', 'boolean']],
  tool_progress: [['toolUseId', 'string'], ['chunk', 'string']],
  result: [['subtype', 'string'], ['durationMs', 'number'], ['isError', 'boolean']],
  api_retry: [], // 全 optional：仅校验 type
  error: [['code', 'string'], ['message', 'string'], ['fatal', 'boolean']],
  // permission_request：appServerTurnRunner 直发的 wire 形（扁平，非 SDK Message 的嵌套 data）。宿主审批面板强依赖
  // 这四个字段 deref（requestId 关联回填、toolName/toolUseId 展示、input 渲染参数）；permissionSuggestions 为 optional。
  permission_request: [['requestId', 'string'], ['toolName', 'string'], ['toolUseId', 'string'], ['input', 'object']],
  // permission_cancel：同样是 appServerTurnRunner 直发。requestId 是宿主撤卡的唯一依据，缺了这帧无意义
  // （宿主拿不到 id 就不知道撤哪张，只能整队清空 = 误撤活卡）。reason 仅供诊断，宿主不分支，故不必填。
  permission_cancel: [['requestId', 'string']],
  system_init: [['sessionId', 'string'], ['model', 'string'], ['tools', 'array'], ['slashCommands', 'array']],
  subagent_update: [['rootToolUseId', 'string'], ['entries', 'array']],
  hook_event: [['data', 'object']],
  task_notification: [['taskId', 'string'], ['status', 'string']],
  token_usage: [['data', 'object']],
  api_usage: [['usage', 'object']],
  subactivity: [['source', 'string'], ['elapsedMs', 'number'], ['lastActivityAt', 'number']],
  error_notice: [['code', 'string'], ['severity', 'string'], ['message', 'string']],
  // status 必填但可为 null（null = 压缩结束）。不能像 api_retry 那样只校验 type：
  // 缺字段的帧到了原生宿主会被 DTO 反序列化成 status=null，translator 的
  // 「null 且不带 permissionMode」分支会把它当成明确的压缩结束 —— 在压缩仍进行时
  // 谎报结束、stall 横幅弹回、短 watchdog 复位（codex R3 P2）。
  session_status: [['status', 'string|null']],
  // LOOM PATCH (multimodal): multimodal 是宿主门控附图入口的唯一依据，缺了整帧无意义
  ade_capabilities: [['multimodal', 'string']],
  image_context: [['sourceMessageId', 'string'], ['status', 'string'], ['text', 'string']],
  // 会话净差异快照（spec 2026-09-07-composer-diff-summary）：snapshot 是 webview 汇总条的
  // 全部数据源，缺了整帧无意义。snapshot 内部形状由宿主端协议 schema 校验（wire 层 opaque record）。
  session_changes: [['snapshot', 'object']],
  kernel_trace: [
    ['traceId', 'string'],
    ['method', 'string'],
    ['urlHost', 'string'],
    ['urlPath', 'string'],
    ['latencyMs', 'number'],
    ['attempt', 'number'],
    ['startedAtMs', 'number'],
  ],
  domain_knowledge_status: [['directory', 'string'], ['status', 'string'], ['entryFiles', 'array'], ['totalMarkdownFiles', 'number'], ['truncated', 'boolean']],
  domain_knowledge_read: [['filePath', 'string']],
  skills_status: [['directories', 'array'], ['status', 'string'], ['skills', 'array'], ['totalSkills', 'number'], ['truncated', 'boolean'], ['warnings', 'array']],
  skill_invoked: [['name', 'string'], ['skillDir', 'string'], ['skillFile', 'string'], ['trigger', 'string']],
  submit_result_candidate: [['files', 'array']],
  submit_result_failed: [['reason', 'string']],
  artifact_verify_request: [['requestId', 'string'], ['files', 'array']],
  web_tool_request: [['requestId', 'string'], ['request', 'object']],
  submission_validate_request: [['requestId', 'string'], ['filesCount', 'number']],
  turn_accepted: [['logId', 'string'], ['runId', 'string']],
  turn_finished: [['runId', 'string'], ['status', 'string']],
  compaction_status: [['phase', 'string'], ['trigger', 'string']],
  message_discarded: [['messageIds', 'array'], ['reason', 'string']],
  sdk_thinking_delta: [['blockId', 'string'], ['delta', 'string']],
  sdk_thinking_completed: [['blockId', 'string'], ['text', 'string']],
  sdk_thinking_discarded: [['blockIds', 'array']],
  tool_input_started: [['toolUseId', 'string'], ['toolName', 'string']],
  tool_input_progress: [['toolUseId', 'string'], ['toolName', 'string'], ['inputBytes', 'number']],
  run_recovery: [['kind', 'string'], ['attempt', 'number'], ['maxAttempts', 'number']],
}

function typeOk(v: unknown, t: FieldType): boolean {
  switch (t) {
    case 'string':
      return typeof v === 'string'
    case 'number':
      return typeof v === 'number' && Number.isFinite(v)
    case 'boolean':
      return typeof v === 'boolean'
    case 'array':
      return Array.isArray(v)
    case 'object':
      return typeof v === 'object' && v !== null && !Array.isArray(v)
    // 「必填但可为 null」——字段必须出现，值可以是 null（session_status.status 的形状）。
    // undefined 与其它类型都判不合法：对该字段而言 null 是**承载语义的合法值**（压缩结束），
    // 缺字段不是。二者混同会让畸形帧被下游当成明确的结束信号。
    case 'string|null':
      return typeof v === 'string' || v === null
  }
}

/**
 * 校验一个 normalizer 产出的事件是否符合 v1 ServerEvent 合约。返回 null=合法，否则返回可读错误描述。
 * 纯函数、无副作用、**绝不 throw**——由调用方（normalizer.process）按模式决定 throw / warn / 忽略。
 */
export function validateServerEvent(ev: unknown): string | null {
  if (typeof ev !== 'object' || ev === null || Array.isArray(ev)) return 'event 不是对象'
  const type = (ev as { type?: unknown }).type
  if (typeof type !== 'string') return 'event.type 缺失或非字符串'
  if (!KNOWN_SERVER_EVENT_TYPES.has(type)) return `unknown event type "${type}"`
  for (const [field, ft] of REQUIRED_FIELDS[type] ?? []) {
    if (!typeOk((ev as Record<string, unknown>)[field], ft)) {
      return `event "${type}" 字段 "${field}" 缺失或类型错误（应为 ${ft}）`
    }
  }
  return null
}

export type ValidateMode = 'off' | 'warn' | 'throw'

/**
 * 从 env 解析出口校验模式。默认 off：prod 零开销、绝不 throw（保内核既有不变式）。
 * `throw`=测试/CI 拦漏字段；`warn`=可选 prod 遥测（写 stderr 诊断但仍 emit）。
 */
export function validateModeFromEnv(env: NodeJS.ProcessEnv = process.env): ValidateMode {
  const v = env.LOOM_APP_SERVER_VALIDATE_EVENTS
  if (v === 'throw') return 'throw'
  if (v === 'warn') return 'warn'
  return 'off'
}
