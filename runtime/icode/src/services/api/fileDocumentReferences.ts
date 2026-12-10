import { createHash } from 'node:crypto'
import type { BetaRequestDocumentBlock } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { MAX_DOCUMENT_FILE_REFERENCES } from '../../../../../src/protocol/v1.js'
import type { Message, UserMessage } from '../../types/message.js'
import { isFileDocumentBlock } from '../../utils/mediaBlocks.js'

type StoredFileDocument = BetaRequestDocumentBlock & {
  loomExpiresAt?: number
  loomDocumentProviderScope?: string
}

export const HISTORICAL_DOCUMENT_OVERFLOW_NOTICE = '[部分历史附件因超出上下文预算已移除，可按需重新上传。]'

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

export function clearHistoricalFileDocumentReferences(messages: Message[]): void {
  let cleared = false
  for (const [index, message] of messages.entries()) {
    // Old checkpoints lack fingerprints. Mark a prior usage anchor whose input
    // could have included the references being cleared from the working copy.
    if (cleared && message.type === 'assistant' && message.loomFileDocumentUsageFingerprint === undefined) {
      messages[index] = { ...message, loomFileDocumentUsageFingerprint: null }
    }
    if (message.type !== 'user' || !Array.isArray(message.message.content) ||
      !message.message.content.some(isFileDocumentBlock)) continue

    const content = message.message.content.map(block => isFileDocumentBlock(block)
      ? { type: 'text', text: '[历史附件引用已清除。]' }
      : block)
    messages[index] = { ...message, message: { ...message.message, content } }
    cleared = true
  }
}

export function fileDocumentUsageFingerprint(messages: readonly Message[], end = messages.length): string {
  const ids: string[] = []
  for (let index = 0; index < end; index++) {
    const message = messages[index]
    if (message?.type !== 'user' || !Array.isArray(message.message.content)) continue
    for (const block of message.message.content) {
      if (!isFileDocumentBlock(block)) continue
      const source = block.source as { file_id?: unknown } | undefined
      if (typeof source?.file_id === 'string') ids.push(source.file_id)
    }
  }
  return ids.length ? createHash('sha256').update(JSON.stringify(ids)).digest('hex') : ''
}

export function prepareFileDocumentReferences<T extends Message>(
  messages: readonly T[],
  providerScope?: string,
): T[] {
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
  return prepared
}

export function collectCompactedFileDocumentReferences(
  messages: readonly Message[],
  keptMessages: readonly Message[],
  providerScope: string,
): Exclude<UserMessage['message']['content'], string> {
  const keptIds = new Set(keptMessages.map(message => message.uuid))
  return prepareFileDocumentReferences(messages, providerScope).flatMap((prepared, index) => {
    const original = messages[index]
    if (prepared.type !== 'user' || original?.type !== 'user' ||
        (original.uuid !== undefined && keptIds.has(original.uuid))) return []
    const preparedContent = prepared.message.content
    const originalContent = original.message.content
    if (!Array.isArray(preparedContent) || !Array.isArray(originalContent)) return []

    // Preparation preserves block positions but strips metadata needed for later turns.
    return originalContent.filter((_, blockIndex) => isFileDocumentBlock(preparedContent[blockIndex]))
  })
}

export function planCompactedHistoryWithoutDocuments(
  messages: readonly Message[],
  providerScope: string,
  activeDocumentPromptUuid?: string,
): ReadonlyMap<string, UserMessage> | undefined {
  const boundary = messages.findLastIndex(message => message.type === 'system' && message.subtype === 'compact_boundary')
  if (boundary < 0) return undefined

  const prepared = prepareFileDocumentReferences(messages.slice(boundary + 1), providerScope)
  const replacements = new Map<string, UserMessage>()
  let removedOutgoingDocument = false
  for (const [index, outgoing] of prepared.entries()) {
    const original = messages[boundary + 1 + index]
    if (activeDocumentPromptUuid && original?.uuid === activeDocumentPromptUuid) break
    if (original?.type !== 'user' || !original.uuid || !Array.isArray(original.message.content)) continue

    // Also remove same-provider references hidden by the request limit, so they cannot
    // enter the retry in place of the removed references. Keep other provider scopes.
    const content = original.message.content.filter(block => !isFileDocumentBlock(block) ||
      block.loomDocumentProviderScope !== providerScope)
    if (content.length === original.message.content.length) continue

    if (outgoing.type === 'user' && Array.isArray(outgoing.message.content) && outgoing.message.content.some(isFileDocumentBlock)) {
      removedOutgoingDocument = true
    }
    replacements.set(original.uuid, {
      ...original,
      message: { ...original.message, content: [...content, { type: 'text', text: HISTORICAL_DOCUMENT_OVERFLOW_NOTICE }] },
    })
  }
  return removedOutgoingDocument ? replacements : undefined
}
