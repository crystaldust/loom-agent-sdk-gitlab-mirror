import { getCommandQueue, subscribeToCommandQueue } from '../utils/messageQueueManager.js'
import { drainSdkEvents, subscribeToSdkTaskNotifications } from '../utils/sdkEventQueue.js'
import { isTaskNotificationSuppressed } from '../utils/taskContinuationContext.js'

/** Deliver task endings even after their status change let the ask loop go idle. */
export function createHeadlessTaskNotificationDelivery({ emit, wakeCancelledNotifications }: {
  emit: (event: ReturnType<typeof drainSdkEvents>[number]) => void
  wakeCancelledNotifications: () => void
}): () => void {
  let disposed = false
  let scheduled = false
  const unsubscribeSdk = subscribeToSdkTaskNotifications(() => {
    if (scheduled || disposed) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (disposed) return
      // Preserve FIFO: a buffered task_started must precede its terminal event.
      for (const event of drainSdkEvents()) emit(event)
    })
  })
  const unsubscribeCommands = subscribeToCommandQueue(() => {
    // Only cancelled notifications gain this idle wakeup. They emit SDK metadata
    // and hit the stop gate before ask; ordinary task scheduling is unchanged.
    if (!disposed && getCommandQueue().some(isTaskNotificationSuppressed)) wakeCancelledNotifications()
  })
  return () => {
    disposed = true
    unsubscribeSdk()
    unsubscribeCommands()
  }
}
