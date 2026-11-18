import { afterEach, describe, expect, it } from 'bun:test'
import {
  clearThreadSessionId,
  runInThread,
  setThreadSessionId,
} from '../../bootstrap/threadContext.js'
import { ADVISOR_TOOL_INSTRUCTIONS } from '../../utils/advisor.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import {
  buildOutboundSystemPrompt,
  buildSystemPromptBlocks,
  getExtraBodyParams,
} from './claude.js'

// 这些 env 参与 resolveHostSessionId 的兜底链；逐测试改写后必须复原，避免污染真实环境 / 其它用例。
const ENV_KEYS = [
  'LOOM_EXTRA_BODY',
  'LOOM_SESSION_ID',
  'ICODE_SESSION_ID',
] as const
const originalEnv = Object.fromEntries(
  ENV_KEYS.map(k => [k, process.env[k]]),
) as Record<(typeof ENV_KEYS)[number], string | undefined>

function clearSessionEnv(): void {
  for (const k of ENV_KEYS) delete process.env[k]
}

afterEach(() => {
  for (const k of ENV_KEYS) {
    const original = originalEnv[k]
    if (original === undefined) {
      delete process.env[k]
    } else {
      process.env[k] = original
    }
  }
  clearThreadSessionId('thread-1')
})

describe('getExtraBodyParams', () => {
  it('adds the daemon thread host session id when no explicit extra body session_id exists', () => {
    clearSessionEnv()
    setThreadSessionId('thread-1', 'host-session-1')

    const params = runInThread({ threadId: 'thread-1' }, () =>
      getExtraBodyParams(),
    )

    expect(params.session_id).toBe('host-session-1')
  })

  it('overrides a frozen daemon-env extra body session_id with the per-thread host id (shared daemon, IntelliJ/VS)', () => {
    // 共享 daemon 在 spawn 期把首个 tab 的 session_id 冻结进 LOOM_EXTRA_BODY；
    // 当前 tab 的 per-thread host id 必须覆盖它，否则所有 tab 都上报首个 tab 的 id。
    clearSessionEnv()
    process.env.LOOM_EXTRA_BODY = JSON.stringify({
      session_id: 'first-tab-frozen',
      existing: true,
    })
    setThreadSessionId('thread-1', 'host-session-1')

    const params = runInThread({ threadId: 'thread-1' }, () =>
      getExtraBodyParams(),
    )

    expect(params).toMatchObject({
      session_id: 'host-session-1',
      existing: true,
    })
  })

  it('keeps an explicit extra body session_id when there is no thread context (standalone / non-daemon)', () => {
    clearSessionEnv()
    process.env.LOOM_EXTRA_BODY = JSON.stringify({
      session_id: 'standalone-session',
      existing: true,
    })

    // No runInThread wrapper — standalone CLI / non-daemon spawn carries its session via env.
    const params = getExtraBodyParams()

    expect(params).toMatchObject({
      session_id: 'standalone-session',
      existing: true,
    })
  })

  it('falls back to LOOM_SESSION_ID outside any thread context (verifyApiKey / countTokens)', () => {
    clearSessionEnv()
    process.env.LOOM_SESSION_ID = 'env-loom-session'

    // No runInThread wrapper — simulates an out-of-ALS-context request.
    const params = getExtraBodyParams()

    expect(params.session_id).toBe('env-loom-session')
  })

  it('injects no session_id when neither thread context nor env is set', () => {
    clearSessionEnv()

    const params = getExtraBodyParams()

    expect('session_id' in params).toBe(false)
  })

  it('skips an empty-string host session id instead of injecting session_id:""', () => {
    clearSessionEnv()
    setThreadSessionId('thread-1', '')

    const params = runInThread({ threadId: 'thread-1' }, () =>
      getExtraBodyParams(),
    )

    expect('session_id' in params).toBe(false)
  })

  it('overrides a null placeholder extra body session_id with the host id', () => {
    clearSessionEnv()
    process.env.LOOM_EXTRA_BODY = JSON.stringify({ session_id: null })
    setThreadSessionId('thread-1', 'host-session-1')

    const params = runInThread({ threadId: 'thread-1' }, () =>
      getExtraBodyParams(),
    )

    expect(params.session_id).toBe('host-session-1')
  })
})

describe('outbound identity system prompt', () => {
  it('keeps the identity prompt last in the API request body after advisor instructions', () => {
    const requestBody = {
      system: buildSystemPromptBlocks(
        buildOutboundSystemPrompt({
          systemPrompt: asSystemPrompt(['BASE', 'LOOM_ID']),
          attributionHeader: '',
          cliSystemPromptPrefix: '',
          trailingSystemPrompts: [ADVISOR_TOOL_INSTRUCTIONS],
          identitySystemPrompt: 'LOOM_ID',
        }),
        false,
      ),
    }
    const outboundText = requestBody.system.map(block => block.text).join('\n\n')

    expect(outboundText).toContain(ADVISOR_TOOL_INSTRUCTIONS)
    expect(outboundText.endsWith('LOOM_ID')).toBe(true)
    expect(outboundText.indexOf(ADVISOR_TOOL_INSTRUCTIONS)).toBeLessThan(
      outboundText.lastIndexOf('LOOM_ID'),
    )
  })
})
