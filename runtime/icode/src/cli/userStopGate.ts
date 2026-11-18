/**
 * LOOM PATCH (bugs#1786): only explicit whole-turn cancellation revokes task
 * continuations. All asks since the last cancellation share an identity, so Stop
 * also revokes tasks left running by earlier prompts. Detached promises/timers
 * inherit that identity; a new prompt cannot revive their late notifications.
 * SDK terminal events and task output remain available after cancellation.
 */
import type { QueuedCommand } from '../types/textInputTypes.js'
import { getCommandQueue } from '../utils/messageQueueManager.js'
import {
  cancelTaskNotification,
  getTaskContinuationOrigin,
  isTaskNotificationSuppressed,
  runWithTaskContinuationScope,
  type TaskContinuationScope,
} from '../utils/taskContinuationContext.js'

export function createUserStopGate() {
  let scope: TaskContinuationScope = { cancelled: false }
  return {
    onUserStop(): number {
      scope.cancelled = true
      const pending = getCommandQueue().filter(command =>
        command.mode === 'task-notification' && command.agentId === undefined)
      for (const command of pending) cancelTaskNotification(command)
      return pending.length
    },
    shouldSkip(command: QueuedCommand): boolean {
      if (!isTaskNotificationSuppressed(command)) return false
      void command.reviewContinuation?.release('cancelled')
      return true
    },
    onUserPrompt(command: QueuedCommand): void {
      if (command.mode === 'prompt' && scope.cancelled) scope = { cancelled: false }
    },
    run<T>(command: QueuedCommand, callback: () => T): T {
      return runWithTaskContinuationScope(getTaskContinuationOrigin(command) ?? scope, callback)
    },
  }
}
