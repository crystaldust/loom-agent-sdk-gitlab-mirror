'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

const directory = 'delivery/module-development/'
const implementationPath = directory + 'implementation.md'
const evidencePath = directory + 'implementation-evidence.json'
const candidatePath = directory + 'candidate-handoff.json'
const retestPath = directory + 'retest.txt'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const sha = contents => createHash('sha256').update(contents).digest('hex')

function atomicSave(file, data) {
  const temporary = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flush: true })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

function assertInside(workspace, target) {
  const relative = path.relative(workspace, target)
  if (relative === '..' || relative.startsWith('..' + path.sep)) {
    throw new Error('Artifact is outside the workspace: ' + target)
  }
}

function workspaceFile(workspace, relative) {
  if (typeof relative !== 'string' || path.isAbsolute(relative) || relative.split('/').includes('..')) {
    throw new Error('Use a workspace-relative artifact path.')
  }
  workspace = fs.realpathSync(workspace)
  const target = fs.realpathSync(path.resolve(workspace, relative))
  assertInside(workspace, target)
  if (!fs.statSync(target).isFile()) throw new Error('Artifact is not a file: ' + relative)
  return target
}

function seed(workspace, relative, contents) {
  const parent = path.dirname(relative)
  let current = workspace
  for (const part of parent.split('/')) {
    const next = path.join(current, part)
    if (!fs.existsSync(next)) fs.mkdirSync(next)
    current = fs.realpathSync(next)
    assertInside(workspace, current)
  }
  const file = path.join(current, path.basename(relative))
  const temporary = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temporary, contents, { flag: 'wx', mode: 0o644, flush: true })
    fs.linkSync(temporary, file)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    workspaceFile(workspace, relative)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

function prepareImplementation(workspace, checks) {
  if (!checks.prepare || !checks.smoke) return
  const prepare = read(workspaceFile(workspace, checks.prepare.report))
  const smoke = read(workspaceFile(workspace, checks.smoke.report))
  if (!prepare.contract || prepare.matrix_sha256 !== smoke.matrix_sha256) return
  const evidence = { contract: prepare.contract, checks, matrixSha256: prepare.matrix_sha256,
    runtimeMirror: prepare.runtime_mirror, smoke: { terminal: smoke.terminal, displacementM: smoke.displacement_m,
      maxPostSpeedMps: smoke.post?.max_speed_mps } }
  seed(workspace, implementationPath, [
    '# 实现交接', '',
    '加载检查与真实冒烟已记录。恢复时用同一实现入口复核当前实例。', '',
    '- [能力契约和通过证据](implementation-evidence.json)',
    ...Object.entries(checks).map(([name, proof]) => `- ${name} · ${proof.mission} · ${proof.report}`), '',
  ].join('\n'))
  atomicSave(path.join(workspace, evidencePath), evidence)
  return evidence
}

function prepareCandidate(workspace, evidence, acceptance) {
  if (!evidence || acceptance.pending.length) return
  const { contract, matrixSha256 } = evidence
  const { module, capability, description, matrix, commands } = contract
  if (typeof module !== 'string' || !/^[a-z][a-z0-9-]*$/.test(module) ||
      typeof capability !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(capability) ||
      typeof description !== 'string' || !description.trim() ||
      typeof commands?.fresh !== 'string' || typeof commands?.summary !== 'string') {
    throw new Error('Invalid implementation contract for the candidate handoff.')
  }
  if (sha(fs.readFileSync(workspaceFile(workspace, matrix))) !== matrixSha256) {
    throw new Error('Candidate matrix does not match the verified implementation evidence.')
  }
  const name = capability.replace(/_/g, '-') + '-development'
  const dir = `.qywx/development/${module}/${name}`
  const skill = dir + '/SKILL.md'
  const notes = dir + '/NOTES.md'
  const records = Object.entries(acceptance.passed).map(([id, entry]) => ({ id, ...entry }))
  seed(workspace, skill, [
    '---', `name: ${name}`, `description: ${JSON.stringify(description.replace(/\s+/g, ' ').trim())}`, '---', '',
    '# 仿真开发与验收', '',
    `使用项目能力 \`${capability}\`。节点、端口和参数投影见 [能力契约](references/contract.json)。`, '',
    `开发后按 \`${matrix}\` 验收。在新的 Bundle 执行 \`${commands.fresh}\`。`,
    `恢复时先执行 \`${commands.summary}\` 核对当前指纹、已通过报告和待跑项。`,
    '验收用例与已核验经验见 [NOTES](NOTES.md)。', '',
  ].join('\n'))
  seed(workspace, dir + '/references/contract.json', JSON.stringify(contract, null, 2) + '\n')
  seed(workspace, notes, [
    '# 当前仿真证据', '',
    `矩阵 SHA-256 为 \`${matrixSha256}\`。以下是候选生成时的实测记录。独立复测会生成新的任务和报告。`, '',
    ...records.map(record => `- ${record.id} · ${record.terminal} · ${record.mission}`), '',
  ].join('\n'))
  seed(workspace, retestPath,
    `请在新的独立仿真环境验证当前项目已有的 ${capability} 能力。按项目验收矩阵实跑所有用例，保留本次任务、采样、终态和分段计时。实现达到判据时沿用当前代码。\n`)
  atomicSave(path.join(workspace, candidatePath),
    { skill, notes, retest: retestPath, contract: dir + '/references/contract.json', matrix, matrixSha256, records })
  return candidatePath
}

async function discoverCandidate(workspace, relative, listSkills) {
  const file = workspaceFile(workspace, relative)
  const folder = path.dirname(file)
  const name = path.basename(folder)
  const found = await listSkills({ skillsDirs: [path.dirname(folder)] })
  const selected = found.skills.find(skill => skill.name === name && skill.skillFile === file &&
    skill.disableModelInvocation === false)
  if (!selected) {
    const warning = found.warnings.find(item => item.path === file)
    throw new Error('Candidate is not discoverable for automatic invocation: ' + (warning?.message || name))
  }
  return { name, path: relative, sha256: sha(fs.readFileSync(file)) }
}

module.exports = { atomicSave, read, sha, workspaceFile, prepareImplementation, prepareCandidate, discoverCandidate }
