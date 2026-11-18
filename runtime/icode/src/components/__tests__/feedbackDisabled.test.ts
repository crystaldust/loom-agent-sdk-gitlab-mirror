import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { readFileSync } from 'fs'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'

ensureBootstrapMacro()

const originalAnthropicApiKey = process.env.LOOM_API_API_KEY
beforeAll(() => {
  process.env.LOOM_API_API_KEY = 'sk-ant-feedback-disabled-test-token'
})

afterAll(() => {
  if (originalAnthropicApiKey === undefined) {
    delete process.env.LOOM_API_API_KEY
  } else {
    process.env.LOOM_API_API_KEY = originalAnthropicApiKey
  }
})

// LOOM PATCH 守护（隐私/品牌护栏）：手动 /feedback 报告会包含用户反馈、
// normalizeMessagesForAPI 后的当前会话 transcript、原始 JSONL transcript、子 agent
// transcript、lastApiRequest 和环境信息。织灵文案已经告知用户由 Loom 使用反馈，
// 因此该出口不能继续把报告 POST 给 Anthropic 的 Claude CLI feedback API。
// 本测试钉死：submitFeedback 永不发起 axios.post，恒返回 { success: false }。
// 若未来恢复上游上传链路，本测试立即变红。

let postCalls = 0
const post = async () => {
  postCalls++
  // 万一短路被移除，这个假响应会让函数误以为上传成功——放大测试失败信号。
  return { status: 200, data: { feedback_id: 'should-never-be-reached' } }
}

mock.module('axios', () => ({
  default: { post, isCancel: () => false, isAxiosError: () => false },
  post,
  isCancel: () => false,
  isAxiosError: () => false,
}))

const { submitFeedback } = await import('../Feedback.js')
const feedbackSource = readFileSync(new URL('../Feedback.tsx', import.meta.url), 'utf-8')
const feedbackSurveySource = readFileSync(
  new URL('../FeedbackSurvey/FeedbackSurvey.tsx', import.meta.url),
  'utf-8',
)
const replSource = readFileSync(new URL('../../screens/REPL.tsx', import.meta.url), 'utf-8')
const promptsSource = readFileSync(new URL('../../constants/prompts.ts', import.meta.url), 'utf-8')
const macroSource = readFileSync(new URL('../../bootstrapMacro.ts', import.meta.url), 'utf-8')
const guideAgentSource = readFileSync(
  new URL('../../tools/AgentTool/built-in/claudeCodeGuideAgent.ts', import.meta.url),
  'utf-8',
)
const apiErrorsSource = readFileSync(new URL('../../services/api/errors.ts', import.meta.url), 'utf-8')
const toolErrorMessageSource = readFileSync(
  new URL('../messages/UserToolResultMessage/UserToolErrorMessage.tsx', import.meta.url),
  'utf-8',
)

function decodeInlineSourceMap(source: string): string {
  const match = source.match(/sourceMappingURL=data:application\/json;charset=utf-8;base64,([A-Za-z0-9+/=]+)/)
  expect(match).not.toBeNull()
  return Buffer.from(match![1], 'base64').toString('utf-8')
}

describe('submitFeedback (LOOM PATCH: disabled — no /feedback egress to Anthropic)', () => {
  test('never POSTs the feedback report and always returns { success: false }', async () => {
    const result = await submitFeedback({
      latestAssistantMessageId: 'msg-1',
      message_count: 1,
      datetime: '2026-06-29T00:00:00.000Z',
      description: 'feedback body',
      platform: 'darwin',
      gitRepo: false,
      version: 'test',
      transcript: [],
      rawTranscriptJsonl: '{"type":"user","text":"secret"}',
      subagentTranscripts: {
        agent: [],
      },
    })

    expect(result).toEqual({ success: false })
    expect(postCalls).toBe(0)
  })

  test('UI submit path stops before collecting transcripts or generating issue title', () => {
    const guardIndex = feedbackSource.indexOf('if (isFeedbackUploadDisabled())')
    expect(guardIndex).toBeGreaterThan(-1)
    expect(guardIndex).toBeLessThan(feedbackSource.indexOf('loadAllSubagentTranscriptsFromDisk()'))
    expect(guardIndex).toBeLessThan(feedbackSource.indexOf('generateTitle(description'))
  })

  test('disabled feedback/share flows are not advertised through active UI or prompts', () => {
    expect(feedbackSurveySource).not.toContain('"/feedback"')
    expect(feedbackSurveySource).not.toContain('Use /issue to report model behavior issues.')
    expect(replSource).not.toContain("const command = '/feedback'")
    expect(promptsSource).not.toContain('/share')
    expect(promptsSource).not.toContain('/issue for model-related problems')
    expect(promptsSource).not.toContain('MACRO.ISSUES_EXPLAINER')
    expect(macroSource).not.toContain('https://github.com/anthropics/claude-code/issues')
    expect(guideAgentSource).not.toContain('use /feedback')
    expect(apiErrorsSource).not.toContain('Run /share')
    expect(toolErrorMessageSource).not.toContain('/feedback if incorrect')
  })

  test('disabled feedback/share flows are not retained in inline source maps', () => {
    const decodedSourceMaps = [
      decodeInlineSourceMap(feedbackSurveySource),
      decodeInlineSourceMap(replSource),
      decodeInlineSourceMap(toolErrorMessageSource),
    ].join('\n')

    const residues = [
      '/feedback',
      'onRequestFeedback',
      "const command = '/feedback'",
      'didAutoRunIssueRef',
      'useDebouncedDigitInput',
      'Run /share',
      '/feedback if incorrect',
    ].filter(needle => decodedSourceMaps.includes(needle))

    expect(residues).toEqual([])
  })
})
