import type { InteractionResponse, PendingInteraction, ResponseReceipt } from '@loom/agent-sdk'
import type { ResolvedQuestionRecord } from './result-history'

export interface QuestionResponseMeta {
  selectedLabels?: Record<string, string[]>
  customAnswers?: Record<string, string>
}

export type DisplayQuestionInteraction = Extract<PendingInteraction, { kind: 'question' }> & {
  goalChangeDetails?: ResolvedQuestionRecord['goalChangeDetails']
}

interface SubmissionSnapshot {
  answers: Record<string, string>
  selectedLabels?: Record<string, string[]>
  customAnswers?: Record<string, string>
}

interface TrackedQuestionEntry {
  runId: string
  interaction: DisplayQuestionInteraction
  activeSubmission?: SubmissionSnapshot
}

function assertPlainRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid ${label}: expected object`)
  }
  return value as Record<string, unknown>
}

export function normalizeQuestionResponseMeta(rawMeta: unknown): QuestionResponseMeta {
  if (rawMeta === undefined || rawMeta === null) return {}
  const meta = assertPlainRecord(rawMeta, 'question response meta')
  let selectedLabels: Record<string, string[]> | undefined
  if (meta.selectedLabels !== undefined && meta.selectedLabels !== null) {
    const rawSelected = assertPlainRecord(meta.selectedLabels, 'selectedLabels')
    selectedLabels = {}
    for (const [key, list] of Object.entries(rawSelected)) {
      if (Array.isArray(list) && list.every((item): item is string => typeof item === 'string')) {
        selectedLabels[key] = [...list]
      }
    }
  }
  let customAnswers: Record<string, string> | undefined
  if (meta.customAnswers !== undefined && meta.customAnswers !== null) {
    const rawCustom = assertPlainRecord(meta.customAnswers, 'customAnswers')
    customAnswers = {}
    for (const [key, val] of Object.entries(rawCustom)) {
      if (typeof val === 'string' && val.trim()) {
        customAnswers[key] = val.trim()
      }
    }
  }
  return {
    ...(selectedLabels && Object.keys(selectedLabels).length > 0 ? { selectedLabels } : {}),
    ...(customAnswers && Object.keys(customAnswers).length > 0 ? { customAnswers } : {}),
  }
}

export function deriveRemainingCustomFromText(answerValue: string, selectedLabels: readonly string[]): string {
  if (!answerValue.trim()) return ''
  const remaining = selectedLabels.map(s => s.trim()).filter(Boolean).sort((a, b) => b.length - a.length)
  let rest = answerValue.trim()
  while (rest.length > 0 && remaining.length > 0) {
    const hitIdx = remaining.findIndex(
      lbl => rest === lbl || (rest.startsWith(lbl) && /^\s*,/.test(rest.slice(lbl.length))),
    )
    if (hitIdx < 0) break
    const [hit] = remaining.splice(hitIdx, 1)
    rest = rest.slice(hit.length).replace(/^\s*,\s*/, '').trim()
  }
  while (rest.length > 0 && remaining.length > 0) {
    const hitIdx = remaining.findIndex(
      lbl => rest === lbl || (rest.endsWith(lbl) && /,\s*$/.test(rest.slice(0, -lbl.length))),
    )
    if (hitIdx < 0) break
    const [hit] = remaining.splice(hitIdx, 1)
    rest = rest.slice(0, rest.length - hit.length).replace(/\s*,\s*$/, '').trim()
  }
  return rest
}

function deriveRemainingCustomFromArray(values: readonly string[], selectedLabels: readonly string[]): string {
  const remaining = [...selectedLabels]
  const customParts: string[] = []
  for (const item of values) {
    const idx = remaining.indexOf(item)
    if (idx >= 0) {
      remaining.splice(idx, 1)
    } else if (item.trim()) {
      customParts.push(item.trim())
    }
  }
  return customParts.join(', ')
}

export class PendingQuestionTracker {
  private readonly entries = new Map<string, TrackedQuestionEntry>()

  trackRequested(runId: string, interaction: DisplayQuestionInteraction): void {
    this.entries.set(interaction.interactionId, { runId, interaction })
  }

  clearRun(runId: string): void {
    for (const [qid, entry] of this.entries) {
      if (entry.runId === runId) this.entries.delete(qid)
    }
  }

  async submit(options: {
    response: Extract<InteractionResponse, { kind: 'question' }>
    rawMeta?: unknown
    fallbackPending?: { runId: string; interaction: DisplayQuestionInteraction }
    forward: () => Promise<ResponseReceipt>
  }): Promise<ResponseReceipt> {
    const { response, rawMeta, fallbackPending, forward } = options
    const normalizedMeta = normalizeQuestionResponseMeta(rawMeta)
    let entry = this.entries.get(response.interactionId)
    if (!entry && fallbackPending) {
      entry = { runId: fallbackPending.runId, interaction: fallbackPending.interaction }
      this.entries.set(response.interactionId, entry)
    }
    let ownedSubmission: SubmissionSnapshot | undefined
    if (entry && !entry.activeSubmission) {
      const normalizedAnswers: Record<string, string> = {}
      const mergedSelectedLabels: Record<string, string[]> = { ...(normalizedMeta.selectedLabels ?? {}) }
      const mergedCustomAnswers: Record<string, string> = { ...(normalizedMeta.customAnswers ?? {}) }
      for (const [key, value] of Object.entries(response.answers ?? {})) {
        const matchedQuestion = entry.interaction.questions.find(q => q.id === key)
          ?? entry.interaction.questions.find(q => q.question === key)
        const canonicalKey = matchedQuestion?.id ?? key
        const explicitSelected = normalizedMeta.selectedLabels?.[canonicalKey] ?? normalizedMeta.selectedLabels?.[key]
        const explicitCustom = normalizedMeta.customAnswers?.[canonicalKey] ?? normalizedMeta.customAnswers?.[key]
        if (typeof value === 'string') {
          normalizedAnswers[canonicalKey] = value
          if (explicitSelected) {
            mergedSelectedLabels[canonicalKey] = [...explicitSelected]
          }
          if (explicitCustom) {
            mergedCustomAnswers[canonicalKey] = explicitCustom
          } else if (explicitSelected) {
            const derivedCustom = deriveRemainingCustomFromText(value, explicitSelected)
            if (derivedCustom) mergedCustomAnswers[canonicalKey] = derivedCustom
          }
        } else if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) {
          normalizedAnswers[canonicalKey] = value.join(', ')
          let effectiveSelected: string[] | undefined
          if (explicitSelected) {
            effectiveSelected = [...explicitSelected]
            mergedSelectedLabels[canonicalKey] = effectiveSelected
          } else if (matchedQuestion?.options?.length) {
            const knownLabels = new Set(matchedQuestion.options.map(opt => opt.label))
            effectiveSelected = value.filter(item => knownLabels.has(item))
            mergedSelectedLabels[canonicalKey] = effectiveSelected
          }
          if (explicitCustom) {
            mergedCustomAnswers[canonicalKey] = explicitCustom
          } else if (effectiveSelected) {
            const derivedCustom = deriveRemainingCustomFromArray(value, effectiveSelected)
            if (derivedCustom) mergedCustomAnswers[canonicalKey] = derivedCustom
          }
        }
      }
      ownedSubmission = {
        answers: normalizedAnswers,
        ...(Object.keys(mergedSelectedLabels).length > 0 ? { selectedLabels: mergedSelectedLabels } : {}),
        ...(Object.keys(mergedCustomAnswers).length > 0 ? { customAnswers: mergedCustomAnswers } : {}),
      }
      entry.activeSubmission = ownedSubmission
    }
    try {
      const receipt = await forward()
      if (ownedSubmission && entry && entry.activeSubmission === ownedSubmission && receipt.status !== 'applied') {
        entry.activeSubmission = undefined
      }
      return receipt
    } catch (error) {
      if (ownedSubmission && entry && entry.activeSubmission === ownedSubmission) {
        entry.activeSubmission = undefined
      }
      throw error
    }
  }

  resolve(
    interactionId: string,
    resolution: 'responded' | 'cancelled' | undefined,
    timestamp: number,
  ): ResolvedQuestionRecord | undefined {
    const tracked = this.entries.get(interactionId)
    this.entries.delete(interactionId)
    if (!tracked || resolution !== 'responded' || !tracked.activeSubmission) return undefined
    return {
      interactionId,
      questions: tracked.interaction.questions.map(q => ({
        id: q.id,
        ...(q.header !== undefined ? { header: q.header } : {}),
        question: q.question,
        ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
        ...(q.options !== undefined ? {
          options: q.options.map(o => ({ label: o.label, ...(o.description !== undefined ? { description: o.description } : {}) })),
        } : {}),
      })),
      answers: tracked.activeSubmission.answers,
      ...(tracked.activeSubmission.selectedLabels ? { selectedLabels: tracked.activeSubmission.selectedLabels } : {}),
      ...(tracked.activeSubmission.customAnswers ? { customAnswers: tracked.activeSubmission.customAnswers } : {}),
      ...(tracked.interaction.goalChangeDetails?.length
        ? { goalChangeDetails: tracked.interaction.goalChangeDetails }
        : {}),
      timestamp,
    }
  }
}
