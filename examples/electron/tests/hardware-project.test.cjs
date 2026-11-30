const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtemp, mkdir, readFile, readdir, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { gzipSync } = require('node:zlib')
const tar = require('tar-stream')
const { importHardwareProject } = require('../dist/hardware-project')
const { unpackProjectArtifact, unpackProjectZip } = require('../dist/project-archive')

function crc32(data) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function zipFile(files) {
  const entries = []
  const central = []
  let offset = 0
  for (const [name, contents, mode = 0o100644] of files) {
    const fileName = Buffer.from(name)
    const data = Buffer.from(contents)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt32LE(crc32(data), 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(fileName.length, 26)
    const directory = Buffer.alloc(46)
    directory.writeUInt32LE(0x02014b50)
    directory.writeUInt16LE(0x0314, 4)
    header.copy(directory, 6, 4)
    directory.writeUInt32LE((mode << 16) >>> 0, 38)
    directory.writeUInt32LE(offset, 42)
    entries.push(header, fileName, data)
    central.push(directory, fileName)
    offset += header.length + fileName.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(central.reduce((size, buffer) => size + buffer.length, 0), 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...entries, ...central, end])
}

async function artifactArchive(headers) {
  const pack = tar.pack()
  pack.entry(headers, headers.type === 'file' ? 'artifact content' : undefined)
  pack.finalize()
  const chunks = []
  for await (const chunk of pack) chunks.push(chunk)
  return gzipSync(Buffer.concat(chunks))
}

function projectZip(artifact, sha256 = createHash('sha256').update(artifact).digest('hex')) {
  const bundle = 'wrapper/bundle/'
  const profile = 'code/.qywx/products/tb3/profiles/sim/'
  const development = bundle + 'code/.qywx/development/'
  return zipFile([
    [bundle + 'release-manifest.json', JSON.stringify({
      id: 'test', qywxDir: 'code/.qywx', artifacts: [{ id: 'nav', manifest: 'artifacts/artifact.json' }],
    })],
    [bundle + 'code/.qywx/qywx.yaml', 'apiVersion: qywx/v1.2.1\nname: Test hardware\nvariables:\n  ROS_SETUP: /opt/ros/jazzy/setup.bash\nworkspace:\n  placement:\n    target: ${QYWX_WORKSPACE}/src/code\n'],
    [bundle + profile + 'profile.yaml', 'runtime:\n  kind: compose\n  workspace: /ros2_ws\n  file: ${SOURCE_DIR}/compose.yaml\nartifacts:\n  - id: nav\n    target: /opt/nav\n    delivery: mount\n    read_only: true\n'],
    [bundle + profile + 'compose.yaml', 'services:\n  robot:\n    image: test/jazzy:1\n    privileged: true\n    network_mode: host\n'],
    [development + 'catalog.yaml', 'catalogs:\n  - path: common/catalog.yaml\n  - path: navigation/catalog.yaml\n'],
    [development + 'common/catalog.yaml', 'tasks: []\n'],
    [development + 'common/add-profile/SKILL.md', '# Add a profile\n'],
    [development + 'navigation/catalog.yaml', 'tasks: []\n'],
    [development + 'navigation/add-planner/SKILL.md', '# Add a planner\n'],
    [development + 'unlisted/other-skill/SKILL.md', '# An unlisted skill\n'],
    [bundle + 'artifacts/artifact.json', JSON.stringify({
      id: 'nav', architecture: 'x86_64', format: 'tar.gz', payload: 'install.tgz', sha256, installRoot: 'install',
    })],
    [bundle + 'artifacts/install.tgz', artifact],
    ['wrapper/agent-prompt.md', '# Agent Prompt\n\n## 用户提示\n\n```text\n测试任务\n```\n'],
  ])
}

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'loom-hardware-test-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('resolves the QYWX profile and declared skill directories, materializes the artifact and preserves edits on reimport', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'fixture.zip')
  const home = join(directory, 'projects')
  await writeFile(zip, projectZip(await artifactArchive({ name: 'install/plugin', type: 'file' })))
  const project = await importHardwareProject(zip, home)
  assert.deepEqual(project.info, {
    name: 'Test hardware', profile: 'tb3/sim', image: 'test/jazzy:1', exampleTask: '测试任务',
    workspaceRoot: '/ros2_ws',
    workingDirectory: '/ros2_ws/src/code',
    domainKnowledgeDir: '/qywx-bundle/code/.qywx',
    skillsDirs: ['/qywx-bundle/code/.qywx/development/common', '/qywx-bundle/code/.qywx/development/navigation'],
  })
  assert.equal(project.setupScript, '/opt/ros/jazzy/setup.bash')
  assert.deepEqual(project.artifacts, [{ source: join(project.root, 'artifacts/nav/install'), target: '/opt/nav' }])
  assert.equal(await readFile(join(project.artifacts[0].source, 'plugin'), 'utf8'), 'artifact content')
  const edit = join(project.root, 'workspace/src/code/edited.txt')
  await writeFile(edit, 'local change')
  assert.deepEqual(await importHardwareProject(zip, home), project)
  assert.equal(await readFile(edit, 'utf8'), 'local change')
  assert.deepEqual(await readdir(home), [project.id])
})

test('rejects an artifact digest mismatch without publishing the project', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'fixture.zip')
  const home = join(directory, 'projects')
  await writeFile(zip, projectZip(await artifactArchive({ name: 'install/plugin', type: 'file' }), '0'.repeat(64)))
  await assert.rejects(importHardwareProject(zip, home), /Artifact SHA-256/)
  assert.deepEqual(await readdir(home), [])
})

test('rejects traversal, case collisions and links when extracting untrusted archives', async t => {
  const directory = await temp(t)
  const destination = join(directory, 'unpacked')
  await mkdir(destination)
  await assert.rejects(unpackProjectZip(zipFile([['../outside', 'escape']]), destination), /invalid relative path|归档路径无效/i)
  await assert.rejects(unpackProjectZip(zipFile([['link', 'outside', 0o120777]]), destination), /普通文件和目录/)
  await assert.rejects(unpackProjectZip(zipFile([['sub/a', 'a'], ['Sub/b', 'b']]), destination), /归档路径冲突/)
  await assert.rejects(unpackProjectArtifact(await artifactArchive({ name: 'link', type: 'symlink', linkname: '../outside' }), destination), /普通文件和目录/)
  assert.deepEqual(await readdir(directory), ['unpacked'])
})
