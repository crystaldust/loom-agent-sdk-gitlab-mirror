import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PersistedTurn } from '../../src/types.js'
import { mockAppDesign } from '../../examples/electron/diagram-mock.js'
import { ResultHistory, type ResolvedQuestionRecord } from '../../examples/electron/result-history.js'
import { writePrivateJsonFile } from '../../examples/electron/settings.js'

function withHistoryDir(fn: (root: string, history: ResultHistory) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-result-history-')))
  try {
    fn(root, new ResultHistory(root))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const sampleQuestion: ResolvedQuestionRecord = {
  interactionId: 'int-goal-1',
  questions: [{
    id: 'goal',
    header: '派单目标',
    question: '是否改为值班员确认后派单？',
    multiSelect: false,
    options: [
      { label: '由值班员确认', description: '增加人工确认环节' },
      { label: '取消本次变更', description: '保持原自动派单设计' },
    ],
  }],
  answers: { goal: '由值班员确认' },
  goalChangeDetails: [{
    label: '由值班员确认',
    changes: [{
      before: { id: 'g1', source: '原需求', condition: '信息完整', acceptance: '自动派单' },
      after: { id: 'g1', source: '新需求', condition: '信息完整', acceptance: '值班员确认后派单' },
    }],
  }],
  timestamp: 1797330000000,
}

function makeTurn(runId: string, status: PersistedTurn['status'] = 'completed'): PersistedTurn {
  return {
    runId,
    status,
    startedAt: '2026-12-15T10:00:00.000Z',
    completedAt: '2026-12-15T10:00:05.000Z',
    messages: [
      { messageId: `${runId}-u`, role: 'user', text: '修改派单流程', timestamp: 1797329999000 },
      { messageId: `${runId}-a`, role: 'assistant', text: '已完成修改', timestamp: 1797330005000 },
    ],
  }
}

describe('ResultHistory 已答提问卡持久化与多账号隔离', () => {
  it('同一 runId 内增量合并保存已答提问卡与最终双图结果，互不覆盖且幂等去重', () => withHistoryDir((_root, history) => {
    const sessionId = 'drawing-session-1'
    const userId = 'account-alpha'
    const runId = 'run-with-question-and-diagram'

    history.save(sessionId, userId, runId, { resolvedQuestion: sampleQuestion })
    // 重复保存同一 interactionId 应更新而非重复追加
    history.save(sessionId, userId, runId, { resolvedQuestion: sampleQuestion })
    // 轮次结束保存双图时不得冲掉同轮已保存的提问卡
    history.save(sessionId, userId, runId, { data: mockAppDesign, skillRestrictions: { 'find-team': 'unavailable' } })

    const [restored] = history.withResults(sessionId, userId, [makeTurn(runId, 'completed')])
    expect(restored.resolvedQuestions).toEqual([sampleQuestion])
    expect(restored.diagram?.data.title).toBe(mockAppDesign.title)
    expect(restored.diagram?.skillRestrictions).toEqual({ 'find-team': 'unavailable' })
  }))

  it('轮次被取消或失败时仍恢复该轮已回答的提问卡，但不挂载未完成轮次的图稿', () => withHistoryDir((_root, history) => {
    const sessionId = 'drawing-session-cancel'
    const userId = 'account-alpha'
    const runId = 'run-cancelled'
    const cancelQuestion: ResolvedQuestionRecord = {
      ...sampleQuestion,
      interactionId: 'int-cancel-1',
      answers: { goal: '取消本次变更' },
    }

    history.save(sessionId, userId, runId, { resolvedQuestion: cancelQuestion })
    history.save(sessionId, userId, runId, { data: mockAppDesign })

    const [cancelledTurn] = history.withResults(sessionId, userId, [makeTurn(runId, 'cancelled')])
    expect(cancelledTurn.resolvedQuestions).toEqual([cancelQuestion])
    expect(cancelledTurn.diagram).toBeUndefined()
  }))

  it('严格按 userId SHA-256 目录隔离问答卡与删除操作，磁盘目录不含明文 userId，且兼容旧格式文件', () => withHistoryDir((root, history) => {
    const sessionId = 'shared-session-id'
    const runId = 'shared-run-id'
    const qUserA: ResolvedQuestionRecord = { ...sampleQuestion, interactionId: 'int-a', answers: { goal: '由值班员确认' } }
    const qUserB: ResolvedQuestionRecord = { ...sampleQuestion, interactionId: 'int-b', answers: { goal: '取消本次变更' } }

    history.save(sessionId, 'alice-secret-id', runId, { resolvedQuestion: qUserA })
    history.save(sessionId, 'bob-secret-id', runId, { resolvedQuestion: qUserB })

    // 磁盘顶层目录仅含 SHA-256 摘要，不落盘明文 userId
    const topDirs = readdirSync(root)
    expect(topDirs).toHaveLength(2)
    expect(topDirs.some(name => name.includes('alice') || name.includes('bob'))).toBe(false)

    // 不同 userId 与默认空间（undefined）互不可见
    expect(history.withResults(sessionId, 'alice-secret-id', [makeTurn(runId)])[0].resolvedQuestions).toEqual([qUserA])
    expect(history.withResults(sessionId, 'bob-secret-id', [makeTurn(runId)])[0].resolvedQuestions).toEqual([qUserB])
    expect(history.withResults(sessionId, undefined, [makeTurn(runId)])[0].resolvedQuestions).toBeUndefined()

    // 删除 alice 的会话历史不影响 bob
    history.delete(sessionId, 'alice-secret-id')
    expect(history.withResults(sessionId, 'alice-secret-id', [makeTurn(runId)])[0].resolvedQuestions).toBeUndefined()
    expect(history.withResults(sessionId, 'bob-secret-id', [makeTurn(runId)])[0].resolvedQuestions).toEqual([qUserB])

    // 兼容旧版 legacy projectAction 单字段文件
    const legacyDir = join(root, 'default')
    const crypto = require('node:crypto')
    const sHash = crypto.createHash('sha256').update('legacy-s', 'utf8').digest('hex')
    const rHash = crypto.createHash('sha256').update('legacy-r', 'utf8').digest('hex')
    writePrivateJsonFile(join(legacyDir, sHash, `${rHash}.json`), { projectAction: 'project.create.open' })
    const [legacyTurn] = history.withResults('legacy-s', undefined, [makeTurn('legacy-r')])
    expect(legacyTurn.hostActions?.kind).toBe('host-action.create-project')
  }))
})
