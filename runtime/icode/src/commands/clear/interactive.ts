import type { InteractiveIntegrationSessionOwner } from '../../services/integrations/InteractiveIntegrationSessionOwner.js'
import {
  clearConversation,
  type ClearConversationOptions,
} from './conversation.js'

/** Plan clear-context 与 idle-return acceptance 共用的真实 interactive clear 边界。 */
export async function clearInteractiveConversation({
  clearOptions,
  integrationSessionOwner,
}: {
  clearOptions: Omit<ClearConversationOptions, 'onSessionChanged'>
  integrationSessionOwner?: Pick<
    InteractiveIntegrationSessionOwner,
    'ensureSession'
  >
}): Promise<void> {
  await clearConversation({
    ...clearOptions,
    onSessionChanged: integrationSessionOwner
      ? id => integrationSessionOwner.ensureSession(id)
      : undefined,
  })
}
