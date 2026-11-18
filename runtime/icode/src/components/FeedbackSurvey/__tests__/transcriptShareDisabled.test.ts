import { describe, expect, mock, test } from 'bun:test'
import { ensureBootstrapMacro } from '../../../bootstrapMacro.js'

ensureBootstrapMacro()

// LOOM PATCH 守护（隐私/品牌护栏）：织灵是 Loom 的企业级 fork，绝不向
// Anthropic 上报用户会话 transcript。上游 "session 质量调查 → 分享 transcript"
// 链路的三个入口（feedback survey / memory survey / frustration）唯一的网络出口是
// submitTranscriptShare → POST https://api.anthropic.com/api/claude_code_shared_session_transcripts
// （归一化 transcript + 原始 JSONL + 子 agent transcript）。本测试钉死该出口被
// fail-closed 无条件短路：永不发起 POST，永远返回 { success: false }。
// 若未来重构移除 submitTranscriptShare.ts 顶部的 LOOM PATCH 早退，本测试立即变红。

let postCalls = 0
const post = async () => {
  postCalls++
  // 万一短路被移除，这个假响应会让函数误以为上传成功——放大测试失败信号。
  return { status: 200, data: { transcript_id: 'should-never-be-reached' } }
}
mock.module('axios', () => ({
  default: { post, isAxiosError: () => false },
  post,
  isAxiosError: () => false,
}))

const { submitTranscriptShare } = await import('../submitTranscriptShare.js')

describe('submitTranscriptShare (LOOM PATCH: disabled — no transcript egress to Anthropic)', () => {
  test('never POSTs the transcript and always returns { success: false }', async () => {
    const result = await submitTranscriptShare(
      [],
      'good_feedback_survey',
      'guard-test-appearance-id',
    )
    expect(result).toEqual({ success: false })
    expect(postCalls).toBe(0)
  })

  test('stays fail-closed for every transcript-share trigger', async () => {
    for (const trigger of [
      'bad_feedback_survey',
      'good_feedback_survey',
      'frustration',
      'memory_survey',
    ] as const) {
      const result = await submitTranscriptShare([], trigger, 'guard-test-id')
      expect(result).toEqual({ success: false })
    }
    expect(postCalls).toBe(0)
  })
})
