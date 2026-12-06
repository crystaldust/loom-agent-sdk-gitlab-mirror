'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const scripts = path.resolve(__dirname, '../hardware-skills/hardware-skill-development-loop/scripts')
const { acceptance, runStages } = require(path.join(scripts, 'run-stages.cjs'))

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
        return complete(stage, file(candidate))
      },
    },
  })
  assert.equal(resumed.status, 'completed')
  assert.deepEqual(started, ['survey', 'implementation', 'acceptance', 'acceptance', 'consolidation'])
  assert.deepEqual(resumed.state.preservedCases, ['normal'])
  assert.deepEqual(acceptance(workspace).pending, [])
  file('simulation-config.xml', '<different/>')
  assert.throws(() => acceptance(workspace), /Acceptance inputs changed/)
})
