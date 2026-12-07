'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { atomicSave, read, sha, workspaceFile, prepareImplementation, prepareCandidate, discoverCandidate } = require('./stage-artifacts.cjs')

const directory = 'delivery/module-development/'
const planPath = directory + 'plan.json'
const progressPath = directory + 'progress.json'
const checksPath = directory + 'implementation-checks.json'
const stages = [
  { id: 'survey', path: planPath, work: '已有经过核对的验收矩阵时先用项目调查入口写阶段计划。入口报告无缺项且需求匹配即可交付。节点实现、源码和编译核对留给实现阶段。' },
  { id: 'implementation', path: directory + 'implementation.md', work: '实现用户需求，构建或生成配置，核对实际加载并跑最小真实探针。项目入口已经交付实现索引时直接提交。' },
  { id: 'acceptance', path: progressPath, work: '按计划实际验收。已有项目批量验收入口时直接使用，逐项保存证据。进度文件由验收工具维护。阶段交接字段仅通过结构化成果工具提交，候选指南留给沉淀阶段。' },
  { id: 'consolidation', work: '从现有实现与通过报告生成可加载的候选。沿用已实测的项目入口，补写适用范围和本轮经验。' },
]

function plannedCases(workspace) {
  const { cases } = read(workspaceFile(workspace, planPath))
  if (!Array.isArray(cases) || cases.length === 0 || new Set(cases).size !== cases.length ||
      cases.some(id => typeof id !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(id))) {
    throw new Error('The acceptance plan must declare unique, runnable case IDs.')
  }
  return cases
}

function acceptance(workspace) {
  const document = read(workspaceFile(workspace, progressPath))
  if (document.version !== 1 || !document.inputs?.[planPath] ||
      Object.keys(document.inputs).length < 2 || !document.passed || Array.isArray(document.passed)) {
    throw new Error('Invalid acceptance progress.')
  }
  for (const [file, hash] of Object.entries(document.inputs)) {
    if (hash !== sha(fs.readFileSync(workspaceFile(workspace, file)))) {
      throw new Error('Acceptance inputs changed: ' + file)
    }
  }
  const cases = plannedCases(workspace)
  for (const [id, entry] of Object.entries(document.passed)) {
    const report = fs.readFileSync(workspaceFile(workspace, entry.report))
    const fields = JSON.parse(report)
    const expected = { case_id: id, mission_id: entry.mission, terminal: entry.terminal }
    if (!cases.includes(id) || !entry.mission || !entry.terminal || entry.sha256 !== sha(report) ||
        fields.passed !== true || Object.entries(expected).some(([key, value]) =>
          Object.hasOwn(fields, key) && fields[key] !== value)) {
      throw new Error('Invalid recorded result: ' + id)
    }
  }
  return { pending: cases.filter(id => !document.passed[id]), passed: document.passed }
}

function validateHandoff(workspace, stagesId, data) {
  const stage = stages.find(candidate => candidate.id === stagesId)
  if (!stage || data?.stage !== stage.id || !['complete', 'continue'].includes(data.outcome)) {
    throw new Error('Submit the current stage, outcome, and workspace-relative evidence path.')
  }
  const artifact = workspaceFile(workspace, data.path)
  if (data.outcome === 'continue') return
  if (stage.path && data.path !== stage.path) throw new Error('Expected stage artifact: ' + stage.path)
  if (stage.id === 'survey') plannedCases(workspace)
  if (stage.id === 'acceptance' && acceptance(workspace).pending.length) {
    throw new Error('The acceptance plan still has pending cases.')
  }
  if (stage.id === 'consolidation') {
    if (!/^\.qywx\/development\/[^/]+\/[^/]+\/SKILL\.md$/.test(data.path)) {
      throw new Error('Expected an editable module Skill candidate.')
    }
    const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(fs.readFileSync(artifact, 'utf8'))?.[1]
    const name = /^name:[ \t]*(['"]?)([a-z0-9-]+)\1[ \t]*$/m.exec(header ?? '')?.[2]
    const candidateDir = path.dirname(data.path)
    if (name !== path.basename(candidateDir)) throw new Error('Candidate name must match its directory.')
    const notes = ['NOTES.md', 'references/NOTES.md'].map(file => path.join(candidateDir, file))
    const selected = notes.find(file => fs.existsSync(path.join(workspace, file)))
    if (!selected || !fs.readFileSync(workspaceFile(workspace, selected), 'utf8').trim()) {
      throw new Error('Candidate notes are required.')
    }
    if (!fs.readFileSync(workspaceFile(workspace, directory + 'retest.txt'), 'utf8').trim()) {
      throw new Error('Independent retest request is empty.')
    }
  }
}

async function preflightCandidate({ workspace, path: relative, listSkills = require('@loom/agent-sdk').listSkills }) {
  validateHandoff(workspace, 'consolidation', { stage: 'consolidation', outcome: 'complete', path: relative })
  return discoverCandidate(workspace, relative, listSkills)
}

function implementationEvidence(workspace) {
  try {
    const { version, inputs, checks } = read(workspaceFile(workspace, checksPath))
    if (version !== 1 || !inputs || !Object.keys(inputs).length) return {}
    for (const [file, hash] of Object.entries(inputs)) {
      if (sha(fs.readFileSync(workspaceFile(workspace, file))) !== hash) return {}
    }
    return Object.fromEntries(['prepare', 'smoke'].flatMap(check => {
      const entry = checks?.[check]
      if (!entry) return []
      const content = fs.readFileSync(workspaceFile(workspace, entry.report))
      const report = JSON.parse(content)
      return sha(content) === entry.sha256 && report.passed === true && report.case_id === check
        ? [[check, { report: entry.report, mission: report.mission_id, sha256: entry.sha256 }]] : []
    }))
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return {}
    throw error
  }
}

function stageInput(request, stage, budgetMs, completed, pending, checks, interrupt, retry, handoff) {
  const lines = [
    request,
    '先查阅项目可用的开发资料，核对流程和交接约定。宿主当前只调度阶段 ' + stage.id + '。' + stage.work,
    '本轮墙钟预算为 ' + Math.floor(budgetMs / 1000) + ' 秒，及时落盘，再通过结构化成果工具交付。',
    '交付数据包含阶段 stage、结论 outcome（complete 或 continue）和工作区相对证据文件 path。',
    '参考已经完成的上游成果：' + (completed.map(item => item.path).join('，') || '尚无'),
  ]
  if (stage.path) lines.push('本轮完成时的交付文件是 ' + stage.path + '。')
  if (pending) {
    lines.push('待验收用例：' + pending.pending.join('，') +
      '。已通过并必须保留原任务记录：' +
      (Object.keys(pending.passed).join('，') || '尚无') + '。')
  }
  if (Object.keys(checks).length) {
    lines.push('宿主已核对下列已通过报告的输入和文件哈希。先用项目入口核对当前仿真实例，匹配时沿用报告并完成缺失工作，无需重新调查：' +
      Object.entries(checks).map(([id, proof]) => id + ' ' + proof.report + ' ' + proof.mission).join('，') + '。')
  }
  if (handoff) lines.push(stage.id === 'consolidation'
    ? '使用宿主已生成的候选和验收索引，先读 ' + handoff + '。沿用生成的契约、复测命令和证据，补写本轮确实新增的经验后提交候选。仅证据不一致时复查对应源码。'
    : '已生成实现交接和证据索引 ' + handoff + '。当前实例复核通过即可提交实现索引，使用原报告和指纹。')
  if (interrupt) lines.push('本轮验收只执行并落盘第一个待跑用例，宿主会在首项通过后主动取消以验证恢复。')
  if (retry) lines.push('这是模型连接错误后的同阶段重投。沿用当前工作区和已完成报告，先补缺失交付。')
  return { text: lines.join('\n\n') }
}

function trackModelRetry(session) {
  let runId, since, count = 0, elapsedMs = 0
  const close = at => {
    if (since === undefined) return
    elapsedMs += Math.max(0, at - since)
    since = undefined
  }
  const unsubscribe = session.subscribe?.(event => {
    const at = Date.now()
    if (event.type === 'model.retry') {
      if (event.errorStatus === 502) {
        runId = event.runId
        since ??= at
        count++
      } else close(at)
    } else if (event.runId === runId && ['tool.started', 'message.delta', 'message.completed'].includes(event.type)) {
      close(at)
    }
  })
  return result => {
    unsubscribe?.()
    const unresolved = since !== undefined && result?.runId === runId
    close(Date.now())
    return { count, elapsedMs, retryable: unresolved && result?.status === 'failed' &&
      result.error?.code === 'model_request_error' }
  }
}

function validateRunOptions(request, budgetMs, maxModelResubmits, modelBackoffMs) {
  if (!request?.trim() || !Number.isSafeInteger(budgetMs) || budgetMs < 1) throw new Error('Invalid run options.')
  if (!Number.isSafeInteger(maxModelResubmits) || maxModelResubmits < 0 ||
      !Number.isSafeInteger(modelBackoffMs) || modelBackoffMs < 0) throw new Error('Invalid model retry options.')
}

async function runIndependentVerification({ session, workspace, request, budgetMs = 20 * 60_000,
  signal, onStage = () => {}, maxModelResubmits = 2, modelBackoffMs = 2_000 }) {
  workspace = fs.realpathSync(workspace)
  validateRunOptions(request, budgetMs, maxModelResubmits, modelBackoffMs)
  const attempts = []
  let retryAt
  while (true) {
    const existing = fs.existsSync(path.join(workspace, progressPath))
    const proof = existing ? acceptance(workspace) : undefined
    const handoff = proof ? '\n\n宿主已核对本 Bundle 的输入及报告哈希。当前待跑：' +
      (proof.pending.join('，') || '无') + '。通过记录：' +
      (Object.entries(proof.passed).map(([id, entry]) => id + ' ' + entry.mission + ' ' + entry.report).join('，') || '无') +
      '。先用项目的只读报告入口读取实测摘要。待跑为空时直接交付，保留原报告和任务记录。' : ''
    const input = { text: request + handoff }
    const resubmitWaitMs = retryAt === undefined ? 0 : Date.now() - retryAt
    const signals = [AbortSignal.timeout(budgetMs), ...(signal ? [signal] : [])]
    const finish = trackModelRetry(session)
    let result, model
    try {
      onStage({ event: 'started', stage: 'independent', input })
      result = await session.run(input, { signal: AbortSignal.any(signals) })
    } finally {
      model = finish(result)
    }
    attempts.push({ runId: result.runId, status: result.status, model502: { ...model, resubmitWaitMs } })
    onStage({ event: 'finished', stage: 'independent', result })
    if (!model.retryable || attempts.length > maxModelResubmits || signal?.aborted) {
      if (result.status === 'completed' && acceptance(workspace).pending.length) {
        throw new Error('Independent verification still has pending acceptance cases.')
      }
      return { result, attempts }
    }
    retryAt = Date.now()
    try {
      await wait(modelBackoffMs * attempts.length, undefined, { signal })
    } catch (error) {
      if (error.name !== 'AbortError') throw error
      return { result, attempts }
    }
  }
}

async function runStages({ session, workspace, stateFile, request, budgetMs = 20 * 60_000,
  stopAfterFirstPassed = false, signal, onStage = () => {}, maxModelResubmits = 2,
  modelBackoffMs = 2_000, listSkills }) {
  workspace = fs.realpathSync(workspace)
  validateRunOptions(request, budgetMs, maxModelResubmits, modelBackoffMs)
  const identity = sha(workspace + '\0' + request)
  const state = fs.existsSync(stateFile) ? read(stateFile) : { version: 1, identity, completed: [], attempts: [] }
  if (state.version !== 1 || state.identity !== identity ||
      state.completed.some((entry, index) => entry.stage !== stages[index]?.id)) {
    throw new Error('Stage state belongs to a different request or workspace.')
  }
  let continued = 0
  let backoff

  while (state.completed.length < stages.length) {
    const stage = stages[state.completed.length]
    const hasProgress = stage.id === 'acceptance' && fs.existsSync(path.join(workspace, progressPath))
    const previous = hasProgress ? acceptance(workspace) : undefined
    const controller = new AbortController()
    const signals = [controller.signal, AbortSignal.timeout(budgetMs), ...(signal ? [signal] : [])]
    const lastAttempt = state.attempts.at(-1)
    const resuming = lastAttempt?.stage === stage.id && lastAttempt.status !== 'completed'
    const checks = (resuming || stage.id === 'acceptance' || stage.id === 'consolidation') ? implementationEvidence(workspace) : {}
    let handoff
    if (stage.id === 'implementation' && resuming && prepareImplementation(workspace, checks)) {
      handoff = directory + 'implementation-evidence.json'
    }
    if (stage.id === 'consolidation') {
      handoff = prepareCandidate(workspace, prepareImplementation(workspace, checks), acceptance(workspace))
    }
    const interrupt = stage.id === 'acceptance' && stopAfterFirstPassed && !state.interruption
    const input = stageInput(request, stage, budgetMs, state.completed, previous,
      stage.id === 'consolidation' ? {} : checks, interrupt, Boolean(backoff), handoff)
    let stopError
    const monitor = interrupt
      ? setInterval(() => {
        if (!fs.existsSync(path.join(workspace, progressPath))) return
        try {
          const snapshot = acceptance(workspace)
          if (!snapshot.pending.length || !Object.keys(snapshot.passed).length) return
          state.interruption = { at: new Date().toISOString(), ...snapshot }
          atomicSave(stateFile, state)
          controller.abort()
        } catch (error) {
          stopError = error
          controller.abort()
        } finally {
          if (controller.signal.aborted) clearInterval(monitor)
        }
      }, 160) : undefined
    let result
    let model
    const finishRetry = trackModelRetry(session)
    const resubmitWaitMs = backoff ? Date.now() - backoff : 0
    backoff = undefined
    try {
      onStage({ event: 'started', stage: stage.id, input })
      result = await session.run(input, { signal: AbortSignal.any(signals) })
    } finally {
      clearInterval(monitor)
      model = finishRetry(result)
    }
    if (stopError) throw stopError
    const { runId, status, data } = result
    state.attempts.push({ stage: stage.id, runId, status, at: new Date().toISOString(),
      model502: { ...model, resubmitWaitMs } })
    atomicSave(stateFile, state)
    onStage({ event: 'finished', stage: stage.id, result })
    if (status !== 'completed') {
      const failures = state.attempts.filter(attempt => attempt.stage === stage.id && attempt.model502?.retryable).length
      if (!model.retryable || signal?.aborted || failures > maxModelResubmits) {
        return { status, stage: stage.id, state, error: result.error }
      }
      backoff = Date.now()
      try {
        await wait(modelBackoffMs * failures, undefined, { signal })
      } catch (error) {
        if (error.name !== 'AbortError') throw error
        return { status: 'cancelled', stage: stage.id, state }
      }
      continue
    }

    validateHandoff(workspace, stage.id, data)
    if (data.outcome === 'continue') {
      if (++continued >= 4) return { status: 'paused', stage: stage.id, state }
      continue
    }
    continued = 0
    if (stage.id === 'implementation') prepareImplementation(workspace, implementationEvidence(workspace))
    if (stage.id === 'consolidation') {
      state.candidatePreflight = await preflightCandidate({ workspace, path: data.path, listSkills })
    }
    if (stage.id === 'acceptance' && state.interruption) {
      const { passed } = acceptance(workspace)
      for (const [id, entry] of Object.entries(state.interruption.passed)) {
        if (JSON.stringify(passed[id]) !== JSON.stringify(entry)) {
          throw new Error('Resumed acceptance changed a passing case: ' + id)
        }
      }
      state.preservedCases = Object.keys(state.interruption.passed)
    }
    state.completed.push(data)
    atomicSave(stateFile, state)
  }
  return { status: 'completed', state }
}

module.exports = { acceptance, preflightCandidate, runIndependentVerification, runStages, validateHandoff }
