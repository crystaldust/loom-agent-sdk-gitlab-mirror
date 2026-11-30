import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, posix } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { archivePath, unpackProjectArtifact, unpackProjectZip } from './project-archive'

const ARCHIVE_LIMIT = 128 * 1024 * 1024
const METADATA_LIMIT = 128 * 1024
export const HARDWARE_BUNDLE_MOUNT = '/qywx-bundle'
const text = z.string().min(1)
const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/)
const imageName = z.string().max(255).regex(/^[a-z0-9][a-zA-Z0-9_./:@-]*$/)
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
  runtime: z.object({ kind: z.literal('compose'), workspace: text, file: text }),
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
}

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
  if (!root) return []
  const { catalogs } = developmentCatalogSchema.parse(parseYaml(root))
  const directories = new Set<string>()
  for (const { path } of catalogs) {
    const catalog = archivePath(path)
    await checkedRead(join(developmentDir, catalog), METADATA_LIMIT)
    directories.add(posix.dirname(catalog))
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

async function findProfile(qywxDir: string) {
  const root = join(qywxDir, 'products')
  const matches: Array<{ name: string; directory: string }> = []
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
  if (matches.length !== 1) throw new Error('导入需要且只支持一个 QYWX Docker Compose Profile')
  return matches[0]
}

async function materializeArtifact(stage: string, bundle: string, manifestPath: string, id: string) {
  const path = join(bundle, archivePath(manifestPath))
  const artifact = artifactSchema.parse(JSON.parse((await checkedRead(path, METADATA_LIMIT)).toString('utf8')))
  if (artifact.id !== id) throw new Error(`Artifact 标识不匹配：${id}`)
  const payload = await checkedRead(join(dirname(path), archivePath(artifact.payload)), ARCHIVE_LIMIT)
  if (createHash('sha256').update(payload).digest('hex') !== artifact.sha256) {
    throw new Error(`Artifact SHA-256 校验失败：${id}`)
  }
  const directory = join('artifacts', id)
  const install = join(directory, archivePath(artifact.installRoot))
  await unpackProjectArtifact(payload, join(stage, directory))
  if (!(await statIfPresent(join(stage, install)))?.isDirectory()) throw new Error(`Artifact 缺少安装目录：${id}`)
  return install
}

export async function importHardwareProject(zipPath: string, home: string): Promise<HardwareProject> {
  if (extname(zipPath).toLowerCase() !== '.zip') throw new Error('请选择 ZIP 文件')
  const contents = await checkedRead(zipPath, ARCHIVE_LIMIT)
  const id = createHash('sha256').update(contents).digest('hex')
  const root = join(home, id)
  await mkdir(home, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(home, '.import-'))
  try {
    const source = join(stage, 'source')
    await unpackProjectZip(contents, source)
    const bundles = await findBundle(source)
    if (bundles.length !== 1) throw new Error('ZIP 中需要且只支持一个 QYWX Delivery Bundle')
    const bundle = bundles[0]
    const release = releaseSchema.parse(JSON.parse((await checkedRead(join(bundle, 'release-manifest.json'), METADATA_LIMIT)).toString('utf8')))
    const qywxRelativePath = archivePath(release.qywxDir)
    const qywxDir = join(bundle, qywxRelativePath)
    if (basename(qywxDir) !== '.qywx' || qywxDir === join(bundle, '.qywx')) throw new Error('清单需指定 Bundle 内项目的 .qywx 目录')
    const sdk = sdkSchema.parse(parseYaml(await checkedRead(join(qywxDir, 'qywx.yaml'), METADATA_LIMIT)))
    const profileLocation = await findProfile(qywxDir)
    const profile = profileSchema.parse(parseYaml(await checkedRead(join(profileLocation.directory, 'profile.yaml'), METADATA_LIMIT)))
    const composeFile = archivePath(profile.runtime.file.replace(/^\$\{SOURCE_DIR\}\//, ''))
    const compose = composeSchema.parse(parseYaml(await checkedRead(join(profileLocation.directory, composeFile), METADATA_LIMIT)))
    const images = Object.values(compose.services)
    if (images.length !== 1) throw new Error('开发环境需要且只支持一个 Compose 服务')
    const workspaceRoot = profile.runtime.workspace
    if (workspaceRoot !== '/ros2_ws') throw new Error('开发 Profile 的工作区须为 /ros2_ws')
    const placement = sdk.workspace.placement.target.replace(/^\$\{QYWX_WORKSPACE\}\//, '')
    const sourcePlacement = archivePath(placement)
    if (!sourcePlacement.startsWith('src/')) throw new Error('项目源码须放在 /ros2_ws/src 下')
    const workingDirectory = posix.join(workspaceRoot, sourcePlacement)
    const domainKnowledgeDir = posix.join(HARDWARE_BUNDLE_MOUNT, qywxRelativePath)
    const skillsDirs = await readDevelopmentSkills(qywxDir, domainKnowledgeDir)

    const artifacts: HardwareProject['artifacts'] = []
    for (const { id: artifactId, target } of profile.artifacts) {
      const records = release.artifacts.filter(artifact => artifact.id === artifactId)
      if (records.length !== 1 || target !== `/opt/${artifactId}` || ['loom', 'ros'].includes(artifactId) ||
        artifacts.some(artifact => artifact.target === target)) {
        throw new Error(`Artifact 清单或挂载目标无效：${artifactId}`)
      }
      const install = await materializeArtifact(stage, bundle, records[0].manifest, artifactId)
      artifacts.push({ source: join(root, install), target })
    }

    const guide = await checkedRead(join(dirname(bundle), 'agent-prompt.md'), METADATA_LIMIT, true)
    const validation = await checkedRead(join(dirname(bundle), 'simulation-validation.md'), METADATA_LIMIT, true)
    const docs = join(stage, 'workspace', '.qywx-import')
    await mkdir(docs, { recursive: true })
    for (const [name, data] of [['agent-prompt.md', guide], ['simulation-validation.md', validation]] as const) {
      if (data) await writeFile(join(docs, name), data, { flag: 'wx' })
    }
    await mkdir(join(stage, 'workspace', 'delivery'), { recursive: true })
    await mkdir(join(stage, 'workspace', 'log', 'ros'), { recursive: true })
    await mkdir(join(stage, 'state'), { mode: 0o700 })
    await cp(dirname(qywxDir), join(stage, 'workspace', sourcePlacement), { recursive: true, errorOnExist: true, force: false })

    try {
      await rename(stage, root)
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      if (!['EEXIST', 'ENOTEMPTY'].includes(code ?? '') || !(await statIfPresent(root))?.isDirectory()) throw error
    }
    const exampleTask = guide?.toString('utf8').match(/^## 用户提示\s*\r?\n\s*```(?:text)?\s*\r?\n([\s\S]*?)\r?\n```/m)?.[1].trim()
    return {
      info: {
        name: sdk.name, profile: profileLocation.name, image: images[0].image,
        workspaceRoot, workingDirectory, domainKnowledgeDir, skillsDirs, exampleTask,
      },
      id, root, bundle: join(root, bundle.slice(stage.length + 1)),
      setupScript: sdk.variables.ROS_SETUP, artifacts,
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
