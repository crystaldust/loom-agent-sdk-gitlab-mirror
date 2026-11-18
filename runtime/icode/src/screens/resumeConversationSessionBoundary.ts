import { dirname } from 'path'
import type { InteractiveIntegrationSessionOwner } from '../services/integrations/InteractiveIntegrationSessionOwner.js'
import { switchInteractiveSession } from '../services/integrations/InteractiveIntegrationSessionOwner.js'
import { asSessionId } from '../types/ids.js'

/**
 * ResumeConversation picker 在 REPL mount 前完成的 local-session 边界。
 * fork picker 保留进程为 fork 预生成的 local id，不切回来源 session；随后 REPL 的
 * query ensure 继续作为 backstop。
 */
export async function applyResumeConversationSessionBoundary({
  sessionId,
  fullPath,
  forkSession,
  integrationSessionOwner,
}: {
  sessionId: string | undefined
  fullPath: string | undefined
  forkSession: boolean
  integrationSessionOwner?: InteractiveIntegrationSessionOwner
}): Promise<boolean> {
  if (!sessionId || forkSession) return false
  await switchInteractiveSession({
    sessionId: asSessionId(sessionId),
    projectDir: fullPath ? dirname(fullPath) : null,
    onSessionChanged: integrationSessionOwner
      ? id => integrationSessionOwner.ensureSession(id)
      : undefined,
  })
  return true
}
