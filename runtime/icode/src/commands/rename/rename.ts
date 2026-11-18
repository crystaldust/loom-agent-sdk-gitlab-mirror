import type { UUID } from 'crypto'
import { getSessionId } from '../../bootstrap/state.js'
import {
  getBridgeBaseUrlOverride,
  getBridgeTokenOverride,
} from '../../bridge/bridgeConfig.js'
import type { ToolUseContext } from '../../Tool.js'
import type {
  LocalJSXCommandContext,
  LocalJSXCommandOnDone,
} from '../../types/command.js'
import { isAppServerDaemon } from '../../utils/envUtils.js'
import { logError } from '../../utils/log.js'
import {
  getTranscriptPath,
  isTranscriptPersistenceDisabled,
  saveCustomTitle,
} from '../../utils/sessionStorage.js'

export async function call(
  onDone: LocalJSXCommandOnDone,
  context: ToolUseContext & LocalJSXCommandContext,
  args: string,
): Promise<null> {
  if (isAppServerDaemon()) {
    onDone('当前客户端已有会话重命名入口，请在会话历史中操作。', {
      display: 'system',
    })
    return null
  }

  const title = args.trim()
  if (!title) {
    onDone('Usage: /rename <title>', { display: 'system' })
    return null
  }

  if (isTranscriptPersistenceDisabled()) {
    onDone('Session persistence is disabled. Enable it to use /rename.', {
      display: 'system',
    })
    return null
  }

  const sessionId = getSessionId() as UUID

  try {
    await saveCustomTitle(sessionId, title, getTranscriptPath())
  } catch (error) {
    logError(error)
    onDone(
      'Failed to rename session. Check that the session directory is writable and has free disk space.',
      { display: 'system' },
    )
    return null
  }

  const bridgeSessionId = context.getAppState().replBridgeSessionId
  if (bridgeSessionId) {
    const tokenOverride = getBridgeTokenOverride()
    void import('../../bridge/createSession.js').then(
      ({ updateBridgeSessionTitle }) =>
        updateBridgeSessionTitle(bridgeSessionId, title, {
          baseUrl: getBridgeBaseUrlOverride(),
          getAccessToken: tokenOverride ? () => tokenOverride : undefined,
        }).catch(() => {}),
    )
  }

  onDone(`Session renamed to: ${title}`, { display: 'system' })
  return null
}
