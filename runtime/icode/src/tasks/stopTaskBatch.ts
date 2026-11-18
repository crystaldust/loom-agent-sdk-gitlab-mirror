import type { AppState } from '../state/AppState.js'
import { toError } from '../utils/errors.js'
import { logError } from '../utils/log.js'
import { stopTask } from './stopTask.js'

/** Capture before interrupt yields: a later user prompt must not join this batch. */
export function snapshotTaskIdsForStop(state: AppState, stopBackgroundTasks?: boolean): string[] {
  if (stopBackgroundTasks !== true) return []
  return Object.values(state.tasks).filter(task => task.status === 'running').map(task => task.id)
}

/** Start every stop independently; a slow or failed kill must not block the rest. */
export async function stopTaskBatch(
  taskIds: readonly string[],
  context: Parameters<typeof stopTask>[1],
  onError: (error: unknown) => void = logError,
): Promise<void> {
  await Promise.all(taskIds.map(async taskId => {
    try {
      await stopTask(taskId, context)
    } catch (error) {
      onError(new Error(`Failed to stop task ${taskId}`, { cause: toError(error) }))
    }
  }))
}
