import { describe, it, expect } from 'bun:test'
import { buildTraceId } from '../AdeSubsessionTool.js'
import { runInThread, setThreadSessionId, clearThreadSessionId } from '../../../bootstrap/threadContext.js'
import { withEnv } from './testHelpers.js'

/**
 * traceId 统一为 UUID v4 去横线（32 位小写 hex，企业 trace 规范，2026-07-10 定），
 * 与 HTTP 出站的 X-Trace-Id（md5 hex）同形。
 *
 * 历史格式 <宿主会话 id|standalone>-<8 位随机段> 已废弃：会话归因不再编进 traceId 前缀
 * （server→client 反查走客户端会话日志的 trace= 字段），故无论宿主上下文（thread / env /
 * 裸跑）如何，traceId 恒为 32 位 hex —— 不得再受 LOOM_SESSION_ID / thread session id 影响。
 */

// 去横线后 v4 特征位仍可查：第 13 位恒 '4'（version），第 17 位 ∈ [89ab]（variant）
const UUID_V4 = /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/

// withEnv 共享自 testHelpers.ts（原本地第 3 份拷贝，2026-07-10 去重）

describe('buildTraceId — UUID v4 去横线（32 位 hex，不带宿主会话前缀）', () => {
  it('格式为去横线 UUID v4（无 "-"，32 位小写 hex）', () => {
    const id = buildTraceId()
    expect(id).toMatch(UUID_V4)
    expect(id).not.toContain('-')
    expect(id.length).toBe(32)
  })

  it('thread 上下文 / env 都不进 traceId（daemon 与 legacy 路径同一格式）', () => {
    withEnv({ LOOM_SESSION_ID: 'host-sess-9', ICODE_SESSION_ID: undefined }, () => {
      try {
        setThreadSessionId('t1', 'tab-session-9')
        expect(runInThread({ threadId: 't1' }, () => buildTraceId())).toMatch(UUID_V4)
        expect(buildTraceId()).toMatch(UUID_V4)
      } finally {
        clearThreadSessionId('t1')
      }
    })
  })

  it('每次调用唯一（同 thread 内多次 KB/子会话调用可区分）', () => {
    expect(buildTraceId()).not.toBe(buildTraceId())
  })
})
