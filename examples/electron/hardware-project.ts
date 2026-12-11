import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, posix, relative, sep } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { archivePath, copyProjectDirectory, unpackProjectArtifact, unpackProjectZip } from './project-archive'
import { isWithin, normalizeContainerPath, operationSchema, parseQywx, qywxId, qywxTemplateSnapshot, qywxTemplateSnapshotSchema, qywxTemplates, startupSchema, text, type QywxOperation } from './qywx-config'

const ARCHIVE_LIMIT = 128 * 1024 * 1024
const METADATA_LIMIT = 128 * 1024
const companionDocuments = ['agent-prompt.md', 'simulation-validation.md'] as const
export const HARDWARE_BUNDLE_MOUNT = '/qywx-bundle'
const directoryId = /^[a-z][a-z0-9_-]*$/
const imageName = z.string().max(255).regex(/^[a-z0-9][a-zA-Z0-9_./:-]*:[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/)
const containerPath = text.refine(path => path !== '/' && posix.resolve(path) === path && !path.includes('${') && !/[\\,\u0000-\u001f]/.test(path),
  '需要一个规范的容器内绝对路径')
const containerEnvKey = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/).refine(key =>
  !/^(?:(?:LOOM|ICODE|ANTHROPIC|CLAUDE|DEEPSEEK|OPENAI|LD|DYLD|BASH_FUNC)_|HOME$|IS_SANDBOX$|BASH_ENV$|ENV$)/i.test(key),
  '环境变量由宿主或 Runtime 保留')
const containerOptionsSchema = z.strictObject({
  name: text.optional(),
  network: text.optional(),
  ipc: text.optional(),
  environment: z.record(containerEnvKey, z.string().regex(/^[^\u0000\r\n]*$/)).optional(),
  command: z.array(text.regex(/^[^\u0000]*$/)).min(1).optional(),
  mounts: z.array(text).max(0, '额外挂载须由宿主配置').optional(),
  privileged: z.literal(false).optional(),
  devices: z.array(text).max(0).optional(),
  group_add: z.array(text).max(0).optional(),
})
const resolvedContainerOptions = containerOptionsSchema.extend({
  name: text.max(96).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/).optional(),
  network: z.enum(['none', 'bridge', 'host']).optional(),
  ipc: z.enum(['none', 'private', 'shareable', 'host']).optional(),
})
const releaseSchema = z.strictObject({
  id: qywxId,
  version: text,
  qywxDir: text,
  artifacts: z.array(z.strictObject({ id: qywxId, manifest: text })).default([]),
})
const sdkSchema = z.strictObject({
  apiVersion: z.enum(['qywx/v1.2.0', 'qywx/v1.2.1']),
  id: qywxId,
  name: z.string().optional(),
  description: z.string().optional(),
  variables: z.record(z.string(), z.string()).default({}),
  workspace: z.strictObject({ placement: z.strictObject({ target: text }), initialize: operationSchema.optional() }),
})
const productSchema = z.strictObject({
  id: qywxId, name: z.string().optional(), description: z.string().optional(), components: z.array(qywxId).min(1),
})
const profileSchema = z.strictObject({
  runtime: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('compose'), workspace: containerPath.optional(), file: text, project_name: text.optional(),
      wait_timeout_seconds: z.number().int().min(1).max(3600).optional(), environment: z.record(z.string(), z.string()).optional(),
    }),
    z.strictObject({ kind: z.literal('container'), workspace: containerPath.optional(), image: text, container: containerOptionsSchema.optional() }),
  ]),
  build: operationSchema.optional(),
  startup: startupSchema.optional(),
  artifacts: z.array(z.strictObject({
    id: qywxId, target: containerPath, workspace_target: containerPath.optional(),
    delivery: z.enum(['mount', 'copy']), read_only: z.literal(true).default(true),
  })).default([]),
})
const savedPlacementSchema = z.strictObject({ workingDirectory: containerPath, template: qywxTemplateSnapshotSchema })
const composeSchema = z.object({ services: z.record(text, z.object({ image: imageName })) })
const developmentCatalogSchema = z.strictObject({
  catalogs: z.array(z.strictObject({ path: text.regex(/^[a-z][a-z0-9_-]*\/catalog\.yaml$/) })).min(1),
})
const artifactSchema = z.strictObject({
  id: qywxId,
  version: text,
  architecture: text,
  format: z.literal('tar.gz'),
  payload: text,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  installRoot: text,
})
const artifactV120 = artifactSchema.extend({ rosDistro: text, setup: text })
type Version = z.infer<typeof sdkSchema>['apiVersion']

interface HardwareArtifact {
  source: string
  target: string
  architecture: string
  rosDistro?: string
  setup?: string
}

export interface HardwareProjectInfo {
  name: string
  profile: string
  runtimeKind: 'compose' | 'container'
  image: string
  workspaceRoot: string
  workingDirectory: string
  domainKnowledgeDir: string
  skillsDirs: string[]
  exampleTask?: string
  apiVersion: Version
}

export interface HardwareProject {
  info: HardwareProjectInfo
  id: string
  root: string
  bundle: string
  setupScript?: string
  installDirectory: string
  artifacts: HardwareArtifact[]
  operations: { initialize?: QywxOperation; build?: QywxOperation; startup: QywxOperation[] }
  artifactInputs: Array<Awaited<ReturnType<typeof readArtifact>>>
  runOptions?: z.infer<typeof resolvedContainerOptions>
}

export type HardwareProjectSource = 'zip' | 'directory'
type ChooseHardwareProfile = (profiles: string[]) => Promise<string | undefined>

async function statIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
}

async function checkedRead(path: string, limit: number, optional: true): Promise<Buffer | undefined>
async function checkedRead(path: string, limit: number, optional?: false): Promise<Buffer>
async function checkedRead(path: string, limit: number, optional = false): Promise<Buffer | undefined> {
  const stat = await statIfPresent(path)
  if (optional && !stat) return undefined
  if (!stat?.isFile() || stat.size > limit) throw new Error(`文件缺失、类型无效或超过大小限制：${path}`)
  const data = await readFile(path)
  if (data.byteLength > limit) throw new Error(`文件超过大小限制：${path}`)
  return data
}

function parseYaml(data: Buffer): unknown {
  return parse(new TextDecoder('utf-8', { fatal: true }).decode(data), { maxAliasCount: 0 })
}

async function readConfig<T>(path: string, schema: z.ZodType<T>, json = false) {
  return parseQywx(await checkedRead(path, METADATA_LIMIT), path, schema, json)
}

async function readDevelopmentSkills(qywxDir: string, domainKnowledgeDir: string): Promise<string[]> {
  const developmentDir = join(qywxDir, 'development')
  const rootPath = join(developmentDir, 'catalog.yaml')
  const root = await checkedRead(rootPath, METADATA_LIMIT, true)
  const directories = new Set<string>()
  if (root) {
    for (const { path } of parseQywx(root, rootPath, developmentCatalogSchema).catalogs) {
      const directory = posix.dirname(path)
      if (directories.has(directory)) throw new Error(`${rootPath}：重复的 Catalog 引用 ${path}`)
      const catalog = join(developmentDir, path)
      await requireLocalPath(developmentDir, catalog)
      await checkedRead(catalog, METADATA_LIMIT)
      directories.add(directory)
    }
  } else if ((await statIfPresent(developmentDir))?.isDirectory()) {
    for (const entry of await readdir(developmentDir, { withFileTypes: true })) {
      if (entry.isDirectory()) directories.add(entry.name)
    }
  }
  const skillsDirs: string[] = []
  for (const directory of directories) {
    const hostDirectory = join(developmentDir, directory)
    for (const entry of await readdir(hostDirectory, { withFileTypes: true })) {
      if (entry.isDirectory() && (await statIfPresent(join(hostDirectory, entry.name, 'SKILL.md')))?.isFile()) {
        skillsDirs.push(posix.join(domainKnowledgeDir, 'development', directory))
        break
      }
    }
  }
  return skillsDirs
}

async function findBundle(root: string, remainingLevels = 2): Promise<string[]> {
  if ((await statIfPresent(join(root, 'release-manifest.json')))?.isFile()) return [root]
  if (remainingLevels === 0) return []
  const children = await readdir(root, { withFileTypes: true })
  const matches: string[] = []
  for (const child of children) {
    if (child.isDirectory() && child.name !== '__MACOSX') {
      matches.push(...await findBundle(join(root, child.name), remainingLevels - 1))
    }
  }
  return matches
}

async function requireBundle(root: string): Promise<string> {
  const bundles = await findBundle(root)
  if (bundles.length !== 1) throw new Error('导入内容需要且只支持一个 QYWX Delivery Bundle')
  return bundles[0]
}

async function requireLocalPath(root: string, path: string) {
  const fromRoot = relative(root, path)
  if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep)) {
    throw new Error(`路径超出项目范围：${path}`)
  }
  const expected = join(await realpath(root), fromRoot)
  if (await realpath(path) !== expected) throw new Error(`项目路径含符号链接：${path}`)
}

async function findProfiles(qywxDir: string) {
  const root = join(qywxDir, 'products')
  const matches: Array<{ name: string; legacyName: string; directory: string }> = []
  const productIds = new Set<string>()
  const productRoot = await statIfPresent(root)
  if (!productRoot) return matches
  if (!productRoot.isDirectory()) throw new Error(`产品目录无效：${root}`)
  for (const product of await readdir(root, { withFileTypes: true })) {
    if (product.name.startsWith('.')) continue
    if (product.isSymbolicLink()) throw new Error(`产品目录不能使用符号链接：${product.name}`)
    if (!product.isDirectory()) continue
    if (!directoryId.test(product.name)) throw new Error(`产品目录名无效：${product.name}`)
    const config = await readConfig(join(root, product.name, 'product.yaml'), productSchema)
    if (productIds.has(config.id) || new Set(config.components).size !== config.components.length) {
      throw new Error(`产品或组件 ID 重复：${join(root, product.name, 'product.yaml')}`)
    }
    productIds.add(config.id)
    const profiles = join(root, product.name, 'profiles')
    const profileRoot = await statIfPresent(profiles)
    if (!profileRoot) continue
    if (!profileRoot.isDirectory()) throw new Error(`Profile 目录无效：${profiles}`)
    for (const profile of await readdir(profiles, { withFileTypes: true })) {
      if (profile.name.startsWith('.')) continue
      if (profile.isSymbolicLink()) throw new Error(`Profile 目录不能使用符号链接：${profile.name}`)
      if (!profile.isDirectory()) continue
      const directory = join(profiles, profile.name)
      if (!directoryId.test(profile.name) || !(await statIfPresent(join(directory, 'profile.yaml')))?.isFile()) {
        throw new Error(`Profile 目录名或配置文件无效：${directory}`)
      }
      matches.push({ name: `${config.id}/${profile.name}`, legacyName: `${product.name}/${profile.name}`, directory })
    }
  }
  return matches.sort((a, b) => a.name.localeCompare(b.name))
}

async function readComposeImage(file: string, directory: string, containerProfileDir: string, bundle: string) {
  const containerFile = posix.isAbsolute(file) ? file : posix.join(containerProfileDir, file)
  const hostFile = join(directory, ...posix.relative(containerProfileDir, normalizeContainerPath(containerFile)).split('/'))
  await requireLocalPath(bundle, hostFile)
  const result = composeSchema.safeParse(parseYaml(await checkedRead(hostFile, METADATA_LIMIT)))
  if (!result.success) throw new Error(`${hostFile}：Compose 镜像开发模式需要有效的服务和明确带标签的 image`)
  const compose = result.data
  const services = Object.entries(compose.services)
  if (services.length !== 1) throw new Error('开发环境需要且只支持一个 Compose 服务')
  return { service: services[0][0], image: services[0][1].image }
}

async function readArtifact(bundle: string, manifestPath: string, id: string, version: Version) {
  const path = join(bundle, archivePath(manifestPath))
  await requireLocalPath(bundle, path)
  const artifact = await readConfig(path, version === 'qywx/v1.2.0' ? artifactV120 : artifactSchema, true)
  if (artifact.id !== id) throw new Error(`Artifact 标识不匹配：${id}`)
  if (!artifact.payload.endsWith('.tar.gz')) throw new Error(`Artifact payload 必须是 .tar.gz：${path}`)
  const payloadPath = join(dirname(path), archivePath(artifact.payload))
  const install = archivePath(artifact.installRoot)
  const legacy = version === 'qywx/v1.2.0' ? artifactV120.parse(artifact) : undefined
  const setup = legacy && archivePath(legacy.setup)
  const directory = join('artifacts', id, `${artifact.sha256}-exec-v1`)
  return { path, payloadPath, artifact, directory, install, setup, rosDistro: legacy?.rosDistro }
}

async function materializeArtifact(root: string, { path, payloadPath, artifact, directory, install, setup }: Awaited<ReturnType<typeof readArtifact>>) {
  const destination = join(root, directory)
  const existing = await statIfPresent(destination)
  if (existing) {
    if (!existing.isDirectory()) throw new Error(`Artifact 缓存不是目录：${destination}`)
    await verifyInstall(destination)
    return
  }
  await requireLocalPath(dirname(path), payloadPath)
  const payload = await checkedRead(payloadPath, ARCHIVE_LIMIT)
  if (createHash('sha256').update(payload).digest('hex') !== artifact.sha256) {
    throw new Error(`Artifact SHA-256 校验失败：${artifact.id}`)
  }
  await mkdir(dirname(destination), { recursive: true })
  await requireLocalPath(root, dirname(destination))
  const stage = await mkdtemp(join(dirname(destination), '.extract-'))
  try {
    await unpackProjectArtifact(payload, stage)
    await verifyInstall(stage)
    try {
      await rename(stage, destination)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      await verifyInstall(destination)
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }

  async function verifyInstall(base: string) {
    const path = join(base, install)
    if (!(await statIfPresent(path))?.isDirectory()) throw new Error(`Artifact 缺少安装目录：${artifact.id}`)
    await requireLocalPath(root, path)
    if (setup) {
      const script = join(path, setup)
      if (!(await statIfPresent(script))?.isFile()) throw new Error(`Artifact 缺少 setup 文件：${artifact.id} / ${setup}`)
      await requireLocalPath(path, script)
    }
  }
}

async function stageZip(zipPath: string, source: string): Promise<string> {
  if (extname(zipPath).toLowerCase() !== '.zip') throw new Error('请选择 ZIP 文件')
  const contents = await checkedRead(zipPath, ARCHIVE_LIMIT)
  await mkdir(source)
  await unpackProjectZip(contents, source)
  return createHash('sha256').update(contents).digest('hex')
}

async function stageDirectory(directory: string, source: string): Promise<string> {
  if (!(await lstat(directory)).isDirectory()) throw new Error('请选择普通的硬件项目目录')
  const root = await realpath(directory)
  const bundle = await requireBundle(root)
  if (bundle === root) return copyProjectDirectory(root, source)
  const paths = [bundle]
  for (const name of companionDocuments) {
    const path = join(dirname(bundle), name)
    if (await statIfPresent(path)) paths.push(path)
  }
  return copyProjectDirectory(root, source, paths.map(path => relative(root, path).split(sep).join('/')))
}

async function readProjectSource(source: string) {
  const bundle = await requireBundle(source)
  const releasePath = join(bundle, 'release-manifest.json')
  const release = await readConfig(releasePath, releaseSchema, true)
  if (new Set(release.artifacts.map(artifact => artifact.id)).size !== release.artifacts.length) {
    throw new Error(`${releasePath}：artifacts ID 重复`)
  }
  for (const { manifest } of release.artifacts) archivePath(manifest)
  const qywxRelativePath = archivePath(release.qywxDir)
  const qywxDir = join(bundle, qywxRelativePath)
  if (basename(qywxDir) !== '.qywx' || qywxDir === join(bundle, '.qywx')) throw new Error('清单需指定 Bundle 内项目的 .qywx 目录')
  await requireLocalPath(bundle, qywxDir)
  const sdk = await readConfig(join(qywxDir, 'qywx.yaml'), sdkSchema)
  const profiles = await findProfiles(qywxDir)
  if (!profiles.length) throw new Error('项目中没有找到 QYWX Docker Profile')
  const docsSource = bundle === source ? source : dirname(bundle)
  return { bundle, release, qywxRelativePath, qywxDir, sdk, profiles, docsSource }
}

async function resolveHardwareProject(
  root: string, id: string, selected: string, source: Awaited<ReturnType<typeof readProjectSource>>,
  { stage, savedPlacement }: { stage?: string; savedPlacement?: z.infer<typeof savedPlacementSchema> } = {},
) {
  const { bundle, release, qywxRelativePath, qywxDir, sdk, profiles, docsSource } = source
  const profileLocation = profiles.find(profile => profile.name === selected)
  if (!profileLocation) throw new Error(`QYWX Docker Profile 不存在：${selected}`)
  const profilePath = join(profileLocation.directory, 'profile.yaml')
  const { runtime, build, startup, artifacts: declaredArtifacts } = await readConfig(profilePath, profileSchema)
  const workspaceRoot = runtime.workspace ?? (runtime.kind === 'compose' ? '/ros2_ws' : '/workspace')
  const domainKnowledgeDir = posix.join(HARDWARE_BUNDLE_MOUNT, qywxRelativePath)
  const snapshot = savedPlacement?.template ?? qywxTemplateSnapshot()
  const beforePlacement = qywxTemplates(snapshot, workspaceRoot, posix.dirname(domainKnowledgeDir),
    posix.join(domainKnowledgeDir, 'qywx.yaml'), sdk.variables)
  const placement = savedPlacement?.workingDirectory
    ?? beforePlacement.expand(sdk.workspace.placement.target, posix.join(domainKnowledgeDir, 'qywx.yaml'))
  const workingDirectory = resolvePath(workspaceRoot, placement)
  if (!isWithin(workspaceRoot, workingDirectory)) throw new Error(`workspace.placement.target 超出工作区：${placement}`)
  const sourcePlacement = posix.relative(workspaceRoot, workingDirectory)
  const qywxFile = posix.join(workingDirectory, '.qywx', 'qywx.yaml')
  const profileFile = posix.join(workingDirectory, ...relative(dirname(qywxDir), profilePath).split(sep))
  const templates = qywxTemplates(snapshot, workspaceRoot, workingDirectory, qywxFile, sdk.variables)
  const expand = (value: string) => templates.expand(value, profileFile)
  const compose = runtime.kind === 'compose'
    ? await readComposeImage(expand(runtime.file), profileLocation.directory, posix.dirname(profileFile), bundle)
    : undefined
  const image = imageName.parse(runtime.kind === 'container' ? expand(runtime.image) : compose!.image)
  const container = runtime.kind === 'container' ? runtime.container : undefined
  const runOptions = container && resolvedContainerOptions.parse({
    ...container,
    ...(container.name && { name: expand(container.name) }),
    ...(container.network && { network: expand(container.network) }),
    ...(container.ipc && { ipc: expand(container.ipc) }),
    ...(container.command && { command: container.command.map(expand) }),
    ...(container.environment && { environment: expandEnvironment(container.environment, expand) }),
  })
  const rosBaseSetup = /^\/opt\/ros\/[a-z0-9_-]+\/setup\.bash$/
  const declaredRosSetup = templates.variables.get('ROS_SETUP')
  if (declaredRosSetup !== undefined && !rosBaseSetup.test(declaredRosSetup)) {
    throw new Error('Demo 的基础 ROS_SETUP 必须使用镜像内的 /opt/ros/<发行版>/setup.bash')
  }
  const operations: HardwareProject['operations'] = { startup: [] }
  if (sdk.workspace.initialize) operations.initialize = resolveOperation('workspace.initialize', sdk.workspace.initialize, qywxFile)
  if (build) operations.build = resolveOperation('build', build, profileFile)
  const setupScript = declaredRosSetup ?? operations.build?.setup.find(path => rosBaseSetup.test(path))
  if (startup && startup.executor !== 'none') {
    if ('groups' in startup && runtime.kind === 'container') {
      for (const [name, group] of Object.entries(startup.groups)) {
        operations.startup.push(resolveOperation(`startup.groups.${name}`, group, profileFile, true))
      }
    } else if ('instances' in startup && compose) {
      const services = new Set<string>()
      for (const [name, instance] of Object.entries(startup.instances)) {
        if (instance.service !== compose.service || services.has(instance.service)) {
          throw new Error(`startup.instances.${name}.service 无效或重复：${instance.service}`)
        }
        services.add(instance.service)
        for (const [groupName, group] of Object.entries(instance.groups)) {
          operations.startup.push(resolveOperation(`startup.instances.${name}.groups.${groupName}`, group, profileFile, true))
        }
      }
    } else {
      throw new Error(`${profilePath}：startup 类型与 runtime.kind 不一致`)
    }
  }
  const skillsDirs = await readDevelopmentSkills(qywxDir, domainKnowledgeDir)

  const defaultOutputs = [...new Set([workspaceRoot, workingDirectory, operations.build?.workdir ?? workspaceRoot])]
    .flatMap(workdir => ['build', 'install', 'log'].map(name => posix.join(workdir, name)))
  const artifacts: HardwareProject['artifacts'] = []
  const artifactInputs: HardwareProject['artifactInputs'] = []
  const buildOutputs = colconBuildOutputs(operations.build)
  for (const { id: artifactId, target, workspace_target: workspaceTarget, delivery } of declaredArtifacts) {
    const record = release.artifacts.find(artifact => artifact.id === artifactId)
    if (!record || artifactInputs.some(input => input.artifact.id === artifactId)) {
      throw new Error(`Artifact 清单缺失或 Profile 重复选择制品：${artifactId}`)
    }
    if (delivery === 'copy') {
      throw new Error(`Demo 暂不支持 Artifact delivery: copy：${artifactId}`)
    }
    if (workspaceTarget && !isWithin(workspaceRoot, workspaceTarget)) {
      throw new Error(`Artifact ${artifactId} 的 workspace_target 必须在工作区内：${workspaceTarget}`)
    }
    const input = await readArtifact(bundle, record.manifest, artifactId, sdk.apiVersion)
    const installPath = join(root, input.directory, input.install)
    addArtifactMount(installPath, target, input)
    if (workspaceTarget && workspaceTarget !== target) addArtifactMount(installPath, workspaceTarget, input)
    if (stage) await materializeArtifact(stage, input)
    artifactInputs.push(stage ? {
      ...input, path: join(root, relative(stage, input.path)), payloadPath: join(root, relative(stage, input.payloadPath)),
    } : input)
  }
  for (const group of operations.startup) {
    for (const setup of group.setup) {
      const artifact = artifacts.find(candidate => isWithin(candidate.target, setup))
      if (artifact?.setup && artifact.setup !== setup) {
        throw new Error(`${group.name}.setup 与 v1.2.0 Artifact 声明不一致：${setup}`)
      }
    }
  }

  const guide = await checkedRead(join(docsSource, 'agent-prompt.md'), METADATA_LIMIT, true)
  const exampleTask = guide?.toString('utf8').match(/^## 用户提示\s*\r?\n\s*```(?:text)?\s*\r?\n([\s\S]*?)\r?\n```/m)?.[1].trim()
  const project: HardwareProject = {
    info: {
      name: sdk.name ?? sdk.id, apiVersion: sdk.apiVersion, profile: profileLocation.name, runtimeKind: runtime.kind, image,
      workspaceRoot, workingDirectory, domainKnowledgeDir, skillsDirs, exampleTask,
    },
    id, root, bundle: join(root, relative(stage ?? root, bundle)),
    installDirectory: buildOutputs?.install ?? posix.join(workspaceRoot, 'install'),
    setupScript, artifacts, artifactInputs, operations,
    runOptions,
  }
  return { project, sourcePlacement, placement: { workingDirectory, template: snapshot } }

  function addArtifactMount(source: string, target: string, input: HardwareProject['artifactInputs'][number]) {
    const reserved = [
      '/opt/loom', '/opt/ros', '/var/loom-home/.loom', HARDWARE_BUNDLE_MOUNT,
      posix.join(workingDirectory, '.qywx'), posix.join(workspaceRoot, 'delivery'),
      ...defaultOutputs, ...Object.values(buildOutputs ?? {}), ...artifacts.map(artifact => artifact.target),
    ]
    const overlap = reserved.find(path => isWithin(path, target) || isWithin(target, path))
    if (overlap || isWithin(target, workspaceRoot) || isWithin(target, workingDirectory)) {
      throw new Error(`Artifact ${input.artifact.id} 挂载目标冲突：${target} 与 ${overlap ?? workingDirectory}`)
    }
    if (!target.startsWith('/opt/') && !isWithin(workspaceRoot, target)) {
      throw new Error(`Demo 仅支持 /opt 或 workspace 下的 Artifact 挂载目录：${target}`)
    }
    artifacts.push({
      source, target, architecture: input.artifact.architecture,
      ...(input.setup && { setup: posix.join(target, input.setup), rosDistro: input.rosDistro }),
    })
  }

  function resolveOperation(
    name: string, operation: Omit<QywxOperation, 'name' | 'workdir' | 'setup'> & { workdir?: string; setup?: string[] }, file: string, group = false,
  ): QywxOperation {
    const expand = (value: string) => templates.expand(value, file)
    const workdir = group ? containerPath.parse(operation.workdir ?? workspaceRoot)
      : resolvePath(workspaceRoot, expand(operation.workdir ?? workspaceRoot))
    if (!group && !isWithin(workspaceRoot, workdir)) throw new Error(`${name}.workdir 超出工作区：${workdir}`)
    const setup = (operation.setup ?? []).map(value => resolvePath(workdir, expand(value)))
    if (new Set(setup).size !== setup.length) throw new Error(`${name}.setup 路径重复`)
    const command = z.array(text).min(1).parse(operation.command.map(expand))
    return {
      name, workdir, setup, command,
      ...(operation.interpreter && { interpreter: z.array(text).min(1).parse(operation.interpreter.map(expand)) }),
      ...(operation.environment && { environment: expandEnvironment(operation.environment, expand) }),
      ...(operation.user && { user: operation.user }),
    }
  }
}

function colconBuildOutputs(build: QywxOperation | undefined) {
  if (!build || posix.basename(build.command[0]) !== 'colcon' || !build.command.includes('build')) return
  const outputNames = { '--build-base': 'build', '--install-base': 'install', '--log-base': 'log' } as const
  const outputs = { build: 'build', install: 'install', log: 'log' }
  for (const [index, arg] of build.command.entries()) {
    if (arg === '--') break
    const separator = arg.indexOf('=')
    const option = separator < 0 ? arg : arg.slice(0, separator)
    if (!Object.hasOwn(outputNames, option)) continue
    const value = separator < 0 ? build.command[index + 1] : arg.slice(separator + 1)
    if (value && !value.startsWith('--')) outputs[outputNames[option as keyof typeof outputNames]] = value
  }
  return {
    build: normalizeContainerPath(posix.resolve(build.workdir, outputs.build)),
    install: normalizeContainerPath(posix.resolve(build.workdir, outputs.install)),
    log: normalizeContainerPath(posix.resolve(build.workdir, outputs.log)),
  }
}

function expandEnvironment(environment: Record<string, string>, expand: (value: string) => string) {
  return Object.fromEntries(Object.entries(environment).map(([key, value]) => [key, expand(value)]))
}

function resolvePath(base: string, value: string) {
  if (value.split('/').includes('..')) throw new Error(`不允许路径越界：${value}`)
  return normalizeContainerPath(posix.isAbsolute(value) ? value : posix.join(base, value))
}

export async function ensureHardwareArtifacts(project: HardwareProject) {
  for (const input of project.artifactInputs) await materializeArtifact(project.root, input)
}

export async function restoreHardwareProject(
  home: string, id: string, profile: string, { preferLegacyName = false } = {},
): Promise<HardwareProject> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('无效的硬件项目标识')
  const root = join(await realpath(home), id)
  for (const path of [root, join(root, 'source'), join(root, 'workspace'), join(root, 'state')]) {
    if (!(await statIfPresent(path))?.isDirectory()) throw new Error('找不到已导入的硬件项目或其工作区')
  }
  const source = await readProjectSource(join(root, 'source'))
  const canonical = source.profiles.find(entry => entry.name === profile)
  const legacy = source.profiles.find(entry => entry.legacyName === profile)
  const selected = preferLegacyName ? legacy ?? canonical : canonical ?? legacy
  const placementPath = join(root, 'placement.json')
  const placement = await checkedRead(placementPath, METADATA_LIMIT, true)
  const savedPlacement = placement && parseQywx(placement, placementPath, savedPlacementSchema, true)
  return (await resolveHardwareProject(root, id, selected?.name ?? profile, source, { savedPlacement })).project
}

export async function importHardwareProject(
  path: string, home: string, kind: HardwareProjectSource = 'zip', chooseProfile?: ChooseHardwareProfile,
): Promise<HardwareProject | undefined> {
  await mkdir(home, { recursive: true, mode: 0o700 })
  const projectHome = await realpath(home)
  const stage = await mkdtemp(join(projectHome, '.import-'))
  try {
    const source = join(stage, 'source')
    const sourceId = kind === 'directory' ? await stageDirectory(path, source) : await stageZip(path, source)
    const projectSource = await readProjectSource(source)
    const names = projectSource.profiles.map(profile => profile.name)
    if (names.length > 1 && !chooseProfile) throw new Error(`请选择 QYWX Docker Profile：${names.join('、')}`)
    const selected = names.length === 1 ? names[0] : await chooseProfile!(names)
    if (selected === undefined) return undefined
    const location = projectSource.profiles.find(profile => profile.name === selected)
    if (!location) throw new Error(`QYWX Docker Profile 不存在：${selected}`)
    // The disk key continues to identify the same imported directory even when its canonical Product ID differs.
    const id = names.length === 1 ? sourceId : createHash('sha256').update(JSON.stringify([sourceId, location.legacyName])).digest('hex')
    const root = join(projectHome, id)
    const reuse = async () => {
      const existing = await restoreHardwareProject(projectHome, id, selected)
      await ensureHardwareArtifacts(existing)
      return existing
    }
    if ((await statIfPresent(root))?.isDirectory()) return await reuse()
    const { project, sourcePlacement, placement } = await resolveHardwareProject(root, id, selected, projectSource, { stage })
    const workspace = join(stage, 'workspace')
    await cp(dirname(projectSource.qywxDir), join(workspace, sourcePlacement), { recursive: true, errorOnExist: true, force: false })
    const docs = join(workspace, '.qywx-import')
    await mkdir(docs, { recursive: true })
    for (const name of companionDocuments) {
      const data = await checkedRead(join(projectSource.docsSource, name), METADATA_LIMIT, true)
      if (data) await writeFile(join(docs, name), data, { flag: 'wx' })
    }
    await mkdir(join(workspace, 'delivery'), { recursive: true })
    await mkdir(join(workspace, 'log', 'ros'), { recursive: true })
    await mkdir(join(stage, 'state'), { mode: 0o700 })
    await writeFile(join(stage, 'placement.json'), JSON.stringify(placement), { flag: 'wx', mode: 0o600 })

    try {
      await rename(stage, root)
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (!['EEXIST', 'ENOTEMPTY'].includes(code ?? '') || !(await statIfPresent(root))?.isDirectory()) throw error
      return await reuse()
    }
    return project
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
