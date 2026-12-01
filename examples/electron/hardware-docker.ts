import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { promisify } from 'node:util'
import { checkDockerWorkspace, getContainerMountSpecs } from '@loom/agent-sdk'
import type { DockerProfile } from './docker-profile'
import { ensureHardwareArtifacts, hardwareWorkspaceBinding, HARDWARE_BUNDLE_MOUNT, type HardwareProject } from './hardware-project'
import { isWithin, type QywxOperation } from './qywx-config'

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
  await ensureHardwareArtifacts(project)
  const binding = hardwareWorkspaceBinding(root, project.id, workspaceRoot)
  const mounts = [
    ...binding.mounts,
    { hostPath: project.bundle, containerPath: HARDWARE_BUNDLE_MOUNT, readOnly: true },
    ...project.artifacts.map(({ source, target }) => ({ hostPath: source, containerPath: target, readOnly: true })),
  ]
  const sdkMounts = getContainerMountSpecs({ targetArch: 'x64', hostStateDir: binding.hostStateDir })
  const artifactTargets = new Set(project.artifacts.map(artifact => artifact.target))
  const mountTargets = [...mounts.map(mount => mount.containerPath), ...sdkMounts.map(mount => mount.target)]
  for (const [index, target] of mountTargets.entries()) {
    const workspaceChild = target !== workspaceRoot && isWithin(workspaceRoot, target) && artifactTargets.has(target)
    if (workspaceChild) await checkWorkspaceMountPoint(join(root, 'workspace'), posix.relative(workspaceRoot, target))
    const overlap = mountTargets.slice(0, index).find(other => !(other === workspaceRoot && workspaceChild) &&
      (isWithin(other, target) || isWithin(target, other)))
    if (overlap) throw new Error(`容器挂载目标重叠：${overlap} 和 ${target}`)
  }
  const image = await docker(['image', 'inspect', '--format', '{{.Id}} {{.Os}}/{{.Architecture}}', '--', project.info.image], signal)
    .catch((error: Error) => { throw new Error(`读取本地镜像 ${project.info.image} 失败：${error.message}`, { cause: error }) })
  const [imageId, platform] = image.split(' ')
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId) || platform !== 'linux/amd64') {
    throw new Error(`镜像 ${project.info.image} 须为 linux/amd64，检测到 ${platform || '未知架构'}`)
  }
  const outputDir = posix.join(workspaceRoot, 'delivery')
  const environment = {
    ...run?.environment,
    SDK_ROOT: workingDirectory,
    QYWX_DIR: posix.join(workingDirectory, '.qywx'),
    QYWX_WORKSPACE: workspaceRoot,
    WORKSPACE_INSTALL: posix.join(workspaceRoot, 'install'),
    ROS_LOG_DIR: posix.join(workspaceRoot, 'log', 'ros'),
  }
  for (const artifact of project.artifacts) {
    if (!['x86_64', 'amd64'].includes(artifact.architecture)) {
      throw new Error(`制品架构与镜像不符：${artifact.target} 为 ${artifact.architecture}，镜像为 ${platform}`)
    }
  }
  const user = `${process.getuid?.() || 1000}:${process.getgid?.() ?? 1000}`
  const owner = createHash('sha256').update(JSON.stringify({ root, imageId, mounts, sdkMounts, workingDirectory, run, environment, user })).digest('hex')
  const containerName = `${run?.name ?? 'loom-hardware'}-${owner.slice(0, 24)}`

  const exists = await docker(['container', 'ls', '--all', '--filter', `name=^/${containerName}$`, '--format', '{{.ID}}'], signal)
  let created: string | undefined
  try {
    if (exists) {
      const [current] = JSON.parse(await docker(['container', 'inspect', containerName], signal))
      if (current.Config.Labels?.[OWNER_LABEL] !== owner) throw new Error(`容器名称已被占用：${containerName}`)
      const expectedEnvironment = Object.entries({ ...environment, HOME: '/tmp' })
      if (current.Image !== imageId || current.Config.WorkingDir !== workingDirectory || current.Config.User !== user ||
          current.HostConfig.NetworkMode !== (run?.network ?? 'none') || (run?.ipc && current.HostConfig.IpcMode !== run.ipc) ||
          JSON.stringify(current.Config.Cmd) !== JSON.stringify(run?.command ?? ['infinity']) ||
          expectedEnvironment.some(([key, value]) => !current.Config.Env.includes(`${key}=${value}`))) {
        throw new Error(`已有容器与开发计划不一致：${containerName}`)
      }
      if (!current.State.Running) await docker(['container', 'start', containerName], signal)
    } else {
      const args = ['container', 'run', '--detach', '--init', '--name', containerName, '--pull=never',
        '--platform', 'linux/amd64', '--network', run?.network ?? 'none', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--label', `${OWNER_LABEL}=${owner}`,
        '--user', user,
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
        ...binding,
        kind: 'docker',
        containerId: containerName,
        workingDirectory,
        setupScript: project.setupScript,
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
    profile.hardwareChecks = await checkProjectEnvironment(project, containerId, signal)
    profile.executionTarget.containerId = containerId
    return profile
  } catch (error) {
    if (created && /^[a-f0-9]{64}$/.test(created)) {
      await docker(['container', 'rm', '--force', created]).catch(() => undefined)
    }
    throw error
  }
}

async function checkWorkspaceMountPoint(workspace: string, target: string) {
  let path = workspace
  for (const part of target.split('/')) {
    path = join(path, part)
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (!info) return
    if (!info.isDirectory()) throw new Error(`工作区内的 Artifact 挂载点必须是普通目录：${path}`)
  }
}

async function checkProjectEnvironment(project: HardwareProject, containerId: string, signal?: AbortSignal) {
  const { domainKnowledgeDir, skillsDirs, workingDirectory, workspaceRoot } = project.info
  const checks: NonNullable<DockerProfile['hardwareChecks']> = [{ name: '容器和绑定挂载', status: 'passed' }]
  const probe = (script: string, args: string[], workdir = workingDirectory) => docker(
    ['container', 'exec', '--workdir', workdir, containerId, '/bin/bash', '--noprofile', '--norc', '-ec', script, 'loom-hardware-preflight', ...args], signal,
  )
  let distro: string
  try {
    distro = await probe([
      'if [[ -n "$1" ]]; then source "$1" >&2; fi',
      'for tool in ros2 colcon c++; do command -v -- "$tool" >/dev/null || { printf "Missing tool: %s\\n" "$tool" >&2; exit 1; }; done',
      'test -r .qywx/qywx.yaml',
      'shift; for dir; do test -d "$dir" && test -r "$dir" && test -x "$dir" || { printf "Cannot read project directory: %s\\n" "$dir" >&2; exit 1; }; done',
      'printf "%s" "${ROS_DISTRO-}"',
    ].join('\n'), [project.setupScript ?? '', domainKnowledgeDir, ...skillsDirs])
  } catch (error) {
    throw new Error(`开发工具链预检失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  checks.push({ name: '开发工具链', status: 'passed' })
  for (const artifact of project.artifacts) {
    if (artifact.rosDistro && distro !== artifact.rosDistro) {
      throw new Error(`制品 ROS 发行版不符：${artifact.target} 需要 ${artifact.rosDistro}，当前容器为 ${distro || '未知'}`)
    }
    await probe('test -d "$1" && test -r "$1" && test -x "$1" && { [[ -z "$2" ]] || { test -f "$2" && test -r "$2"; }; }',
      [artifact.target, artifact.setup ?? '']).catch(error => { throw new Error(`无法读取制品安装树或 setup：${artifact.setup ?? artifact.target}`, { cause: error }) })
    checks.push({ name: artifact.target, status: 'passed', ...(artifact.setup && { detail: '安装树和 setup 可读，setup 未执行' }) })
  }
  const { initialize, build, startup } = project.operations
  if (initialize) await checkOperation(initialize, false)
  if (build) await checkOperation(build, false)
  if (project.info.runtimeKind === 'compose') {
    checks.push({ name: 'Compose 服务和业务启动', status: 'not-run', detail: '当前仅用 Compose 镜像创建开发容器' })
  } else if (startup.length) {
    for (const group of startup) await checkOperation(group, Boolean(build))
  } else {
    checks.push({ name: '业务启动', status: 'not-run', detail: 'Profile 未声明独立的业务启动组' })
  }
  return checks

  async function checkOperation(operation: QywxOperation, canWaitForBuild: boolean) {
    const { name, workdir, setup, command, interpreter, environment, user } = operation
    if (user) {
      checks.push({ name, status: 'not-run', detail: 'Profile 指定了独立执行用户，须在业务启动阶段验证' })
      return
    }
    const programs = [...(interpreter ? [interpreter[0]] : []), command[0]]
    const resources = [workdir, ...setup, ...programs.filter(program => program.includes('/')).map(program => posix.resolve(workdir, program))]
    const missing = await probe([
      'i=0; for path; do',
      'if (( i == 0 )); then test -d "$path" && test -x "$path" || printf "%d\\n" "$i"',
      `elif (( i <= ${setup.length} )); then test -f "$path" && test -r "$path" || printf "%d\\n" "$i"`,
      'else test -f "$path" && test -x "$path" || printf "%d\\n" "$i"; fi',
      '(( i += 1 )); done',
    ].join('\n'), resources)
    const unavailable = missing ? missing.split('\n').map(index => resources[Number(index)]) : []
    const install = posix.join(workspaceRoot, 'install')
    const blocking = unavailable.filter(path => !canWaitForBuild || !isWithin(install, path))
    if (blocking.length) {
      checks.push({ name, status: 'failed', detail: `资源不可访问：${blocking.join('、')}` })
      return
    }
    if (!unavailable.length && !setup.length && !environment?.PATH) {
      const namedPrograms = programs.filter(program => !program.includes('/'))
      const missingPrograms = await probe('for name; do command -v -- "$name" >/dev/null || printf "%s\\n" "$name"; done',
        namedPrograms, workdir)
      if (missingPrograms) {
        checks.push({ name, status: 'failed', detail: `找不到程序：${missingPrograms.replaceAll('\n', '、')}` })
        return
      }
    }
    checks.push(unavailable.length
      ? { name, status: 'pending-build', detail: unavailable.join('、') }
      : { name, status: 'not-run', detail: '已核对路径，命令和 setup 等待显式执行' })
  }
}
