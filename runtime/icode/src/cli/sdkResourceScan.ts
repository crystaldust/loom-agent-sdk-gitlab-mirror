import { fileURLToPath } from 'node:url'
import type { LoadedSkillBody, ScannedSkillEntry, SkillCatalogScanResult } from '../../../../src/skillsStore.js'
import type { ProtectedSdkPathState } from './directProviderState.js'
import type { DomainKnowledgeScanResult } from './domainKnowledge.js'

const SCAN_TIMEOUT_MS = 10_000

interface ScannerInputs {
  domain_knowledge: { directory: string; expectedRealRoot?: string }
  skills_catalog: { directories: string[]; expectedRealRoots?: string[] }
  skill_body: { entry: ScannedSkillEntry; args?: string }
}

interface ScannerOutputs {
  domain_knowledge: DomainKnowledgeScanResult
  skills_catalog: SkillCatalogScanResult
  skill_body: LoadedSkillBody
}

type ScanStage = keyof ScannerInputs
type ScanOutcome = 'started' | 'completed' | 'failed' | 'timed_out' | 'cancelled'

export type ResourceScanRequest = {
  [Stage in ScanStage]: { stage: Stage; input: ScannerInputs[Stage]; protection: ProtectedSdkPathState }
}[ScanStage]

export type ResourceScanReply<Stage extends ScanStage = ScanStage> =
  | { ok: true; value: ScannerOutputs[Stage] }
  | { ok: false; message: string }

const stageLabels = {
  domain_knowledge: 'Domain knowledge scan',
  skills_catalog: 'Skills catalog scan',
  skill_body: 'Skill body read',
} satisfies Record<ScanStage, string>

// A native filesystem call can outlive terminate(). Wait for Worker close before
// admitting a new scan so repeated cancellations cannot accumulate stuck threads.
let stoppingWorkers = 0

function logScan(stage: ScanStage, outcome: ScanOutcome, started: number, threadId?: string): void {
  try {
    process.stderr.write(`[sdk-resource-scan] ${JSON.stringify({
      stage, outcome, threadId, elapsedMs: Math.round(performance.now() - started), timeoutMs: SCAN_TIMEOUT_MS,
    })}\n`)
  } catch {
    // Diagnostics must leave the scan outcome intact.
  }
}

export async function scanSdkResource<Stage extends ScanStage>(
  stage: Stage,
  input: ScannerInputs[Stage],
  options: { signal: AbortSignal; protectedState?: ProtectedSdkPathState; threadId?: string },
): Promise<ScannerOutputs[Stage]> {
  const { signal, protectedState, threadId } = options
  signal.throwIfAborted()
  const started = performance.now()
  if (stoppingWorkers > 0) {
    logScan(stage, 'failed', started, threadId)
    throw new Error(`${stageLabels[stage]} unavailable because a previous scan is still stopping`)
  }
  const { sdkPaths, artifactsDir, journalFile, lockFile } = protectedState ?? {}
  logScan(stage, 'started', started, threadId)
  let worker: Worker
  try {
    const url = new URL('./cli/sdkResourceWorker.js', import.meta.url)
    // Bun's Windows standalone graph uses forward slashes in its virtual paths.
    const specifier = process.platform === 'win32' ? fileURLToPath(url).replaceAll('\\', '/') : url.href
    worker = new Worker(specifier)
    worker.unref()
  } catch (error) {
    logScan(stage, 'failed', started, threadId)
    throw error
  }

  return new Promise((resolve, reject) => {
    let settled = false
    let waitingForClose = false

    function finish(outcome: ScanOutcome, deliver: () => void, closed = false): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      if (outcome === 'timed_out' || outcome === 'cancelled') {
        waitingForClose = true
        stoppingWorkers += 1
      }
      if (!closed) worker.terminate()
      logScan(stage, outcome, started, threadId)
      deliver()
    }

    function cancel(): void {
      finish('cancelled', () => reject(signal.reason))
    }

    function timeOut(): void {
      if (signal.aborted) {
        cancel()
        return
      }
      finish('timed_out', () => reject(new Error(`${stageLabels[stage]} timed out after ${SCAN_TIMEOUT_MS}ms`)))
    }

    const timer = setTimeout(timeOut, SCAN_TIMEOUT_MS)
    signal.addEventListener('abort', cancel, { once: true })
    worker.addEventListener('close', () => {
      if (waitingForClose) stoppingWorkers -= 1
      finish('failed', () => reject(new Error(`${stageLabels[stage]} worker stopped without a result`)), true)
    }, { once: true })
    worker.addEventListener('message', (event: MessageEvent<ResourceScanReply<Stage>>) => {
      if (signal.aborted) {
        cancel()
        return
      }
      if (performance.now() - started >= SCAN_TIMEOUT_MS) {
        timeOut()
        return
      }
      const reply = event.data
      if (reply.ok) finish('completed', () => resolve(reply.value))
      else finish('failed', () => reject(new Error(reply.message)))
    })
    worker.addEventListener('error', event => {
      event.preventDefault()
      finish('failed', () => reject(new Error(`${stageLabels[stage]} worker failed: ${event.message}`)))
    })
    worker.addEventListener('messageerror', () => {
      finish('failed', () => reject(new Error(`${stageLabels[stage]} worker returned an unreadable result`)))
    })

    try {
      worker.postMessage({ stage, input, protection: { sdkPaths, artifactsDir, journalFile, lockFile } })
    } catch (error) {
      finish('failed', () => reject(error))
    }
  })
}
