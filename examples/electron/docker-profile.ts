import type { DockerExecutionTarget } from '@loom/agent-sdk'
import { readFileSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import { z } from 'zod'

const text = z.string().trim().min(1)
const containerPath = text.refine(path => posix.isAbsolute(path) && !path.includes('\\'), 'Expected an absolute Linux path')
const profileSchema = z.object({
  workspaceRoot: containerPath,
  outputDir: containerPath,
  runTimeoutMs: z.number().int().min(1).max(2_147_483_647).optional(),
  domainKnowledgeDir: containerPath.optional(),
  skillsDirs: z.array(containerPath).optional(),
  executionTarget: z.object({
    kind: z.literal('docker'),
    containerId: text,
    user: text.optional(),
    workspaceId: text.optional(),
    workingDirectory: containerPath.optional(),
    setupScript: containerPath.optional(),
    hostStateDir: text,
    mounts: z.array(z.object({
      hostPath: text,
      containerPath,
      readOnly: z.boolean().optional(),
    }).strict()).min(1),
    env: z.record(z.string(), z.string()).optional(),
  }).strict(),
}).strict()

export type DockerProfile = Omit<z.infer<typeof profileSchema>, 'executionTarget'> & {
  executionTarget: DockerExecutionTarget
  hardwareChecks?: {
    name: string
    status: 'passed' | 'failed' | 'pending-build' | 'not-run'
    detail?: string
  }[]
}

export function hardwareWorkspaceBinding(root: string, workspaceId: string, workspaceRoot: string) {
  return {
    workspaceId,
    hostStateDir: resolve(root, 'state'),
    mounts: [{ hostPath: resolve(root, 'workspace'), containerPath: workspaceRoot, readOnly: false }],
  }
}

export function readDockerProfile(args: readonly string[]): DockerProfile | undefined {
  const option = args.indexOf('--docker')
  if (option === -1) return undefined
  const profilePath = args[option + 1]
  if (!profilePath || profilePath.startsWith('-') || args.lastIndexOf('--docker') !== option) {
    throw new Error('Use --docker <profile.json> to select one Docker profile')
  }
  const absolutePath = resolve(profilePath)
  let json: unknown
  try {
    json = JSON.parse(readFileSync(absolutePath, 'utf8'))
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code ?? 'invalid JSON'
    throw new Error(`Cannot load Docker profile "${absolutePath}": ${reason}`)
  }
  const result = profileSchema.safeParse(json)
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(issue => issue.path.join('.') || 'profile'))]
    throw new Error(`Invalid Docker profile "${absolutePath}": ${fields.join(', ')}`)
  }
  const { executionTarget, workspaceRoot } = result.data
  const rosLogDir = executionTarget.env?.ROS_LOG_DIR
  if (rosLogDir !== undefined) {
    const relative = posix.relative(workspaceRoot, rosLogDir)
    if (!containerPath.safeParse(rosLogDir).success || relative === '..' || relative.startsWith('../')) {
      throw new Error('executionTarget.env.ROS_LOG_DIR must be an absolute path inside workspaceRoot')
    }
  }
  const basedir = dirname(absolutePath)
  return {
    ...result.data,
    executionTarget: {
      ...executionTarget,
      networkMode: 'host-proxy',
      hostStateDir: resolve(basedir, executionTarget.hostStateDir),
      mounts: executionTarget.mounts.map(mount => ({ ...mount, hostPath: resolve(basedir, mount.hostPath) })),
    },
  }
}
