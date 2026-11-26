import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { z } from 'zod'
import { AgentSdkError, errorMessage } from '../errors.js'
import type { InspectedMountEntry } from './mountUtils.js'

export interface InspectedContainerInfo {
  id: string
  imageId: string
  platform: string
  running: boolean
  paused: boolean
  restarting: boolean
  mounts: InspectedMountEntry[]
}

export interface InspectedImageInfo {
  id: string
  os: string
  architecture: string
}

export interface ContainerExecSpawnOptions {
  containerId: string
  user?: string
  env: Record<string, string>
  command: string
  args?: string[]
  signal?: AbortSignal
}

export interface ContainerRuntimeAdapter {
  inspectContainer(containerId: string, signal?: AbortSignal): Promise<InspectedContainerInfo>
  inspectImage(imageId: string, signal?: AbortSignal): Promise<InspectedImageInfo>
  spawnExec(options: ContainerExecSpawnOptions): Promise<ChildProcess>
}

const DEFAULT_DOCKER_INSPECT_TIMEOUT_MS = 10_000

const DockerInspectMountsSchema = z.object({
  Mounts: z.array(z.object({
    Type: z.string().min(1),
    Source: z.string(),
    Destination: z.string().startsWith('/'),
    RW: z.boolean(),
  })),
  HostConfig: z.object({
    Tmpfs: z.record(z.string().startsWith('/'), z.string()).nullish(),
  }).optional(),
})

function runDockerInspectJson(
  dockerBinary: string,
  subcommand: 'container' | 'image',
  targetId: string,
  signal?: AbortSignal,
): Promise<unknown> {
  if (signal?.aborted) {
    return Promise.reject(new AgentSdkError('session_closed', 'Container inspection was aborted'))
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      dockerBinary,
      [subcommand, 'inspect', '--', targetId],
      {
        timeout: DEFAULT_DOCKER_INSPECT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (signal?.aborted || (error as { name?: string }).name === 'AbortError') {
            reject(new AgentSdkError('session_closed', 'Container inspection was aborted', error))
            return
          }
          const stderrSummary = typeof stderr === 'string' && stderr.trim() ? `: ${stderr.trim().slice(0, 512)}` : `: ${errorMessage(error)}`
          reject(
            new AgentSdkError(
              'runtime_unavailable',
              `Failed to inspect Docker ${subcommand} "${targetId}" via "${dockerBinary}"${stderrSummary}`,
              error,
            ),
          )
          return
        }
        try {
          const parsed = JSON.parse(stdout) as unknown
          if (!Array.isArray(parsed) || parsed.length === 0 || typeof parsed[0] !== 'object' || parsed[0] === null) {
            reject(new AgentSdkError('runtime_unavailable', `Unexpected empty Docker ${subcommand} inspect response for "${targetId}"`))
            return
          }
          resolve(parsed[0])
        } catch (parseErr) {
          reject(new AgentSdkError('runtime_unavailable', `Invalid JSON returned by Docker ${subcommand} inspect for "${targetId}"`, parseErr))
        }
      },
    )
    child.unref?.()
  })
}

export class DockerCliAdapter implements ContainerRuntimeAdapter {
  constructor(private readonly dockerBinary = 'docker') {}

  async inspectContainer(containerId: string, signal?: AbortSignal): Promise<InspectedContainerInfo> {
    const raw = await runDockerInspectJson(this.dockerBinary, 'container', containerId, signal) as Record<string, unknown>
    const id = typeof raw.Id === 'string' ? raw.Id.trim().toLowerCase() : ''
    const imageId = typeof raw.Image === 'string' ? raw.Image.trim() : ''
    const platform = typeof raw.Platform === 'string' ? raw.Platform.trim().toLowerCase() : ''
    const state = (typeof raw.State === 'object' && raw.State !== null ? raw.State : {}) as Record<string, unknown>
    const parsed = DockerInspectMountsSchema.safeParse(raw)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!
      throw new AgentSdkError('runtime_unavailable', `Invalid Docker container inspect mount field ${issue.path.join('.')}: ${issue.message}`)
    }

    const mounts: InspectedMountEntry[] = Object.entries(parsed.data.HostConfig?.Tmpfs ?? {}).map(([destination, options]) => ({
      // Docker's --tmpfs flag is reported separately from --mount type=tmpfs.
      type: 'tmpfs',
      source: '',
      destination,
      rw: !options.split(',').includes('ro'),
    }))
    for (const mount of parsed.data.Mounts) {
      mounts.push({
        type: mount.Type,
        source: mount.Source,
        destination: mount.Destination,
        rw: mount.RW,
      })
    }

    return {
      id,
      imageId,
      platform,
      running: state.Running === true,
      paused: state.Paused === true,
      restarting: state.Restarting === true,
      mounts,
    }
  }

  async inspectImage(imageId: string, signal?: AbortSignal): Promise<InspectedImageInfo> {
    const raw = await runDockerInspectJson(this.dockerBinary, 'image', imageId, signal) as Record<string, unknown>
    return {
      id: typeof raw.Id === 'string' ? raw.Id.trim() : imageId,
      os: typeof raw.Os === 'string' ? raw.Os.trim().toLowerCase() : '',
      architecture: typeof raw.Architecture === 'string' ? raw.Architecture.trim().toLowerCase() : '',
    }
  }

  async spawnExec(options: ContainerExecSpawnOptions): Promise<ChildProcess> {
    if (options.signal?.aborted) {
      throw new AgentSdkError('session_closed', 'Container startup was aborted')
    }
    // The image's working directory may be inaccessible to the exec user.
    const execArgs: string[] = ['exec', '-i', '--workdir', '/']
    if (options.user) {
      execArgs.push('-u', options.user)
    }
    for (const [key, value] of Object.entries(options.env)) {
      execArgs.push('-e', `${key}=${value}`)
    }
    execArgs.push('--', options.containerId, options.command, ...(options.args ?? []))

    const child = spawn(this.dockerBinary, execArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    await new Promise<void>((resolvePromise, rejectPromise) => {
      const onError = (err: Error) => {
        child.removeListener('spawn', onSpawn)
        rejectPromise(
          new AgentSdkError(
            'runtime_unavailable',
            `Failed to launch "${this.dockerBinary} exec" for container ${options.containerId}: ${err.message}`,
            err,
          ),
        )
      }
      const onSpawn = () => {
        child.removeListener('error', onError)
        resolvePromise()
      }
      child.once('error', onError)
      child.once('spawn', onSpawn)
    })

    return child
  }
}
