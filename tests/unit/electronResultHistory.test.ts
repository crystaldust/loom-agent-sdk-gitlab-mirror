import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PersistedTurn } from '../../src/types.js'
import { mockAppDesign } from '../../examples/electron/diagram-mock.js'
import { ResultHistory, type ResolvedQuestionRecord } from '../../examples/electron/result-history.js'
import { PendingQuestionTracker } from '../../examples/electron/question-tracker.js'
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

  it('持久化多选提问卡的结构化 selectedLabels 与 customAnswers，避免逗号拼接与组合选项歧义', () => withHistoryDir((_root, history) => {
    const sessionId = 'multi-select-session'
    const userId = 'account-multi'
    const runId = 'run-multi-1'
    const multiQuestion = {
      interactionId: 'int-multi-notify',
      questions: [{
        id: 'channels',
        header: '通知方式',
        question: '请选择告警通知渠道',
        multiSelect: true,
        options: [
          { label: '短信' },
          { label: '邮件' },
          { label: '短信, 邮件' },
        ],
      }],
      answers: { channels: '短信, 邮件, 企业微信群' },
      selectedLabels: { channels: ['短信', '邮件'] },
      customAnswers: { channels: '企业微信群' },
      timestamp: 1797330100000,
    } as ResolvedQuestionRecord

    history.save(sessionId, userId, runId, { resolvedQuestion: multiQuestion })
    const [restored] = history.withResults(sessionId, userId, [makeTurn(runId)])
    expect(restored.resolvedQuestions).toEqual([multiQuestion])
  }))

  it('首个在途提交等待回执期间发生重载重复提交时，首个提交独占持有答案与多选信息且不被第二次提交覆盖', async () => {
    const tracker = new PendingQuestionTracker()
    const interactionId = 'int-race-dup'
    tracker.trackRequested('run-race-1', {
      interactionId,
      runId: 'run-race-1',
      kind: 'question',
      questions: [{
        id: 'channel',
        header: '通知渠道',
        question: '请选择告警通知方式',
        multiSelect: true,
        options: [{ label: '短信' }, { label: '邮件' }],
      }],
    })

    // 模拟 SessionOwner.respond 真实回执行为：首次调用进入在途 RPC，并发二次调用等待首次完成后返回 duplicate
    let releaseFirstRpc!: () => void
    const firstRpcGate = new Promise<void>(resolve => { releaseFirstRpc = resolve })
    let inFlightDelivery: Promise<{ interactionId: string; status: 'applied' }> | null = null
    let deliveredToModel: Record<string, string> | undefined
    let resolvedRecord: ResolvedQuestionRecord | undefined

    const fakeSessionRespond = async (input: { interactionId: string; kind: 'question'; answers: Record<string, string> }) => {
      if (inFlightDelivery) {
        const first = await inFlightDelivery
        return first.status === 'applied'
          ? { interactionId: input.interactionId, status: 'duplicate' as const }
          : first
      }
      inFlightDelivery = (async () => {
        await firstRpcGate
        deliveredToModel = { ...input.answers }
        resolvedRecord = tracker.resolve(interactionId, 'responded', 1797330200000)
        return { interactionId: input.interactionId, status: 'applied' as const }
      })()
      return await inFlightDelivery
    }

    // 窗口 1 提交「短信」并在途等待
    const firstSubmit = tracker.submit({
      response: { interactionId, kind: 'question', answers: { channel: '短信' } },
      rawMeta: { selectedLabels: { channel: ['短信'] }, customAnswers: {} },
      forward: () => fakeSessionRespond({ interactionId, kind: 'question', answers: { channel: '短信' } }),
    })

    // 窗口重载后在首次回执到达前再次提交「邮件」
    const secondSubmit = tracker.submit({
      response: { interactionId, kind: 'question', answers: { channel: '邮件' } },
      rawMeta: { selectedLabels: { channel: ['邮件'] }, customAnswers: { channel: '补充邮件抄送' } },
      forward: () => fakeSessionRespond({ interactionId, kind: 'question', answers: { channel: '邮件' } }),
    })

    releaseFirstRpc()
    const [receipt1, receipt2] = await Promise.all([firstSubmit, secondSubmit])
    expect(receipt1.status).toBe('applied')
    expect(receipt2.status).toBe('duplicate')
    expect(deliveredToModel).toEqual({ channel: '短信' })
    expect(resolvedRecord?.answers).toEqual({ channel: '短信' })
    expect(resolvedRecord?.selectedLabels).toEqual({ channel: ['短信'] })
    expect(resolvedRecord?.customAnswers).toBeUndefined()

    // 若首次提交本身失败抛错（未生效），锁释放后后续重试提交应可正常接管
    const retryInteractionId = 'int-retry-after-fail'
    tracker.trackRequested('run-race-2', {
      interactionId: retryInteractionId,
      runId: 'run-race-2',
      kind: 'question',
      questions: [{
        id: 'channel',
        question: '请选择告警通知方式',
        options: [{ label: '短信' }, { label: '邮件' }],
      }],
    })
    await expect(tracker.submit({
      response: { interactionId: retryInteractionId, kind: 'question', answers: { channel: '短信' } },
      rawMeta: { selectedLabels: { channel: ['短信'] } },
      forward: async () => { throw new Error('RPC transient failure') },
    })).rejects.toThrow('RPC transient failure')

    let retryResolved: ResolvedQuestionRecord | undefined
    const retryReceipt = await tracker.submit({
      response: { interactionId: retryInteractionId, kind: 'question', answers: { channel: '邮件' } },
      rawMeta: { selectedLabels: { channel: ['邮件'] } },
      forward: async () => {
        retryResolved = tracker.resolve(retryInteractionId, 'responded', 1797330300000)
        return { interactionId: retryInteractionId, status: 'applied' }
      },
    })
    expect(retryReceipt.status).toBe('applied')
    expect(retryResolved?.answers).toEqual({ channel: '邮件' })
    expect(retryResolved?.selectedLabels).toEqual({ channel: ['邮件'] })
  })

  it('直接通过 SDK respond 提交 string[] 数组形式多选答案且未传展示元数据时，完整保留答案与结构化选项而不丢失', async () => {
    const tracker = new PendingQuestionTracker()
    const interactionId = 'int-sdk-string-array'
    tracker.trackRequested('run-array-1', {
      interactionId,
      runId: 'run-array-1',
      kind: 'question',
      questions: [{
        id: 'channels',
        header: '通知方式',
        question: '请选择告警通知渠道',
        multiSelect: true,
        options: [
          { label: '短信' },
          { label: '邮件' },
          { label: '短信, 邮件' },
        ],
      }],
    })

    let resolved: ResolvedQuestionRecord | undefined
    const receipt = await tracker.submit({
      response: {
        interactionId,
        kind: 'question',
        answers: { channels: ['短信', '邮件', '企业微信群'] },
      },
      forward: async () => {
        resolved = tracker.resolve(interactionId, 'responded', 1797330400000)
        return { interactionId, status: 'applied' }
      },
    })

    expect(receipt.status).toBe('applied')
    expect(resolved?.answers).toEqual({ channels: '短信, 邮件, 企业微信群' })
    expect(resolved?.selectedLabels).toEqual({ channels: ['短信', '邮件'] })
    expect(resolved?.customAnswers).toEqual({ channels: '企业微信群' })

    // 只传部分展示元数据（如仅传 selectedLabels 未传 customAnswers，无论是 string[] 还是逗号拼接 string），均须独立补齐缺失的 customAnswers
    for (const [subId, rawAnswer] of [
      ['int-partial-meta-arr', ['短信', '企业微信群']],
      ['int-partial-meta-str', '短信, 企业微信群'],
    ] as const) {
      tracker.trackRequested('run-partial-meta', {
        interactionId: subId,
        runId: 'run-partial-meta',
        kind: 'question',
        questions: [{
          id: 'channels',
          question: '请选择告警通知渠道',
          multiSelect: true,
          options: [{ label: '短信' }, { label: '邮件' }],
        }],
      })
      let partialResolved: ResolvedQuestionRecord | undefined
      await tracker.submit({
        response: {
          interactionId: subId,
          kind: 'question',
          answers: { channels: rawAnswer as string | string[] },
        },
        rawMeta: { selectedLabels: { channels: ['短信'] } },
        forward: async () => {
          partialResolved = tracker.resolve(subId, 'responded', 1797330500000)
          return { interactionId: subId, status: 'applied' }
        },
      })
      expect(partialResolved?.answers).toEqual({ channels: '短信, 企业微信群' })
      expect(partialResolved?.selectedLabels).toEqual({ channels: ['短信'] })
      expect(partialResolved?.customAnswers).toEqual({ channels: '企业微信群' })
    }

    // 从拼接字符串中提取自定义回答时，只剥离已确认的选项前缀，完整保留自定义文本内部原有的逗号与空格（如「1,000」）
    tracker.trackRequested('run-comma-preserve', {
      interactionId: 'int-comma-preserve',
      runId: 'run-comma-preserve',
      kind: 'question',
      questions: [{
        id: 'channels',
        question: '请选择告警通知渠道与阈值备注',
        multiSelect: true,
        options: [{ label: '短信' }, { label: '邮件' }],
      }],
    })
    let commaResolved: ResolvedQuestionRecord | undefined
    await tracker.submit({
      response: {
        interactionId: 'int-comma-preserve',
        kind: 'question',
        answers: { channels: '短信, 阈值设为 1,000 次' },
      },
      rawMeta: { selectedLabels: { channels: ['短信'] } },
      forward: async () => {
        commaResolved = tracker.resolve('int-comma-preserve', 'responded', 1797330600000)
        return { interactionId: 'int-comma-preserve', status: 'applied' }
      },
    })
    expect(commaResolved?.answers).toEqual({ channels: '短信, 阈值设为 1,000 次' })
    expect(commaResolved?.selectedLabels).toEqual({ channels: ['短信'] })
    expect(commaResolved?.customAnswers).toEqual({ channels: '阈值设为 1,000 次' })
  })
})
