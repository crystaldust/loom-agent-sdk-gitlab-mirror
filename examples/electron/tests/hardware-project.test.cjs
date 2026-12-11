const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { dirname, join } = require('node:path')
const { test } = require('node:test')
const { gzipSync } = require('node:zlib')
const tar = require('tar-stream')
const { ensureHardwareArtifacts, importHardwareProject, restoreHardwareProject } = require('../dist/hardware-project')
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
  for (const header of [headers].flat()) pack.entry(header, header.type === 'file' ? 'artifact content' : undefined)
  pack.finalize()
  const chunks = []
  for await (const chunk of pack) chunks.push(chunk)
  return gzipSync(Buffer.concat(chunks))
}

function projectFiles(artifact, sha256 = createHash('sha256').update(artifact).digest('hex')) {
  const bundle = 'wrapper/bundle/'
  const profile = 'code/.qywx/products/tb3/profiles/sim/'
  const development = bundle + 'code/.qywx/development/'
  return [
    [bundle + 'release-manifest.json', JSON.stringify({
      id: 'test', version: '1.0.0', qywxDir: 'code/.qywx', artifacts: [{ id: 'nav', manifest: 'artifacts/artifact.json' }],
    })],
    [bundle + 'code/.qywx/qywx.yaml', 'apiVersion: qywx/v1.2.1\nid: test\nname: Test hardware\nvariables:\n  ROS_SETUP: /opt/ros/jazzy/setup.bash\nworkspace:\n  placement:\n    target: ${QYWX_WORKSPACE}/src/code\n'],
    [bundle + 'code/project.txt', 'original source'],
    [bundle + 'code/build.sh', '#!/bin/sh\nexit 0\n', 0o100755],
    [bundle + 'code/.qywx/products/tb3/product.yaml', 'id: tb3\ncomponents: [navigation]\n'],
    [bundle + profile + 'profile.yaml', 'runtime:\n  kind: compose\n  workspace: /ros2_ws\n  file: ${SOURCE_DIR}/compose.yaml\nartifacts:\n  - id: nav\n    target: /opt/nav\n    delivery: mount\n    read_only: true\n'],
    [bundle + profile + 'compose.yaml', 'services:\n  robot:\n    image: test/jazzy:1\n    privileged: true\n    network_mode: host\n'],
    [development + 'catalog.yaml', 'catalogs:\n  - path: common/catalog.yaml\n  - path: navigation/catalog.yaml\n'],
    [development + 'common/catalog.yaml', 'tasks: []\n'],
    [development + 'common/add-profile/SKILL.md', '# Add a profile\n'],
    [development + 'navigation/catalog.yaml', 'tasks: []\n'],
    [development + 'navigation/add-planner/SKILL.md', '# Add a planner\n'],
    [development + 'unlisted/other-skill/SKILL.md', '# An unlisted skill\n'],
    [bundle + 'artifacts/artifact.json', JSON.stringify({
      id: 'nav', version: '1.0.0', architecture: 'x86_64', format: 'tar.gz', payload: 'install.tar.gz', sha256, installRoot: 'install',
    })],
    [bundle + 'artifacts/install.tar.gz', artifact],
    ['wrapper/agent-prompt.md', '# Agent Prompt\n\n## 用户提示\n\n```text\n测试任务\n```\n'],
  ]
}

async function writeProjectDirectory(directory, files) {
  for (const [name, data] of files) {
    const path = join(directory, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
  }
}

async function temp(t) {
  const path = await mkdtemp(join(tmpdir(), 'loom-hardware-test-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

test('resolves the QYWX profile and declared skill directories, materializes the artifact and preserves edits on reimport', async t => {
  const directory = await realpath(await temp(t))
  const zip = join(directory, 'fixture.zip')
  const home = join(directory, 'projects')
  await writeFile(zip, zipFile(projectFiles(await artifactArchive({ name: 'install/plugin', type: 'file', mode: 0o755 }))))
  const project = await importHardwareProject(zip, home)
  assert.deepEqual(project.info, {
    name: 'Test hardware', apiVersion: 'qywx/v1.2.1', profile: 'tb3/sim', runtimeKind: 'compose', image: 'test/jazzy:1', exampleTask: '测试任务',
    workspaceRoot: '/ros2_ws',
    workingDirectory: '/ros2_ws/src/code',
    domainKnowledgeDir: '/qywx-bundle/code/.qywx',
    skillsDirs: ['/qywx-bundle/code/.qywx/development/common', '/qywx-bundle/code/.qywx/development/navigation'],
  })
  assert.equal(project.setupScript, '/opt/ros/jazzy/setup.bash')
  const artifactSource = join(project.root, project.artifactInputs[0].directory, 'install')
  assert.deepEqual(project.artifacts, [{ source: artifactSource, target: '/opt/nav', architecture: 'x86_64' }])
  assert.equal(await readFile(join(project.artifacts[0].source, 'plugin'), 'utf8'), 'artifact content')
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(project.artifacts[0].source, 'plugin'))).mode & 0o777, 0o755)
    assert.equal((await stat(join(project.root, 'workspace/src/code/build.sh'))).mode & 0o777, 0o755)
  }
  const edit = join(project.root, 'workspace/src/code/edited.txt')
  await writeFile(edit, 'local change')
  assert.deepEqual(await importHardwareProject(zip, home), project)
  assert.equal(await readFile(edit, 'utf8'), 'local change')
  assert.deepEqual(await readdir(home), [project.id])
  await rm(zip)
  assert.deepEqual(await restoreHardwareProject(home, project.id, project.info.profile), project)
  assert.equal(await readFile(edit, 'utf8'), 'local change')
})

test('imports an unpacked project with the same Docker settings and keeps edits when the source is unchanged', async t => {
  const directory = await temp(t)
  const source = join(directory, 'unpacked')
  const home = join(directory, 'projects')
  const zip = join(directory, 'fixture.zip')
  const files = projectFiles(await artifactArchive({ name: 'install/plugin', type: 'file' }))
  await writeProjectDirectory(source, files)
  await symlink(directory, join(source, 'wrapper/local-build'), 'junction')
  await writeFile(zip, zipFile(files))
  const fromZip = await importHardwareProject(zip, home)
  const project = await importHardwareProject(source, home, 'directory')
  assert.deepEqual(project.info, fromZip.info)
  assert.equal(project.setupScript, fromZip.setupScript)
  assert.deepEqual(await readdir(join(project.root, 'source/wrapper')), ['agent-prompt.md', 'bundle'])
  assert.equal(await readFile(join(project.artifacts[0].source, 'plugin'), 'utf8'), 'artifact content')
  assert.equal(await readFile(join(project.root, 'workspace/.qywx-import/agent-prompt.md'), 'utf8'), files.at(-1)[1])

  const original = join(source, 'wrapper/bundle/code/project.txt')
  const edit = join(project.root, 'workspace/src/code/project.txt')
  await writeFile(edit, 'local change')
  assert.deepEqual(await importHardwareProject(source, home, 'directory'), project)
  assert.equal(await readFile(original, 'utf8'), 'original source')
  assert.equal(await readFile(edit, 'utf8'), 'local change')

  await writeFile(original, 'new project revision')
  const revised = await importHardwareProject(source, home, 'directory')
  assert.notEqual(revised.id, project.id)
  assert.equal(await readFile(join(revised.root, 'workspace/src/code/project.txt'), 'utf8'), 'new project revision')
  assert.equal(await readFile(edit, 'utf8'), 'local change')

  const bundle = await importHardwareProject(join(source, 'wrapper/bundle'), home, 'directory')
  assert.deepEqual(bundle.info, { ...project.info, exampleTask: undefined })
})

test('rejects links in a project directory without publishing an import', async t => {
  const directory = await temp(t)
  const source = join(directory, 'unpacked')
  const home = join(directory, 'projects')
  const outside = join(directory, 'outside')
  await writeProjectDirectory(source, projectFiles(await artifactArchive({ name: 'install/plugin', type: 'file' })))
  await mkdir(outside)
  await symlink(outside, join(source, 'wrapper/bundle/linked'), 'junction')
  await assert.rejects(importHardwareProject(source, home, 'directory'), /只支持普通文件和目录/)
  assert.deepEqual(await readdir(home), [])
})

test('selects a direct container profile and keeps its root workspace separate from other profiles', async t => {
  const directory = await temp(t)
  const source = join(directory, 'unpacked')
  const home = join(directory, 'projects')
  const files = projectFiles(await artifactArchive({ name: 'install/plugin', type: 'file' }))
    .filter(([name]) => !name.includes('/products/') && !name.endsWith('/development/catalog.yaml'))
  const sdk = files.find(([name]) => name.endsWith('/qywx.yaml'))
  sdk[1] = sdk[1].replace('${QYWX_WORKSPACE}/src/code', '${QYWX_WORKSPACE}')
  const products = 'wrapper/bundle/code/.qywx/products/'
  const dev = 'runtime:\n  kind: container\n  image: agent_platform:dev\n  workspace: /workspace\n'
  files.push(
    [products + 'go2w/product.yaml', 'id: rover\ncomponents: [navigation]\n'],
    [products + 'usv_px4/product.yaml', 'id: usv_px4\ncomponents: [navigation]\n'],
    [products + 'go2w/profiles/dev/profile.yaml', dev + [
      '  container:',
      '    name: agent_platform_go2w_dev',
      '    network: host',
      '    ipc: host',
      '    environment:',
      '      GO2W_NET_IFACE: "test0"',
      '    mounts: []',
      '    command: ["/bin/bash"]',
      'build:',
      '  workdir: ${QYWX_WORKSPACE}',
      '  setup: ["${ROS_SETUP}"]',
      '  command: ["./build.sh"]',
    ].join('\n')],
    [products + 'usv_px4/profiles/offline/profile.yaml', dev +
      'artifacts:\n  - id: nav\n    target: /opt/agent_platform\n    workspace_target: /workspace/vendor/nav\n    delivery: mount\n    read_only: true\n'],
  )
  await writeProjectDirectory(source, files)

  const canceled = await importHardwareProject(source, home, 'directory', async names => {
    assert.deepEqual(names, ['rover/dev', 'usv_px4/offline'])
    return undefined
  })
  assert.equal(canceled, undefined)
  assert.deepEqual(await readdir(home), [])

  const project = await importHardwareProject(source, home, 'directory', async () => 'rover/dev')
  assert.equal(project.info.runtimeKind, 'container')
  assert.equal(project.info.profile, 'rover/dev')
  assert.equal(project.info.image, 'agent_platform:dev')
  assert.equal(project.info.workspaceRoot, '/workspace')
  assert.equal(project.info.workingDirectory, '/workspace')
  assert.deepEqual(project.runOptions, {
    name: 'agent_platform_go2w_dev', network: 'host', ipc: 'host',
    environment: { GO2W_NET_IFACE: 'test0' }, mounts: [], command: ['/bin/bash'],
  })
  assert(project.info.skillsDirs.includes('/qywx-bundle/code/.qywx/development/common'))
  assert.equal(await readFile(join(project.root, 'workspace/project.txt'), 'utf8'), 'original source')
  await writeFile(join(project.root, 'workspace/project.txt'), 'go2w edit')
  assert.equal((await importHardwareProject(source, home, 'directory', async () => 'rover/dev')).root, project.root)
  assert.equal((await restoreHardwareProject(home, project.id, 'go2w/dev')).info.profile, 'rover/dev')
  assert.deepEqual(project.operations.build, {
    name: 'build', workdir: '/workspace', setup: ['/opt/ros/jazzy/setup.bash'], command: ['./build.sh'],
  })

  const offline = await importHardwareProject(source, home, 'directory', async () => 'usv_px4/offline')
  assert.notEqual(offline.id, project.id)
  assert.deepEqual(offline.artifacts.map(artifact => artifact.target), ['/opt/agent_platform', '/workspace/vendor/nav'])
  assert.equal(offline.artifacts[0].source, offline.artifacts[1].source)
  assert.equal(await readFile(join(offline.root, 'workspace/project.txt'), 'utf8'), 'original source')
})

test('rejects an artifact digest mismatch without publishing the project', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'fixture.zip')
  const home = join(directory, 'projects')
  await writeFile(zip, zipFile(projectFiles(await artifactArchive({ name: 'install/plugin', type: 'file' }), '0'.repeat(64))))
  await assert.rejects(importHardwareProject(zip, home), /Artifact SHA-256/)
  assert.deepEqual(await readdir(home), [])
})

test('applies each Artifact contract independently and restores a missing execution-mode cache from the saved Bundle', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'artifact.zip')
  const home = join(directory, 'projects')
  const payload = await artifactArchive([
    { name: 'install/plugin', type: 'file', mode: 0o755 },
    { name: 'install/setup.bash', type: 'file' },
  ])
  const files = projectFiles(payload)
  const entry = files.find(([file]) => file.endsWith('/qywx.yaml'))
  const manifest = files.find(([file]) => file.endsWith('/artifact.json'))
  const base = JSON.parse(manifest[1])
  const legacy = { ...base, rosDistro: 'jazzy', setup: 'setup.bash' }
  manifest[1] = JSON.stringify(legacy)
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /artifact\.json.*Unrecognized/)

  entry[1] = entry[1].replace('v1.2.1', 'v1.2.0')
  manifest[1] = JSON.stringify({ ...legacy, setup: 'missing.bash' })
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /Artifact 缺少 setup 文件/)

  const profile = files.find(([file]) => file.endsWith('/profile.yaml'))
  profile[1] += '    workspace_target: /ros2_ws/vendor/nav\n'
  manifest[1] = JSON.stringify(legacy)
  await writeFile(zip, zipFile(files))
  const project = await importHardwareProject(zip, home)
  const [artifact, alias] = project.artifacts
  assert.equal(artifact.setup, '/opt/nav/setup.bash')
  assert.equal(alias.setup, '/ros2_ws/vendor/nav/setup.bash')
  assert.equal(artifact.rosDistro, 'jazzy')
  await writeFile(join(project.root, 'state/session-fixture'), 'saved state')
  await rm(dirname(artifact.source), { recursive: true })
  await rm(zip)
  await ensureHardwareArtifacts(await restoreHardwareProject(home, project.id, project.info.profile))
  assert.equal(await readFile(join(project.root, 'state/session-fixture'), 'utf8'), 'saved state')
  if (process.platform !== 'win32') assert.equal((await stat(join(artifact.source, 'plugin'))).mode & 0o777, 0o755)
})

test('mounts Artifacts only at explicit Profile targets, leaving the colcon output writable', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'workspace-mount.zip')
  const home = join(directory, 'projects')
  const payload = await artifactArchive({ name: 'install/plugin', type: 'file' })
  const files = projectFiles(payload)
  const profile = files.find(([file]) => file.endsWith('/profile.yaml'))
  profile[1] += 'build:\n  workdir: /ros2_ws\n  command: [colcon, build, --merge-install]\n'
  profile[1] = profile[1].replace('/opt/nav', '/ros2_ws/prebuilt-nav')
  await writeFile(zip, zipFile(files))
  const project = await importHardwareProject(zip, home)
  assert.deepEqual(project.artifacts.map(artifact => artifact.target), ['/ros2_ws/prebuilt-nav'])
  assert.deepEqual(project.operations.build, {
    name: 'build', workdir: '/ros2_ws', setup: [], command: ['colcon', 'build', '--merge-install'],
  })

  const explicitTarget = profile[1]
  profile[1] = explicitTarget.replace('    delivery: mount', '    workspace_target: /ros2_ws/prebuilt-nav\n    delivery: mount')
  await writeFile(zip, zipFile(files))
  assert.deepEqual((await importHardwareProject(zip, home)).artifacts.map(artifact => artifact.target), ['/ros2_ws/prebuilt-nav'])

  profile[1] = profile[1].replace('workspace_target: /ros2_ws/prebuilt-nav', 'workspace_target: /opt/other')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /workspace_target.*必须在工作区内/)

  profile[1] = explicitTarget.split('\nbuild:')[0].replace('/ros2_ws/prebuilt-nav', '/ros2_ws/src/code/install')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /挂载目标冲突.*\/ros2_ws\/src\/code\/install/)
  profile[1] = explicitTarget

  profile[1] = profile[1].replace('/ros2_ws/prebuilt-nav', '/ros2_ws/install')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /挂载目标冲突.*\/ros2_ws\/install/)

  profile[1] = profile[1].replace('/ros2_ws/install', '/ros2_ws/delivery')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /挂载目标冲突.*\/ros2_ws\/delivery/)

  const defaultBuild = profile[1]
  for (const [target, command] of [
    ['output', 'colcon, build, --install-base=output'],
    ['build', 'colcon, build'],
    ['custom-logs', 'colcon, --log-base, custom-logs, build'],
  ]) {
    profile[1] = defaultBuild.replace('/ros2_ws/delivery', '/ros2_ws/' + target)
      .replace('colcon, build, --merge-install', command)
    await writeFile(zip, zipFile(files))
    await assert.rejects(importHardwareProject(zip, home), /挂载目标冲突/)
  }
  profile[1] = defaultBuild.replace('/ros2_ws/delivery', '/ros2_ws/prebuilt-nav')
    .replace('colcon, build, --merge-install', 'colcon, build, --install-base, output')
  await writeFile(zip, zipFile(files))
  const customOutput = await importHardwareProject(zip, home)
  assert.equal(customOutput.installDirectory, '/ros2_ws/output')
  profile[1] = defaultBuild

  profile[1] = profile[1].replace('/ros2_ws/delivery', '/opt/nav')
  profile[1] = profile[1].replace('build:', '  - id: other\n    target: /opt/other\n    delivery: mount\nbuild:')
  const release = files.find(([file]) => file.endsWith('/release-manifest.json'))
  const manifest = files.find(([file]) => file.endsWith('/artifact.json'))
  const meta = JSON.parse(release[1])
  meta.artifacts.push({ id: 'other', manifest: 'artifacts/other.json' })
  release[1] = JSON.stringify(meta)
  files.push([manifest[0].replace('artifact.json', 'other.json'), JSON.stringify({ ...JSON.parse(manifest[1]), id: 'other' })])
  await writeFile(zip, zipFile(files))
  const both = await importHardwareProject(zip, home)
  assert.deepEqual(both.artifacts.map(artifact => artifact.target), ['/opt/nav', '/opt/other'])

  profile[1] = profile[1].replace('/opt/other', '/opt/nav/overlap')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /挂载目标冲突.*\/opt\/nav/)
})

test('reuses the first placement when a directory template expands differently after restart', async t => {
  const RealDate = Date
  let now = RealDate.parse('2026-12-02T23:59:59Z')
  global.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now])) }
    static now() { return now }
  }
  t.after(() => { global.Date = RealDate })
  const directory = await temp(t)
  const home = join(directory, 'projects')
  const zip = join(directory, 'dated-workspace.zip')
  const payload = await artifactArchive({ name: 'install/plugin', type: 'file' })
  const files = projectFiles(payload)
  const sdk = files.find(([name]) => name.endsWith('/qywx.yaml'))
  sdk[1] = sdk[1]
    .replace('variables:\n', 'variables:\n  PROJECT_DIR: ${QYWX_WORKSPACE}/src/code-${utcdate:%Y%m%d}\n')
    .replace('target: ${QYWX_WORKSPACE}/src/code', 'target: ${PROJECT_DIR}')
  files.find(([name]) => name.endsWith('/profile.yaml'))[1] +=
    'build:\n  workdir: ${PROJECT_DIR}\n  command: [colcon, build]\n'
  await writeFile(zip, zipFile(files))
  const first = await importHardwareProject(zip, home)
  assert.equal(first.info.workingDirectory, '/ros2_ws/src/code-20261202')
  now = RealDate.parse('2026-12-03T00:00:01Z')

  const restored = await restoreHardwareProject(home, first.id, first.info.profile)
  const reimported = await importHardwareProject(zip, home)
  assert.equal(restored.info.workingDirectory, first.info.workingDirectory)
  assert.equal(reimported.info.workingDirectory, first.info.workingDirectory)
  assert.equal(restored.operations.build.workdir, first.info.workingDirectory)
  assert.equal(reimported.operations.build.workdir, first.info.workingDirectory)
  assert.equal(await readFile(join(first.root, 'workspace/src/code-20261202/project.txt'), 'utf8'), 'original source')
})

test('accepts QYWX v1.2.0 Compose instance scheduling and validates its fields', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'schedule.zip')
  const home = join(directory, 'projects')
  const payload = await artifactArchive({ name: 'install/setup.bash', type: 'file' })
  const files = projectFiles(payload)
  const entry = files.find(([file]) => file.endsWith('/qywx.yaml'))
  entry[1] = entry[1].replace('v1.2.1', 'v1.2.0')
  const artifact = files.find(([file]) => file.endsWith('/artifact.json'))
  artifact[1] = JSON.stringify({ ...JSON.parse(artifact[1]), rosDistro: 'jazzy', setup: 'setup.bash' })
  const profile = files.find(([file]) => file.endsWith('/profile.yaml'))
  profile[1] += 'startup:\n  instances:\n    main:\n      service: robot\n      scheduling:\n        mode: sequential\n        interval_seconds: 1\n      groups:\n        robot:\n          command: [ros2, run, example, driver]\n'
  await writeFile(zip, zipFile(files))
  const project = await importHardwareProject(zip, home)
  assert.deepEqual(project.operations.startup.map(group => group.name), ['startup.instances.main.groups.robot'])

  profile[1] = profile[1].replace('sequential', 'invalid-mode')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /profile\.yaml/)
})

test('rejects unsupported versions and duplicate manifest keys with file diagnostics', async t => {
  const directory = await temp(t)
  const zip = join(directory, 'invalid.zip')
  const home = join(directory, 'projects')
  const files = projectFiles(await artifactArchive({ name: 'install/plugin', type: 'file' }))
  const entry = files.find(([file]) => file.endsWith('/qywx.yaml'))
  const manifest = files.find(([file]) => file.endsWith('/release-manifest.json'))
  entry[1] = entry[1].replace('v1.2.1', 'v1.2.9')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /qywx\.yaml.*apiVersion/)
  manifest[1] = manifest[1].replace('"id":', '"id":"duplicate","id":')
  await writeFile(zip, zipFile(files))
  await assert.rejects(importHardwareProject(zip, home), /release-manifest\.json.*unique/i)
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
