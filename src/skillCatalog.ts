import { Worker } from 'node:worker_threads'
import { resolve as resolvePath } from 'node:path'
import { AgentSdkError, errorMessage } from './errors.js'
import { listLocalSkills, MAX_SKILLS_DIRS } from './skillsStore.js'
import type { AgentErrorCode, SkillsStatus } from './types.js'

declare const __LOOM_SKILL_CATALOG_WORKER_SOURCE__: string | undefined

export const SKILL_CATALOG_WAIT_MS = 10_000
const waiting = new Set<() => void>()
let workerActive = false

type WorkerResponse = { status: SkillsStatus } | { code: AgentErrorCode; message: string }

function startNextScan(): void {
  if (workerActive) return
  const next = waiting.values().next().value
  if (next) {
    waiting.delete(next)
    next()
  }
}

export async function scanSkillCatalog(options: { skillsDirs: string[]; signal?: AbortSignal }): Promise<SkillsStatus> {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return listLocalSkills(options)
  const { skillsDirs, signal } = options
  if (signal !== undefined && (signal === null || typeof signal.aborted !== 'boolean' ||
    typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw new AgentSdkError('invalid_config', 'listSkills.signal must be an AbortSignal')
  }
  if (signal?.aborted) throw new AgentSdkError('skills_unavailable', 'Skill catalog scan cancelled')
  if (typeof __LOOM_SKILL_CATALOG_WORKER_SOURCE__ !== 'string') return listLocalSkills({ skillsDirs })
  const directories = Array.isArray(skillsDirs) && skillsDirs.length >= 1 && skillsDirs.length <= MAX_SKILLS_DIRS
    ? [...skillsDirs]
    : undefined
  if (!directories || directories.some(dir => typeof dir !== 'string' || !dir.trim())) {
    throw new AgentSdkError('invalid_config', `listSkills.skillsDirs must have 1 to ${MAX_SKILLS_DIRS} non-empty paths`)
  }
  const source = __LOOM_SKILL_CATALOG_WORKER_SOURCE__
  const absoluteDirectories = directories.map(directory => resolvePath(directory))

  return new Promise<SkillsStatus>((resolve, reject) => {
    let worker: Worker | undefined
    let settled = false
    const finish = (response: WorkerResponse): void => {
      if (settled) return
      settled = true
      waiting.delete(start)
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if ('status' in response) resolve(response.status)
      else reject(new AgentSdkError(response.code, response.message))
    }
    const stop = (message: string): void => {
      finish({ code: 'skills_unavailable', message })
      void worker?.terminate().catch(() => {})
    }
    const onAbort = () => stop('Skill catalog scan cancelled')
    const timer = setTimeout(() => stop(`Skill catalog scan timed out after ${SKILL_CATALOG_WAIT_MS}ms`), SKILL_CATALOG_WAIT_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
    function start(): void {
      workerActive = true
      let launched: Worker
      try {
        // The source is the build-time bundle of the local catalog worker. Only paths cross the data channel.
        launched = new Worker(source, {
          eval: true,
          execArgv: [],
          workerData: { skillsDirs: directories, absoluteDirectories },
        })
        worker = launched
      } catch (error) {
        const code = error instanceof Error && error.name === 'DataCloneError' ? 'invalid_config' : 'skills_unavailable'
        finish({ code, message: `Cannot start skill catalog scan: ${errorMessage(error)}` })
        workerActive = false
        queueMicrotask(startNextScan)
        return
      }
      launched.once('message', finish)
      launched.once('error', error => finish({ code: 'skills_unavailable', message: errorMessage(error) }))
      launched.once('exit', code => {
        finish({ code: 'skills_unavailable', message: `Skill catalog worker exited before responding (code ${code})` })
        workerActive = false
        startNextScan()
      })
      launched.unref()
    }
    waiting.add(start)
    startNextScan()
  })
}
