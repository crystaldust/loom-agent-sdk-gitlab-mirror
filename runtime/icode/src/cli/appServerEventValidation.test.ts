import { describe, it, expect } from 'bun:test'
import { validateServerEvent, validateModeFromEnv, KNOWN_SERVER_EVENT_TYPES, REQUIRED_FIELDS } from './appServerEventValidation.js'
import { AppServerNormalizer } from './appServerNormalizer.js'

/**
 * B2（深挖方案 docs/testing/deep-bug-hunting-strategy.md）：内核 normalizer 出口 fail-closed 自校验。
 *   - validateServerEvent 对每个 union 成员的合法样本放行、对漏字段/错 type/非对象拦截；
 *   - 集成：normalizer 在 validateEvents:'throw' 下喂代表性原始帧，产出恒合约（回归网）；
 *   - off（prod 默认）不校验、绝不 throw。
 */

// 每个 v1 ServerEvent union 成员的最小合法样本（满足 REQUIRED_FIELDS）。
// 刻意手写而非从 REQUIRED_FIELDS 派生：手写样本是对「REQUIRED_FIELDS 是否真匹配 union」的**独立**交叉校验，
// 派生就退化成自我循环、失去发现字段表错配的能力。与 host-protocol 侧 app-server-v1-fuzz 的 VALID_SAMPLES 跨包
// 各一份同理（内核 fork 不能 import host-protocol）。
const VALID_SAMPLES: Record<string, Record<string, unknown>> = {
  assistant_text: { type: 'assistant_text', text: 'x', messageId: 'm' },
  assistant_thinking: { type: 'assistant_thinking', text: 'x', messageId: 'm', blockIndex: 0 },
  partial_assistant_text: { type: 'partial_assistant_text', messageId: 'm', blockIndex: 0, delta: 'd', accumulated: 'a' },
  partial_assistant_thinking: { type: 'partial_assistant_thinking', messageId: 'm', blockIndex: 0, delta: 'd', accumulated: 'a' },
  tool_use: { type: 'tool_use', toolUseId: 't', name: 'Bash', input: {} },
  tool_result: { type: 'tool_result', toolUseId: 't', result: 'ok', isError: false },
  tool_progress: { type: 'tool_progress', toolUseId: 't', chunk: 'c' },
  result: { type: 'result', subtype: 'success', durationMs: 1, isError: false },
  api_retry: { type: 'api_retry' },
  error: { type: 'error', code: 'E', message: 'm', fatal: false },
  permission_request: { type: 'permission_request', requestId: 'r', toolName: 'Bash', toolUseId: 't', input: {} },
  permission_cancel: { type: 'permission_cancel', requestId: 'r', reason: 'aborted' },
  system_init: { type: 'system_init', sessionId: 's', model: 'm', tools: [], slashCommands: [] },
  subagent_update: { type: 'subagent_update', rootToolUseId: 'r', entries: [] },
  hook_event: { type: 'hook_event', data: {} },
  task_notification: { type: 'task_notification', taskId: 't', status: 'done' },
  token_usage: { type: 'token_usage', data: {} },
  api_usage: { type: 'api_usage', usage: { inputTokens: 1, outputTokens: 2 } },
  subactivity: { type: 'subactivity', source: 'bash', elapsedMs: 0, lastActivityAt: 0 },
  error_notice: { type: 'error_notice', code: 'E', severity: 'error', message: 'm' },
  session_status: { type: 'session_status', status: 'compacting' },
  kernel_trace: { type: 'kernel_trace', traceId: 't', method: 'GET', urlHost: 'h', urlPath: '/p', latencyMs: 0, attempt: 1, startedAtMs: 0 },
  ade_capabilities: { type: 'ade_capabilities', multimodal: 'supported' },
  image_context: { type: 'image_context', sourceMessageId: 'm', status: 'parsed', text: 'description' },
  session_changes: { type: 'session_changes', snapshot: {} },
  domain_knowledge_status: { type: 'domain_knowledge_status', directory: '/tmp/dk', status: 'loaded', entryFiles: [], totalMarkdownFiles: 1, truncated: false },
  domain_knowledge_read: { type: 'domain_knowledge_read', filePath: 'README.md' },
  skills_status: { type: 'skills_status', directories: ['/tmp/skills'], status: 'loaded', skills: [], totalSkills: 0, truncated: false, warnings: [] },
  skill_invoked: { type: 'skill_invoked', name: 'demo', skillDir: '/tmp/skills/demo', skillFile: '/tmp/skills/demo/SKILL.md', trigger: 'model' },
  submit_result_candidate: { type: 'submit_result_candidate', files: [] },
  submit_result_failed: { type: 'submit_result_failed', reason: 'invalid' },
  turn_accepted: { type: 'turn_accepted', logId: 'log-1', runId: 'run-1' },
  turn_finished: { type: 'turn_finished', runId: 'run-1', status: 'completed' },
}

describe('validateServerEvent · 合法样本放行', () => {
  it('VALID_SAMPLES 覆盖全部已知事件类型（防 union 漂移漏样本）', () => {
    expect(Object.keys(VALID_SAMPLES).sort()).toEqual([...KNOWN_SERVER_EVENT_TYPES].sort())
  })

  it('REQUIRED_FIELDS 对每个 KNOWN type 都有条目（防 `?? []` 软缺口：新增 type 漏填字段表则只校验 type）', () => {
    for (const t of KNOWN_SERVER_EVENT_TYPES as ReadonlySet<string>) {
      expect(t in REQUIRED_FIELDS, `REQUIRED_FIELDS 缺 "${t}" 条目`).toBe(true)
    }
  })

  for (const [type, sample] of Object.entries(VALID_SAMPLES)) {
    it(`${type} 合法样本 → null`, () => {
      expect(validateServerEvent(sample)).toBeNull()
    })
  }
})

describe('validateServerEvent · 不合约拦截', () => {
  it('非对象 / null / 数组', () => {
    expect(validateServerEvent(null)).not.toBeNull()
    expect(validateServerEvent('str')).not.toBeNull()
    expect(validateServerEvent([])).not.toBeNull()
  })

  it('缺 type / type 非字符串', () => {
    expect(validateServerEvent({})).not.toBeNull()
    expect(validateServerEvent({ type: 123 })).not.toBeNull()
  })

  it('unknown type（含 typo）', () => {
    expect(validateServerEvent({ type: 'tool__use', toolUseId: 't', name: 'x', input: {} })).toMatch(/unknown event type/)
  })

  it('漏 load-bearing 必填字段', () => {
    // tool_use 缺 toolUseId
    expect(validateServerEvent({ type: 'tool_use', name: 'x', input: {} })).toMatch(/toolUseId/)
    // assistant_text 缺 messageId
    expect(validateServerEvent({ type: 'assistant_text', text: 'x' })).toMatch(/messageId/)
    // permission_request 缺 requestId（appServerTurnRunner 直发的 wire 形必填字段）
    expect(validateServerEvent({ type: 'permission_request', toolName: 'Bash', toolUseId: 't', input: {} })).toMatch(/requestId/)
  })

  it('必填字段类型错误', () => {
    // tool_result.isError 应为 boolean
    expect(validateServerEvent({ type: 'tool_result', toolUseId: 't', result: 'r', isError: 'no' })).toMatch(/isError/)
    // result.durationMs 应为 number
    expect(validateServerEvent({ type: 'result', subtype: 's', durationMs: '1', isError: false })).toMatch(/durationMs/)
    // system_init.tools 应为 array
    expect(validateServerEvent({ type: 'system_init', sessionId: 's', model: 'm', tools: 'x', slashCommands: [] })).toMatch(/tools/)
  })
})

describe('validateModeFromEnv', () => {
  it('默认 off；throw/warn 显式解析；其余落 off', () => {
    expect(validateModeFromEnv({})).toBe('off')
    expect(validateModeFromEnv({ LOOM_APP_SERVER_VALIDATE_EVENTS: 'throw' })).toBe('throw')
    expect(validateModeFromEnv({ LOOM_APP_SERVER_VALIDATE_EVENTS: 'warn' })).toBe('warn')
    expect(validateModeFromEnv({ LOOM_APP_SERVER_VALIDATE_EVENTS: 'bogus' })).toBe('off')
  })
})

describe('normalizer 出口在 throw 模式下产出恒合约（回归网）', () => {
  // 代表性原始 SDKMessage 帧，覆盖多种产出事件。throw 模式下任一不合约即 throw。
  const FRAMES: Record<string, unknown>[] = [
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'hi' }] } },
    { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'result', subtype: 'success', duration_ms: 5, is_error: false },
    { type: 'token_usage', data: { current: 1 } },
    { type: 'api_usage', usage: { input_tokens: 1, output_tokens: 2 } },
    { type: 'tool_progress', tool_use_id: 'tu1', output: 'partial', tool_name: 'Bash' },
    { type: 'system', subtype: 'init', session_id: 's1', model: 'claude', tools: ['Bash'], slash_commands: [] },
    // normalizeErrorNotice 读 raw.error_code（非 code）；用真实字段名才真正验到 code 透传（review #2，原 code 走 fallback 'unknown' 假通过）
    { type: 'system', subtype: 'error_notice', error_code: 'auth', severity: 'error', message: 'expired' },
    { type: 'kernel_trace', trace_id: 'tr1', method: 'POST', url_host: 'api', url_path: '/v1', status_code: 200, latency_ms: 12, attempt: 1, started_at_ms: 1000 },
  ]

  it('feed 代表性帧 → 不 throw，且每个产出事件 validateServerEvent === null', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, validateEvents: 'throw' })
    for (const frame of FRAMES) {
      const out = n.process(frame) // throw 模式：内部已逐个校验，不合约即 throw
      for (const ev of out) expect(validateServerEvent(ev)).toBeNull()
    }
  })

  it('error_notice 可选终态字段只在类型正确时归一化为 camelCase', () => {
    const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, validateEvents: 'throw' })
    expect(n.process({
      type: 'system',
      subtype: 'error_notice',
      error_code: 'llm_tunnel_internal_error',
      severity: 'critical',
      message: 'token=sk-ABC123',
      terminal: true,
      diagnostic_id: '5bb7f8be2bde4f099028dd6244d7fe41',
    })[0]).toMatchObject({
      type: 'error_notice',
      terminal: true,
      diagnosticId: '5bb7f8be2bde4f099028dd6244d7fe41',
    })

    for (const diagnosticId of [123, 'raw backend text']) {
      const invalid = n.process({
        type: 'system', subtype: 'error_notice', error_code: 'E', severity: 'warning', message: 'm',
        terminal: 'true', diagnostic_id: diagnosticId,
      })[0] as Record<string, unknown>
      expect('terminal' in invalid).toBe(false)
      expect('diagnosticId' in invalid).toBe(false)
    }
  })
})

// codex R3 P2：session_status.status 是「必填但可为 null」。缺字段的帧到了原生宿主会被
// DTO 反序列化成 status=null，translator 把它当成明确的压缩结束——在压缩仍进行时谎报结束。
describe('session_status.status 必填但可为 null', () => {
  it('显式 null 合法（压缩结束帧）', () => {
    expect(validateServerEvent({ type: 'session_status', status: null })).toBeNull()
  })
  it('字符串合法（含未知扩值）', () => {
    expect(validateServerEvent({ type: 'session_status', status: 'compacting' })).toBeNull()
    expect(validateServerEvent({ type: 'session_status', status: 'some_future_state' })).toBeNull()
  })
  it('缺字段判非法（不能与显式 null 混同）', () => {
    expect(validateServerEvent({ type: 'session_status' })).not.toBeNull()
  })
  it('非字符串非 null 判非法', () => {
    expect(validateServerEvent({ type: 'session_status', status: 42 })).not.toBeNull()
  })
})
