import { AsyncLocalStorage } from 'node:async_hooks'
import type { QueuedCommand } from '../types/textInputTypes.js'

/** In-process cancellation identity; never part of task state or transcript JSON. */
export type TaskContinuationScope = { cancelled: boolean }

const context = new AsyncLocalStorage<TaskContinuationScope>()
const origins = new WeakMap<QueuedCommand, TaskContinuationScope>()

export function runWithTaskContinuationScope<T>(scope: TaskContinuationScope, run: () => T): T {
  return context.run(scope, run)
}

/** Capture the producer's async origin, not whichever user turn is active on arrival. */
export function captureTaskContinuationOrigin(command: QueuedCommand): QueuedCommand {
  const scope = context.getStore()
  if (command.mode === 'task-notification' && scope) {
    origins.set(command, scope)
    if (isTaskNotificationSuppressed(command)) void command.reviewContinuation?.release('cancelled')
  }
  return command
}

export function getTaskContinuationOrigin(command: QueuedCommand): TaskContinuationScope | undefined {
  return origins.get(command)
}

export function cancelTaskNotification(command: QueuedCommand): void {
  // Keep the queued command for SDK terminal delivery; only model continuation is discarded.
  origins.set(command, { cancelled: true })
  void command.reviewContinuation?.release('cancelled')
}

export function isTaskNotificationSuppressed(command: QueuedCommand): boolean {
  return command.mode === 'task-notification' && command.agentId === undefined &&
    origins.get(command)?.cancelled === true
}
