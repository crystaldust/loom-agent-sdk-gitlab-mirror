import {
  type RefObject,
  useCallback,
} from 'react'
import type { ScrollBoxHandle } from '../ink/components/ScrollBox.js'
import type { RemoteSessionConfig } from '../remote/RemoteSessionManager.js'
import type { Message } from '../types/message.js'

type Props = {
  /** Gated on viewerOnly — non-viewer sessions have no remote history to page. */
  config: RemoteSessionConfig | undefined
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>
  scrollRef: RefObject<ScrollBoxHandle | null>
  /** Called after prepend from the layout effect with message count + height
   *  delta. Lets useUnseenDivider shift dividerIndex + dividerYRef. */
  onPrepend?: (indexDelta: number, heightDelta: number) => void
}

type Result = {
  /** Trigger for ScrollKeybindingHandler's onScroll composition. */
  maybeLoadOlder: (handle: ScrollBoxHandle) => void
}

/**
 * Stub: assistant session history loading is removed (KAIROS feature removed).
 * This hook is only called inside a feature('KAIROS') gate in REPL.tsx,
 * so it is dead code in Loom builds.
 */
export function useAssistantHistory(_props: Props): Result {
  const maybeLoadOlder = useCallback((_handle: ScrollBoxHandle) => {}, [])
  return { maybeLoadOlder }
}
