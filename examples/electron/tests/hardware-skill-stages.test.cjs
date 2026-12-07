'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const scripts = path.resolve(__dirname, '../hardware-skills/hardware-skill-development-loop/scripts')
const { acceptance, runIndependentVerification, runStages } = require(path.join(scripts, 'run-stages.cjs'))

test('restarts from passing case evidence after an in-flight cancellation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-skill-stage-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const workspace = path.join(root, 'bundle')
  fs.mkdirSync(workspace)
  const stateFile = path.join(root, 'host-stages.json')
  const directory = 'delivery/module-development/'
  const request = '开发并实测一个模组能力'
  const started = []
  const options = {
    workspace, stateFile, request, budgetMs: 10_000,
    onStage(event) {
      if (event.event === 'started') started.push(event.stage)
    },
  }
  function file(relative, content = 'evidence') {
    const destination = path.join(workspace, relative)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.writeFileSync(destination, content)
    return relative
  }
  const record = (...args) => execFileSync('python3', [
    path.join(scripts, 'checkpoint.py'), '--workspace', workspace, ...args,
  ])
  const complete = (stage, path) => ({
    runId: stage, status: 'completed', data: { stage, path, outcome: 'complete' },
  })
  const first = await runStages({
    ...options, stopAfterFirstPassed: true,
    session: {
      async run(input, { signal }) {
        const stage = started.at(-1)
        if (stage === 'survey') return complete(stage, file(directory + 'plan.json',
          JSON.stringify({ cases: ['normal', 'repeat'] })))
        if (stage === 'implementation') {
          file('simulation-config.xml', '<configuration/>')
          return complete(stage, file(directory + 'implementation.md'))
        }
        record('init', '--input', 'simulation-config.xml')
        record('record', 'normal', '--mission', 'first-mission', '--terminal', 'Succeeded',
          '--report', file(directory + 'normal.json', '{"passed":true}'))
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        return { runId: 'interrupted', status: 'cancelled' }
      },
    },
  })
  assert.equal(first.status, 'cancelled')
  assert.deepEqual(first.state.interruption.pending, ['repeat'])
  assert.equal(first.state.interruption.passed.normal.mission, 'first-mission')
  const differentCase = file(directory + 'different.json', JSON.stringify({
    passed: true, case_id: 'normal', mission_id: 'other', terminal: 'Succeeded',
  }))
  assert.throws(() => record('record', 'repeat', '--mission', 'other', '--terminal', 'Succeeded',
    '--report', differentCase), /Report case_id does not match/)

  const candidate = '.qywx/development/example/example-development/SKILL.md'
  const resumed = await runStages({
    ...options,
    session: {
      async run(input) {
        const stage = started.at(-1)
        if (stage === 'acceptance') {
          assert.match(input.text, /已通过并必须保留原任务记录：normal/)
          record('record', 'repeat', '--mission', 'second-mission', '--terminal', 'Succeeded',
            '--report', file(directory + 'repeat.json', '{"passed":true}'))
          return complete(stage, directory + 'progress.json')
        }
        file(directory + 'retest.txt')
        file('.qywx/development/example/example-development/references/NOTES.md', 'Observed and verified.')
        return complete(stage, file(candidate, '---\nname: example-development\ndescription: Verify the example\n---\n'))
      },
    },
  })
  assert.equal(resumed.status, 'completed')
  assert.deepEqual(started, ['survey', 'implementation', 'acceptance', 'acceptance', 'consolidation'])
  assert.deepEqual(resumed.state.preservedCases, ['normal'])
  assert.deepEqual(acceptance(workspace).pending, [])
  const summary = JSON.parse(record('report'))
  assert.equal(summary.complete, true)
  assert.equal(summary.passed.normal.mission, 'first-mission')
  assert.deepEqual(summary.pending, [])
  file('simulation-config.xml', '<different/>')
  assert.throws(() => acceptance(workspace), /Acceptance inputs changed/)
  assert.throws(() => record('report'), /Acceptance inputs changed/)
})

test('retries only a bounded 502 and restores verified implementation reports', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-stage-502-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const base = 'delivery/module-development/'
  fs.mkdirSync(path.join(root, base), { recursive: true })
  function write(file, value) {
    const text = JSON.stringify(value)
    fs.writeFileSync(path.join(root, file), text)
    return createHash('sha256').update(text).digest('hex')
  }
  const report = base + 'smoke.json'
  const stale = base + 'prepare.json'
  const config = write('config.json', { version: 1 })
  const checks = {
    smoke: { report, sha256: write(report, { case_id: 'smoke', mission_id: 'original-smoke', passed: true }) },
    prepare: { report: stale, sha256: 'unmatched' },
  }
  write(stale, { case_id: 'prepare', mission_id: 'stale-mission', passed: true })
  write(base + 'implementation-checks.json', { version: 1, checks, inputs: { 'config.json': config } })
  write(base + 'plan.json', { cases: ['normal'] })
  let listener
  let calls = 0
  const outcome = await runStages({
    workspace: root, stateFile: path.join(root, 'stage-state.json'), request: '开发能力',
    maxModelResubmits: 1, modelBackoffMs: 1, budgetMs: 500,
    session: {
      subscribe(callback) {
        assert.equal(listener, undefined)
        listener = callback
        return () => { listener = undefined }
      },
      async run(input) {
        if (++calls === 1) {
          return { runId: 'survey', status: 'completed',
            data: { stage: 'survey', path: base + 'plan.json', outcome: 'complete' } }
        }
        if (calls === 3) {
          assert.match(input.text, /original-smoke/)
          assert.match(input.text, /模型连接错误后的同阶段重投/)
          assert.doesNotMatch(input.text, /stale-mission/)
        }
        const runId = 'implementation-' + calls
        listener({ type: 'model.retry', runId, errorStatus: 502 })
        return { status: 'failed', runId, error: { code: 'model_request_error' } }
      },
    },
  })
  assert.equal(calls, 3)
  assert.equal(outcome.status, 'failed')
  assert.equal(outcome.stage, 'implementation')
  assert.equal(outcome.state.attempts[1].model502.count, 1)
  assert.equal(outcome.state.attempts[2].model502.count, 1)
  assert.equal(listener, undefined)
})

test('reuses a completed independent run after an exhausted model 502', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-verify-502-'))
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }))
  const directory = 'delivery/module-development/'
  fs.mkdirSync(path.join(workspace, directory), { recursive: true })
  fs.writeFileSync(path.join(workspace, directory, 'plan.json'), '{"cases":["normal"]}')
  fs.writeFileSync(path.join(workspace, 'matrix.json'), '{"revision":1}')
  const report = directory + 'normal.json'
  let listener
  const record = (...args) => execFileSync('python3', [
    path.join(scripts, 'checkpoint.py'), '--workspace', workspace, ...args,
  ])
  const result = await runIndependentVerification({
    workspace, request: '独立复测站立前探', modelBackoffMs: 1,
    session: {
      subscribe(callback) {
        listener = callback
        return () => { listener = undefined }
      },
      async run({ text }) {
        if (fs.existsSync(path.join(workspace, report))) {
          assert.match(text, /当前待跑：无/)
          assert.match(text, /verified-mission/)
          return { status: 'completed', runId: 'resumed' }
        }
        assert.doesNotMatch(text, /当前待跑/)
        fs.writeFileSync(path.join(workspace, report), '{"passed":true}')
        record('init', '--input', 'matrix.json')
        record('record', 'normal', '--mission', 'verified-mission', '--terminal', 'Succeeded', '--report', report)
        listener({ type: 'model.retry', errorStatus: 502, runId: 'failed' })
        return { status: 'failed', runId: 'failed', error: { code: 'model_request_error' } }
      },
    },
  })
  assert.deepEqual(result.attempts.map(attempt => attempt.status), ['failed', 'completed'])
  assert.equal(result.result.status, 'completed')
  assert.equal(acceptance(workspace).passed.normal.mission, 'verified-mission')
})

test('seeds implementation and candidate artifacts from verified evidence without replacing agent notes', async t => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loom-stage-handoff-')))
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }))
  const base = 'delivery/module-development/'
  function write(relative, data) {
    const file = path.join(workspace, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const bytes = typeof data === 'string' ? data : JSON.stringify(data)
    fs.writeFileSync(file, bytes)
    return createHash('sha256').update(bytes).digest('hex')
  }
  const matrix = 'matrix.json'
  const matrixHash = write(matrix, '{}')
  write(base + 'plan.json', { cases: ['normal'] })
  const contract = { module: 'example', capability: 'example_probe', description: 'Check a short probe.',
    matrix, commands: { fresh: 'example suite --fresh', summary: 'example summary' } }
  const checks = Object.fromEntries(['prepare', 'smoke'].map(name => {
    const report = base + name + '.json'
    const sha256 = write(report, { passed: true, case_id: name, mission_id: name + '-original',
      matrix_sha256: matrixHash, ...(name === 'prepare' ? { contract, runtime_mirror: { tree: true } } : {}) })
    return [name, { report, sha256 }]
  }))
  write(base + 'implementation-checks.json', { version: 1, inputs: { [matrix]: matrixHash }, checks })
  write(base + 'implementation.md', '# Existing agent notes\n')
  const record = (...args) => execFileSync('python3', [path.join(scripts, 'checkpoint.py'), '--workspace', workspace, ...args])
  record('init', '--input', matrix)
  const report = base + 'normal.json'
  write(report, { passed: true, case_id: 'normal', mission_id: 'real-normal', terminal: 'Succeeded' })
  record('record', 'normal', '--mission', 'real-normal', '--terminal', 'Succeeded', '--report', report)
  const outputs = [base + 'plan.json', base + 'implementation.md', base + 'progress.json']
  const stateFile = path.join(workspace, 'host-stages.json')
  let stage
  let consolidationAttempts = 0
  const result = await runStages({ workspace, stateFile, request: '开发并验收前探',
    onStage(event) { if (event.event === 'started') stage = event.stage },
    session: {
      async run(input) {
        if (stage !== 'consolidation') return { status: 'completed', runId: stage,
          data: { stage, outcome: 'complete', path: outputs.shift() } }
        assert.match(input.text, /candidate-handoff.json/)
        const receipt = JSON.parse(fs.readFileSync(path.join(workspace, base + 'candidate-handoff.json'), 'utf8'))
        assert.equal(receipt.records[0].mission, 'real-normal')
        assert.equal(receipt.matrixSha256, matrixHash)
        assert.equal(JSON.parse(fs.readFileSync(path.join(workspace, receipt.contract), 'utf8')).capability,
          contract.capability)
        if (++consolidationAttempts === 1) {
          write(receipt.notes, 'A durable observation from the agent.')
          return { status: 'completed', runId: stage, data: { stage, outcome: 'continue', path: receipt.skill } }
        }
        assert.equal(fs.readFileSync(path.join(workspace, receipt.notes), 'utf8'), 'A durable observation from the agent.')
        return { status: 'completed', runId: stage, data: { stage, outcome: 'complete', path: receipt.skill } }
      },
    },
  })
  assert.equal(result.state.candidatePreflight.name, 'example-probe-development')
  assert.match(fs.readFileSync(path.join(workspace, base + 'implementation.md'), 'utf8'), /Existing agent notes/)
  const evidence = JSON.parse(fs.readFileSync(path.join(workspace, base + 'implementation-evidence.json'), 'utf8'))
  assert.equal(evidence.checks.smoke.sha256, checks.smoke.sha256)
  assert.equal(consolidationAttempts, 2)
})

test('SDK preflight rejects a metadata-only candidate and a model-disabled candidate', async t => {
  const { preflightCandidate } = require(path.join(scripts, 'run-stages.cjs'))
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-skill-preflight-'))
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }))
  const relative = '.qywx/development/example/candidate/SKILL.md'
  const candidate = path.join(workspace, relative)
  fs.mkdirSync(path.dirname(candidate), { recursive: true })
  fs.mkdirSync(path.join(workspace, 'delivery/module-development'), { recursive: true })
  fs.writeFileSync(path.join(path.dirname(candidate), 'NOTES.md'), 'An observation.')
  fs.writeFileSync(path.join(workspace, 'delivery/module-development/retest.txt'), '请独立复测这个能力')
  fs.writeFileSync(candidate, '---\nname: candidate\n---\n')
  await assert.rejects(preflightCandidate({ workspace, path: relative }), /without description or body text/)
  fs.writeFileSync(candidate, '---\nname: candidate\ndescription: Inspect a test case\ndisable-model-invocation: true\n---\n')
  await assert.rejects(preflightCandidate({ workspace, path: relative }), /not discoverable for automatic invocation/)
  fs.writeFileSync(candidate, '---\nname: candidate\n---\nUse this skill to verify the example.')
  const result = await preflightCandidate({ workspace, path: relative })
  assert.equal(result.name, 'candidate')
  assert.match(result.sha256, /^[0-9a-f]{64}$/)
})
