import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import { checkDockerWorkspace, getContainerMountSpecs } from '@loom/agent-sdk'
import type { DockerProfile } from './docker-profile'
import { HARDWARE_BUNDLE_MOUNT, type HardwareProject } from './hardware-project'

const exec = promisify(execFile)
const OWNER_LABEL = 'com.loom.electron.hardware-project'

async function docker(args: string[], signal?: AbortSignal) {
  return (await exec('docker', args, { encoding: 'utf8', timeout: 45_000, signal })).stdout.trim()
}

export async function listHardwareDockerContexts(signal?: AbortSignal) {
  const rows = await docker(['context', 'ls', '--format', '{{.Name}} {{.Current}}'], signal)
  const contexts = rows.split(/\r?\n/).filter(Boolean).map(row => {
    const [name, current] = row.split(' ')
    return { name, current: current === 'true' }
  })
  return { names: contexts.map(context => context.name), current: contexts.find(context => context.current)?.name }
}

export async function prepareHardwareDocker(project: HardwareProject, context: string, signal?: AbortSignal): Promise<DockerProfile> {
  const { names } = await listHardwareDockerContexts(signal)
  if (!names.includes(context)) throw new Error(`Docker context 不存在：${context}`)

  const previousContext = process.env.DOCKER_CONTEXT
  const previousHost = process.env.DOCKER_HOST
  // The SDK spawns Docker from this process too. Keep the selected context
  // for the lifetime of the prepared workspace without changing Docker's global config.
  process.env.DOCKER_CONTEXT = context
  if (context !== 'default') delete process.env.DOCKER_HOST
  try {
    return await prepareProjectDocker(project, signal)
  } catch (error) {
    if (previousContext === undefined) delete process.env.DOCKER_CONTEXT
    else process.env.DOCKER_CONTEXT = previousContext
    if (previousHost === undefined) delete process.env.DOCKER_HOST
    else process.env.DOCKER_HOST = previousHost
    throw new Error(`Docker context「${context}」准备失败。 ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

function bindArgument(source: string, target: string, readOnly: boolean) {
  if (source.includes(',') || source.includes('\n')) throw new Error(`Docker 挂载源路径无效：${source}`)
  return ['--mount', `type=bind,src=${source},dst=${target}${readOnly ? ',readonly' : ''}`]
}

async function prepareProjectDocker(project: HardwareProject, signal?: AbortSignal): Promise<DockerProfile> {
  const { workspaceRoot, workingDirectory, domainKnowledgeDir, skillsDirs } = project.info
  const run = project.runOptions
  const root = await realpath(project.root)
  const hostStateDir = join(root, 'state')
  const mounts = [
    { hostPath: join(root, 'workspace'), containerPath: workspaceRoot, readOnly: false },
    { hostPath: project.bundle, containerPath: HARDWARE_BUNDLE_MOUNT, readOnly: true },
    ...project.artifacts.map(({ source, target }) => ({ hostPath: source, containerPath: target, readOnly: true })),
  ]
  const sdkMounts = getContainerMountSpecs({ targetArch: 'x64', hostStateDir })
  const mountTargets = [...mounts.map(mount => mount.containerPath), ...sdkMounts.map(mount => mount.target)]
  for (const [index, target] of mountTargets.entries()) {
    const overlap = mountTargets.slice(0, index).find(other =>
      target === other || target.startsWith(other + '/') || other.startsWith(target + '/'))
    if (overlap) throw new Error(`容器挂载目标重叠：${overlap} 和 ${target}`)
  }
  const image = await docker(['image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', '--', project.info.image], signal)
    .catch((error: Error) => { throw new Error(`读取本地镜像 ${project.info.image} 失败：${error.message}`, { cause: error }) })
  const [imageId, platform] = image.split(' ')
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId) || platform !== 'linux/amd64') {
    throw new Error(`镜像 ${project.info.image} 须为 linux/amd64，检测到 ${platform || '未知架构'}`)
  }
  const owner = createHash('sha256').update(JSON.stringify({ root, imageId, sdkMounts })).digest('hex')
  const containerName = `${run?.name ?? 'loom-hardware'}-${owner.slice(0, 24)}`
  const outputDir = posix.join(workspaceRoot, 'delivery')
  const environment = {
    ...run?.environment,
    SDK_ROOT: workingDirectory,
    QYWX_DIR: posix.join(workingDirectory, '.qywx'),
    QYWX_WORKSPACE: workspaceRoot,
    WORKSPACE_INSTALL: posix.join(workspaceRoot, 'install'),
    ROS_LOG_DIR: posix.join(workspaceRoot, 'log', 'ros'),
  }

  const exists = await docker(['container', 'ls', '--all', '--filter', `name=^/${containerName}$`, '--format', '{{.ID}}'], signal)
  let created: string | undefined
  try {
    if (exists) {
      const status = await docker(['container', 'inspect', '--format',
        `{{index .Config.Labels "${OWNER_LABEL}"}} {{.State.Running}}`, containerName], signal)
      const [label, running] = status.split(' ')
      if (label !== owner) throw new Error(`容器名称已被占用：${containerName}`)
      if (running !== 'true') await docker(['container', 'start', containerName], signal)
    } else {
      const args = ['container', 'run', '--detach', '--init', '--name', containerName, '--pull=never',
        '--platform', 'linux/amd64', '--network', run?.network ?? 'none', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--label', `${OWNER_LABEL}=${owner}`,
        '--user', `${process.getuid?.() || 1000}:${process.getgid?.() ?? 1000}`,
        '--env', 'HOME=/tmp', '--workdir', workingDirectory]
      if (run?.ipc) args.push('--ipc', run.ipc)
      if (run?.command) args.push('--interactive', '--tty')
      else args.push('--entrypoint', '/bin/sleep')
      for (const [key, value] of Object.entries(environment)) args.push('--env', `${key}=${value}`)
      for (const mount of mounts) args.push(...bindArgument(mount.hostPath, mount.containerPath, mount.readOnly))
      for (const mount of sdkMounts) args.push(...bindArgument(mount.source, mount.target, mount.readOnly))
      created = await docker([...args, imageId, ...(run?.command ?? ['infinity'])], signal)
    }

    const profile: DockerProfile = {
      workspaceRoot,
      outputDir,
      domainKnowledgeDir,
      skillsDirs: skillsDirs.length ? skillsDirs : undefined,
      runTimeoutMs: 30 * 60_000,
      executionTarget: {
        kind: 'docker',
        containerId: containerName,
        workspaceId: project.id,
        workingDirectory,
        setupScript: project.setupScript,
        hostStateDir,
        mounts,
        networkMode: 'host-proxy',
        env: environment,
      },
    }
    const { containerId } = await checkDockerWorkspace({ executionTarget: profile.executionTarget, workspaceRoot, outputDir, signal })
      .catch((error: Error) => {
        const hint = process.platform === 'darwin' && process.arch === 'arm64' && error.message.includes('Container bridge exited')
          ? ' 请尝试支持 Linux amd64 Bridge 的 context，例如启用了 Rosetta 的 Colima。'
          : ''
        throw new Error(`SDK Bridge 预检失败。 ${error.message}${hint}`, { cause: error })
      })
    await docker(['container', 'exec', containerId, '/bin/bash', '--noprofile', '--norc', '-ec',
      'source "$1"; command -v ros2; command -v colcon; command -v c++; test -r .qywx/qywx.yaml; shift; for dir; do if ! test -d "$dir" || ! test -r "$dir" || ! test -x "$dir"; then printf "Cannot read project directory: %s\\n" "$dir" >&2; exit 1; fi; done',
      'loom-hardware-preflight', project.setupScript, domainKnowledgeDir, ...skillsDirs], signal)
    profile.executionTarget.containerId = containerId
    return profile
  } catch (error) {
    if (created && /^[a-f0-9]{64}$/.test(created)) {
      await docker(['container', 'rm', '--force', created]).catch(() => undefined)
    }
    throw error
  }
}
