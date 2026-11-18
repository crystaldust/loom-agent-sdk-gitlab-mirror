import { describe, expect, it } from 'bun:test'

import type { Message } from '../types/message.js'
import { AppServerNormalizer } from './appServerNormalizer.js'
import { buildDaemonTokenUsageFrame } from './appServerTurnRunner.js'

// daemon（app-server）路径没有 legacy --print 的 autoCompact 每轮 stdout token_usage emit，
// 靠 turn 结束补发一帧扁平 token_usage 快照刷新 ContextMeter。守两件事：
// 1) 帧是「扁平」形状（normalizer 读顶层 current/threshold；若误写成嵌套 {type,data} → current=0）；
// 2) GLM/千问等 openai 兼容代理 usage 输入侧全 0 时，current 走估算兜底为非 0（不再卡 0 假象）。

const MODEL = 'glm5_1_int4_awq'

function glmAssistant(text: string): Message {
  return {
    type: 'assistant',
    message: {
      id: 'm_glm',
      model: MODEL,
      content: [{ type: 'text', text }],
      // openai 兼容代理签名：输入侧全 0，output 非 0
      usage: {
        input_tokens: 0,
        output_tokens: 40,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    },
  } as unknown as Message
}

function normalizeFrame(frame: Record<string, unknown>) {
  const n = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {} })
  return n.process(frame).find(e => e.type === 'token_usage') as
    | { type: 'token_usage'; data: { current: number; threshold: number; phase?: string } }
    | undefined
}

describe('daemon per-turn token_usage 帧（GLM 估算兜底 → ContextMeter 非 0）', () => {
  it('GLM 签名 turn 经 normalizer 得非 0 current（扁平形状 + 估算兜底）', () => {
    const messages = [glmAssistant('x'.repeat(4000))]
    const frame = buildDaemonTokenUsageFrame(messages, MODEL, 'thread-1')

    // 顶层 type，且 current/threshold 在顶层（扁平）——嵌套形状会让 normalizer 读到 0
    expect(frame.type).toBe('token_usage')

    const ev = normalizeFrame(frame)
    expect(ev).toBeDefined()
    // GLM 输入侧全 0 → tokenCountWithEstimation 走估算兜底 → 非 0
    expect(ev!.data.current).toBeGreaterThan(0)
    expect(ev!.data.threshold).toBeGreaterThan(0)
    // daemon turn 末帧的 phase 必须经 AppServerNormalizer 透传到 v1 data
    expect(ev!.data.phase).toBe('turn_end')
  })

  it('空 messages → current 为 0（无内容不虚报）', () => {
    const frame = buildDaemonTokenUsageFrame([], MODEL, 'thread-1')
    const ev = normalizeFrame(frame)
    expect(ev).toBeDefined()
    expect(ev!.data.current).toBe(0)
  })
})
