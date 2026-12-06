'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const directory = 'delivery/module-development/'
const planPath = directory + 'plan.json'
const progressPath = directory + 'progress.json'
const stages = [
  { id: 'survey', path: planPath, work: '定位项目契约与执行入口。已有项目验收矩阵时沿用它的用例和判据。调查阶段完成最小必要检查，再交付计划。' },
  { id: 'implementation', path: directory + 'implementation.md', work: '实现用户需求，构建、核对加载并在真实仿真跑最小探针。' },
  { id: 'acceptance', path: progressPath, work: '按计划实际验收。已有通过记录时核对指纹，只运行还没有有效通过证据的用例。' },
  { id: 'consolidation', work: '从实测沉淀模组开发指南候选、记录问题和脚本，另交付独立复测的自然语言需求。' },
]

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const sha = value => createHash('sha256').update(value).digest('hex')

function atomicSave(file, data) {
  const temporary = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flush: true })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

function workspaceFile(workspace, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split('/').includes('..')) {
    throw new Error('Use a workspace-relative artifact path.')
  }
  const root = fs.realpathSync(workspace)
  const target = fs.realpathSync(path.resolve(root, relative))
  const inside = path.relative(root, target)
  if (inside === '..' || inside.startsWith('..' + path.sep) || !fs.statSync(target).isFile()) {
    throw new Error('Artifact is outside the workspace or is not a file: ' + relative)
  }
  return target
}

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
    if (!cases.includes(id) || !entry.mission || !entry.terminal ||
        entry.sha256 !== sha(report) || JSON.parse(report).passed !== true) {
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
    if (!/^\.qywx\/development\/[^/]+\/[^/]+\/SKILL\.md$/.test(data.path) ||
        !fs.readFileSync(artifact, 'utf8').trim()) throw new Error('Expected an editable module Skill candidate.')
    workspaceFile(workspace, directory + 'retest.txt')
  }
}

function stageInput(request, stage, budgetMs, completed, pending) {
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
  return { text: lines.join('\n\n') }
}

async function runStages({ session, workspace, stateFile, request, budgetMs = 20 * 60_000,
  stopAfterFirstPassed = false, signal, onStage = () => {} }) {
  workspace = fs.realpathSync(workspace)
  if (!request?.trim() || !Number.isSafeInteger(budgetMs) || budgetMs < 1) throw new Error('Invalid run options.')
  const identity = sha(workspace + '\0' + request)
  const state = fs.existsSync(stateFile) ? read(stateFile) : { version: 1, identity, completed: [], attempts: [] }
  if (state.version !== 1 || state.identity !== identity ||
      state.completed.some((entry, index) => entry.stage !== stages[index]?.id)) {
    throw new Error('Stage state belongs to a different request or workspace.')
  }
  let continued = 0

  while (state.completed.length < stages.length) {
    const stage = stages[state.completed.length]
    const hasProgress = stage.id === 'acceptance' && fs.existsSync(path.join(workspace, progressPath))
    const previous = hasProgress ? acceptance(workspace) : undefined
    const controller = new AbortController()
    const signals = [controller.signal, AbortSignal.timeout(budgetMs), ...(signal ? [signal] : [])]
    const input = stageInput(request, stage, budgetMs, state.completed, previous)
    let stopError
    const monitor = stage.id === 'acceptance' && stopAfterFirstPassed && !state.interruption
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
    onStage({ event: 'started', stage: stage.id, input })
    let result
    try {
      result = await session.run(input, { signal: AbortSignal.any(signals) })
    } finally {
      clearInterval(monitor)
    }
    if (stopError) throw stopError
    const { runId, status, data } = result
    state.attempts.push({ stage: stage.id, runId, status, at: new Date().toISOString() })
    atomicSave(stateFile, state)
    onStage({ event: 'finished', stage: stage.id, result })
    if (status !== 'completed') return { status, stage: stage.id, state, error: result.error }

    validateHandoff(workspace, stage.id, data)
    if (data.outcome === 'continue') {
      if (++continued >= 4) return { status: 'paused', stage: stage.id, state }
      continue
    }
    continued = 0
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

module.exports = { acceptance, runStages, validateHandoff }
