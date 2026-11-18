// Pure (non-React) kill helpers for LocalShellTask.
// Extracted so runAgent.ts can kill agent-scoped bash tasks without pulling
// React/Ink into its module graph (same rationale as guards.ts).

import type { AppState } from '../../state/AppState.js'
import type { AgentId } from '../../types/ids.js'
import { ABORT_REASON_STOP } from '../../utils/abortReason.js'
import { logForDebugging } from '../../utils/debug.js'
import { logError } from '../../utils/log.js'
import { dequeueAllMatching } from '../../utils/messageQueueManager.js'
import { emitTaskTerminatedSdk } from '../../utils/sdkEventQueue.js'
import { evictTaskOutput } from '../../utils/task/diskOutput.js'
import { updateTaskState } from '../../utils/task/framework.js'
import { isLocalShellTask } from './guards.js'

type SetAppStateFn = (updater: (prev: AppState) => AppState) => void
const killAndCleanupInFlight = new Map<string, Promise<void>>()

export function killTask(taskId: string, setAppState: SetAppStateFn): Promise<void> {
  const existing = killAndCleanupInFlight.get(taskId)
  if (existing) return existing
  const promise = killTaskImpl(taskId, setAppState).finally(() => {
    killAndCleanupInFlight.delete(taskId)
  })
  killAndCleanupInFlight.set(taskId, promise)
  return promise
}

async function killTaskImpl(taskId: string, setAppState: SetAppStateFn): Promise<void> {
  let taskToKill: Extract<AppState['tasks'][string], { type: 'local_bash' }> | undefined
  updateTaskState(taskId, setAppState, task => {
    if (task.status !== 'running' || !isLocalShellTask(task)) {
      return task
    }
    taskToKill = task
    return task
  })
  if (!taskToKill) return

  // Foreground Bash/PowerShell uses the abort reason to suppress its normal
  // ShellError/result path. Centralize the ordering here because /clear,
  // stop_task, agent teardown and shutdown all call this helper directly.
  if (!taskToKill.isBackgrounded) {
    taskToKill.abortController?.abort(ABORT_REASON_STOP)
  }
  logForDebugging(`LocalShellTask ${taskId} kill requested`)
  const shellCommand = taskToKill.shellCommand
  await shellCommand?.kill()
  shellCommand?.cleanup()
  taskToKill.unregisterCleanup?.()
  if (taskToKill.cleanupTimeoutId) clearTimeout(taskToKill.cleanupTimeoutId)

  updateTaskState(taskId, setAppState, task => {
    if (!isLocalShellTask(task)) return task
    return {
      ...task,
      status: 'killed',
      notified: true,
      shellCommand: null,
      unregisterCleanup: undefined,
      cleanupTimeoutId: undefined,
      endTime: Date.now(),
    }
  })
  await evictTaskOutput(taskId)
}

/**
 * Kill all running bash tasks spawned by a given agent.
 * Called from runAgent.ts finally block so background processes don't outlive
 * the agent that started them (prevents 10-day fake-logs.sh zombies).
 */
export async function killShellTasksForAgent(
  agentId: AgentId,
  getAppState: () => AppState,
  setAppState: SetAppStateFn,
): Promise<void> {
  const tasks = getAppState().tasks ?? {}
  const kills: Promise<void>[] = []
  for (const [taskId, task] of Object.entries(tasks)) {
    if (
      isLocalShellTask(task) &&
      task.agentId === agentId &&
      task.status === 'running'
    ) {
      logForDebugging(
        `killShellTasksForAgent: killing orphaned shell task ${taskId} (agent ${agentId} exiting)`,
      )
      // killTask sets notified=true, so the completion handler suppresses its
      // XML notification. Agent cleanup is not routed through stopTask; close
      // the SDK task_started bookend only after process cleanup succeeds.
      // Emitting before await would report stopped while a failed kill leaves
      // the task running and retryable.
      const shouldEmitStopped = !task.notified
      kills.push(
        killTask(taskId, setAppState)
          .then(() => {
            if (shouldEmitStopped) {
              emitTaskTerminatedSdk(taskId, 'stopped', {
                toolUseId: task.toolUseId,
                outputFile: task.outputFile,
                summary: task.description,
              })
            }
          })
          .catch(error => {
            logError(error)
            throw error
          }),
      )
    }
  }
  await Promise.all(kills)
  // Purge any queued notifications addressed to this agent — its query loop
  // has exited and won't drain them. killTask fires 'killed' notifications
  // asynchronously; drop the ones already queued and any that land later sit
  // harmlessly (no consumer matches a dead agentId).
  dequeueAllMatching(cmd => cmd.agentId === agentId)
}
