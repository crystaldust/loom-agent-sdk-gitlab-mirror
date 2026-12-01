import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, posix, relative, sep } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { archivePath, copyProjectDirectory, unpackProjectArtifact, unpackProjectZip } from './project-archive'

const ARCHIVE_LIMIT = 128 * 1024 * 1024
const METADATA_LIMIT = 128 * 1024
const companionDocuments = ['agent-prompt.md', 'simulation-validation.md'] as const
export const HARDWARE_BUNDLE_MOUNT = '/qywx-bundle'
const text = z.string().min(1)
const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
const imageName = z.string().max(255).regex(/^[a-z0-9][a-zA-Z0-9_./:@-]*$/)
const containerPath = text.refine(path => path !== '/' && posix.resolve(path) === path && !/[\\,\u0000-\u001f]/.test(path),
  '需要一个规范的容器内绝对路径')
const containerEnvKey = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/).refine(key =>
  !/^(?:(?:LOOM|ICODE|ANTHROPIC|CLAUDE|DEEPSEEK|OPENAI|LD|DYLD|BASH_FUNC)_|HOME$|IS_SANDBOX$|BASH_ENV$|ENV$)/i.test(key),
  '环境变量由宿主或 Runtime 保留')
const containerOptionsSchema = z.strictObject({
  name: text.max(96).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/).optional(),
  network: z.enum(['none', 'bridge', 'host']).optional(),
  ipc: z.enum(['none', 'private', 'shareable', 'host']).optional(),
  environment: z.record(containerEnvKey, z.string().regex(/^[^\u0000\r\n]*$/)).optional(),
  command: z.array(text.regex(/^[^\u0000]*$/)).min(1).optional(),
  mounts: z.array(text).max(0, '额外挂载须由宿主配置').optional(),
  privileged: z.literal(false).optional(),
  devices: z.array(text).max(0).optional(),
  group_add: z.array(text).max(0).optional(),
})
const releaseSchema = z.object({
  id: identifier,
  qywxDir: text,
  artifacts: z.array(z.object({ id: identifier, manifest: text })).default([]),
})
const sdkSchema = z.object({
  apiVersion: z.string().regex(/^qywx\/v1\./),
  name: text,
  variables: z.object({ ROS_SETUP: z.string().regex(/^\/opt\/ros\/[a-z0-9_-]+\/setup\.bash$/) }),
  workspace: z.object({ placement: z.object({ target: text }) }),
})
const profileSchema = z.object({
  runtime: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('compose'), workspace: z.literal('/ros2_ws'), file: text }),
    z.object({ kind: z.literal('container'), workspace: containerPath, image: imageName, container: containerOptionsSchema.optional() }),
  ]),
  artifacts: z.array(z.object({
    id: identifier, target: text, delivery: z.literal('mount'), read_only: z.literal(true),
  })).default([]),
})
const composeSchema = z.object({ services: z.record(text, z.object({ image: imageName })) })
const developmentCatalogSchema = z.object({ catalogs: z.array(z.object({ path: text })) })
const artifactSchema = z.object({
  id: identifier,
  architecture: z.literal('x86_64'),
  format: z.literal('tar.gz'),
  payload: text,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  installRoot: text,
})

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
}

export interface HardwareProject {
  info: HardwareProjectInfo
  id: string
  root: string
  bundle: string
  setupScript: string
  artifacts: Array<{ source: string; target: string }>
  runOptions?: z.infer<typeof containerOptionsSchema>
}

export function hardwareWorkspaceBinding(root: string, workspaceId: string, workspaceRoot: string) {
  return {
    workspaceId,
    hostStateDir: join(root, 'state'),
    mounts: [{ hostPath: join(root, 'workspace'), containerPath: workspaceRoot, readOnly: false }],
  }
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
  if (!stat?.isFile() || stat.size > limit) throw new Error(`文件缺失、类型无效或超过大小限制：${basename(path)}`)
  const data = await readFile(path)
  if (data.byteLength > limit) throw new Error(`文件超过大小限制：${basename(path)}`)
  return data
}

function parseYaml(data: Buffer): unknown {
  return parse(data.toString('utf8'), { maxAliasCount: 0 })
}

async function readDevelopmentSkills(qywxDir: string, domainKnowledgeDir: string): Promise<string[]> {
  const developmentDir = join(qywxDir, 'development')
  const root = await checkedRead(join(developmentDir, 'catalog.yaml'), METADATA_LIMIT, true)
  const directories = new Set<string>()
  if (root) {
    for (const { path } of developmentCatalogSchema.parse(parseYaml(root)).catalogs) {
      const catalog = archivePath(path)
      await checkedRead(join(developmentDir, catalog), METADATA_LIMIT)
      directories.add(posix.dirname(catalog))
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

async function findProfiles(qywxDir: string) {
  const root = join(qywxDir, 'products')
  const matches: Array<{ name: string; directory: string }> = []
  if (!(await statIfPresent(root))?.isDirectory()) return matches
  for (const product of await readdir(root, { withFileTypes: true })) {
    if (!product.isDirectory()) continue
    const profiles = join(root, product.name, 'profiles')
    if (!(await statIfPresent(profiles))?.isDirectory()) continue
    for (const profile of await readdir(profiles, { withFileTypes: true })) {
      const directory = join(profiles, profile.name)
      if (profile.isDirectory() && (await statIfPresent(join(directory, 'profile.yaml')))?.isFile()) {
        matches.push({ name: `${product.name}/${profile.name}`, directory })
      }
    }
  }
  return matches.sort((a, b) => a.name.localeCompare(b.name))
}

async function readRuntimeImage(runtime: z.infer<typeof profileSchema>['runtime'], directory: string) {
  if (runtime.kind === 'container') return runtime.image
  const file = archivePath(runtime.file.replace(/^\$\{SOURCE_DIR\}\//, ''))
  const compose = composeSchema.parse(parseYaml(await checkedRead(join(directory, file), METADATA_LIMIT)))
  const services = Object.values(compose.services)
  if (services.length !== 1) throw new Error('开发环境需要且只支持一个 Compose 服务')
  return services[0].image
}

async function readArtifact(bundle: string, manifestPath: string, id: string) {
  const path = join(bundle, archivePath(manifestPath))
  const artifact = artifactSchema.parse(JSON.parse((await checkedRead(path, METADATA_LIMIT)).toString('utf8')))
  if (artifact.id !== id) throw new Error(`Artifact 标识不匹配：${id}`)
  const directory = join('artifacts', id)
  const install = join(directory, archivePath(artifact.installRoot))
  return { path, artifact, directory, install }
}

async function materializeArtifact(stage: string, { path, artifact, directory, install }: Awaited<ReturnType<typeof readArtifact>>) {
  const payload = await checkedRead(join(dirname(path), archivePath(artifact.payload)), ARCHIVE_LIMIT)
  if (createHash('sha256').update(payload).digest('hex') !== artifact.sha256) {
    throw new Error(`Artifact SHA-256 校验失败：${artifact.id}`)
  }
  await unpackProjectArtifact(payload, join(stage, directory))
  if (!(await statIfPresent(join(stage, install)))?.isDirectory()) throw new Error(`Artifact 缺少安装目录：${artifact.id}`)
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
  const release = releaseSchema.parse(JSON.parse((await checkedRead(join(bundle, 'release-manifest.json'), METADATA_LIMIT)).toString('utf8')))
  const qywxRelativePath = archivePath(release.qywxDir)
  const qywxDir = join(bundle, qywxRelativePath)
  if (basename(qywxDir) !== '.qywx' || qywxDir === join(bundle, '.qywx')) throw new Error('清单需指定 Bundle 内项目的 .qywx 目录')
  const sdk = sdkSchema.parse(parseYaml(await checkedRead(join(qywxDir, 'qywx.yaml'), METADATA_LIMIT)))
  const profiles = await findProfiles(qywxDir)
  if (!profiles.length) throw new Error('项目中没有找到 QYWX Docker Profile')
  const docsSource = bundle === source ? source : dirname(bundle)
  return { bundle, release, qywxRelativePath, qywxDir, sdk, profiles, docsSource }
}

async function resolveHardwareProject(
  root: string, id: string, selected: string, source: Awaited<ReturnType<typeof readProjectSource>>, stage?: string,
) {
  const { bundle, release, qywxRelativePath, qywxDir, sdk, profiles, docsSource } = source
  const profileLocation = profiles.find(profile => profile.name === selected)
  if (!profileLocation) throw new Error(`QYWX Docker Profile 不存在：${selected}`)
  const { runtime, artifacts: declaredArtifacts } = profileSchema.parse(parseYaml(
    await checkedRead(join(profileLocation.directory, 'profile.yaml'), METADATA_LIMIT)))
  const image = await readRuntimeImage(runtime, profileLocation.directory)
  const workspaceRoot = runtime.workspace
  const placement = sdk.workspace.placement.target
  const sourcePlacement = placement === '${QYWX_WORKSPACE}' ? '' : archivePath(placement.replace(/^\$\{QYWX_WORKSPACE\}\//, ''))
  if (runtime.kind === 'compose' && !sourcePlacement.startsWith('src/')) throw new Error('项目源码须放在 /ros2_ws/src 下')
  const workingDirectory = posix.join(workspaceRoot, sourcePlacement)
  const domainKnowledgeDir = posix.join(HARDWARE_BUNDLE_MOUNT, qywxRelativePath)
  const skillsDirs = await readDevelopmentSkills(qywxDir, domainKnowledgeDir)

  const artifacts: HardwareProject['artifacts'] = []
  for (const { id: artifactId, target } of declaredArtifacts) {
    const records = release.artifacts.filter(artifact => artifact.id === artifactId)
    const targetName = target.replace(/^\/opt\//, '')
    if (records.length !== 1 || target !== `/opt/${targetName}` || !identifier.safeParse(targetName).success ||
      ['loom', 'ros'].includes(targetName) || (runtime.kind === 'compose' && targetName !== artifactId) ||
      artifacts.some(artifact => artifact.target === target)) {
      throw new Error(`Artifact 清单或挂载目标无效：${artifactId}`)
    }
    const artifact = await readArtifact(bundle, records[0].manifest, artifactId)
    if (stage) await materializeArtifact(stage, artifact)
    artifacts.push({ source: join(root, artifact.install), target })
  }

  const guide = await checkedRead(join(docsSource, 'agent-prompt.md'), METADATA_LIMIT, true)
  const exampleTask = guide?.toString('utf8').match(/^## 用户提示\s*\r?\n\s*```(?:text)?\s*\r?\n([\s\S]*?)\r?\n```/m)?.[1].trim()
  const project: HardwareProject = {
    info: {
      name: sdk.name, profile: profileLocation.name, runtimeKind: runtime.kind, image,
      workspaceRoot, workingDirectory, domainKnowledgeDir, skillsDirs, exampleTask,
    },
    id, root, bundle: join(root, relative(stage ?? root, bundle)),
    setupScript: sdk.variables.ROS_SETUP, artifacts,
    runOptions: runtime.kind === 'container' ? runtime.container : undefined,
  }
  return { project, sourcePlacement }
}

export async function restoreHardwareProject(home: string, id: string, profile: string): Promise<HardwareProject> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('无效的硬件项目标识')
  const root = join(await realpath(home), id)
  for (const path of [root, join(root, 'source'), join(root, 'workspace'), join(root, 'state')]) {
    if (!(await statIfPresent(path))?.isDirectory()) throw new Error('找不到已导入的硬件项目或其工作区')
  }
  const source = await readProjectSource(join(root, 'source'))
  return (await resolveHardwareProject(root, id, profile, source)).project
}

export async function importHardwareProject(
  path: string, home: string, kind: HardwareProjectSource = 'zip', chooseProfile?: ChooseHardwareProfile,
): Promise<HardwareProject | undefined> {
  await mkdir(home, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(home, '.import-'))
  try {
    const source = join(stage, 'source')
    const sourceId = kind === 'directory' ? await stageDirectory(path, source) : await stageZip(path, source)
    const projectSource = await readProjectSource(source)
    const names = projectSource.profiles.map(profile => profile.name)
    if (names.length > 1 && !chooseProfile) throw new Error(`请选择 QYWX Docker Profile：${names.join('、')}`)
    const selected = names.length === 1 ? names[0] : await chooseProfile!(names)
    if (selected === undefined) return undefined
    const id = names.length === 1 ? sourceId : createHash('sha256').update(JSON.stringify([sourceId, selected])).digest('hex')
    const root = join(home, id)
    const { project, sourcePlacement } = await resolveHardwareProject(root, id, selected, projectSource, stage)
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

    try {
      await rename(stage, root)
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (!['EEXIST', 'ENOTEMPTY'].includes(code ?? '') || !(await statIfPresent(root))?.isDirectory()) throw error
    }
    return project
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
