import { expect, it } from 'vitest'
import {
  formatInterruptedRequests,
  retainInterruptedRequest,
  TurnToolEvidence,
  type InterruptedRequest,
} from '../../runtime/icode/src/cli/interruptedTurnEvidence.js'

it('bounds serialized continuation evidence without dropping the newest request constraint', () => {
  const latestConstraint = '最后只读核验，不得写入或重启任何服务。'
  let interruptedRequests: InterruptedRequest[] | undefined

  for (let request = 0; request < 4; request++) {
    const evidence = new TurnToolEvidence('')
    for (let tool = 0; tool < 3; tool++) {
      const toolUseId = `question-${request}-${tool}`
      const questions = Array.from({ length: 4 }, (_, index) => ({
        question: `第${index + 1}问：${'逐项核对部署结果和工作区状态'.repeat(14)}`.slice(0, 160),
      }))
      const answers = Object.fromEntries(questions.map(({ question }) => [
        question,
        '<优先保留用户已经确认的交付分支和容器运行状态>'.repeat(12).slice(0, 220),
      ]))
      evidence.recordCall({ type: 'tool_use', toolUseId, name: 'AskUserQuestion', input: { questions } })
      evidence.recordResult({ type: 'tool_result', toolUseId, result: '', isError: false }, { questions, answers })
    }

    const requestText = `请求 ${request}。${'详细检查各项生产任务和容器环境配置。'.repeat(120)}`
    interruptedRequests = retainInterruptedRequest(
      interruptedRequests,
      request === 3 ? `${requestText}\n${latestConstraint}` : requestText,
      evidence.snapshot(),
      '',
    )
  }

  const rendered = formatInterruptedRequests(interruptedRequests!)
  expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(16 * 1024)
  const wire = JSON.parse(rendered.split('\n').at(-1)!) as { interruptedRequests: InterruptedRequest[] }
  expect(wire.interruptedRequests.at(-1)).toMatchObject({
    previousUserRequest: expect.stringContaining(latestConstraint),
    requestTruncated: true,
    completedTools: expect.arrayContaining([
      expect.objectContaining({ toolUseId: expect.stringMatching(/^question-3-/) }),
    ]),
  })
  expect(wire.interruptedRequests).toContainEqual(expect.objectContaining({ toolEvidenceIncomplete: true }))
})
