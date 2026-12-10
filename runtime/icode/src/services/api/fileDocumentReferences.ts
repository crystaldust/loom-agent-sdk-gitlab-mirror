import type { BetaRequestDocumentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { MAX_DOCUMENT_FILE_REFERENCES } from '../../../../../src/protocol/v1.js'
import type { AssistantMessage, UserMessage } from '../../types/message.js'
import { isFileDocumentBlock } from '../../utils/mediaBlocks.js'

type StoredFileDocument = BetaRequestDocumentBlock & {
  loomExpiresAt?: number
  loomDocumentProviderScope?: string
}

export function createFileDocumentBlock(fileId: string, providerScope?: string, expiresAt?: number): ContentBlockParam {
  const document: StoredFileDocument = {
    type: 'document',
    source: { type: 'file', file_id: fileId },
    ...(providerScope !== undefined && { loomDocumentProviderScope: providerScope }),
    ...(expiresAt !== undefined && { loomExpiresAt: expiresAt }),
  }
  // The native prompt path accepts Messages blocks and passes document sources through.
  return document as ContentBlockParam
}

export function prepareFileDocumentReferences(
  messages: (UserMessage | AssistantMessage)[],
  providerScope?: string,
): {
  messages: (UserMessage | AssistantMessage)[]
  hasReferences: boolean
} {
  const prepared = [...messages]
  const now = Date.now()
  let remaining = MAX_DOCUMENT_FILE_REFERENCES
  for (let index = prepared.length - 1; index >= 0; index--) {
    const message = prepared[index]
    if (message?.type !== 'user' || !Array.isArray(message.message.content) ||
      !message.message.content.some(isFileDocumentBlock)) continue

    const content = [...message.message.content]
    for (let blockIndex = content.length - 1; blockIndex >= 0; blockIndex--) {
      const block = content[blockIndex]
      if (!isFileDocumentBlock(block)) continue
      const { loomExpiresAt, loomDocumentProviderScope, ...reference } = block as StoredFileDocument
      if (!loomDocumentProviderScope || loomDocumentProviderScope !== providerScope) {
        content[blockIndex] = { type: 'text', text: '[附件所属模型配置已变更或无法确认，请重新上传。]' }
      } else if (loomExpiresAt !== undefined && loomExpiresAt <= now) {
        content[blockIndex] = { type: 'text', text: '[附件已过期，可重新上传。]' }
      } else if (remaining === 0) {
        content[blockIndex] = { type: 'text', text: '[附件已超出本次请求可引用的数量。]' }
      } else {
        --remaining
        content[blockIndex] = reference as ContentBlockParam
      }
    }
    prepared[index] = { ...message, message: { ...message.message, content } }
  }
  return { messages: prepared, hasReferences: remaining < MAX_DOCUMENT_FILE_REFERENCES }
}
