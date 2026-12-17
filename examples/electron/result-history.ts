import type { PersistedTurn } from '@loom/agent-sdk'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { parseAppDesign, type AppDesign } from './app-design'
import type { DiagramSkillRestrictions } from './diagram-availability'
import { hostActionResultSchema, type HostActionResult } from './host-actions'
import type { Goal } from './project-design'
import { writePrivateJsonFile } from './settings'

export interface StoredDiagram {
  data: AppDesign
  skillRestrictions?: DiagramSkillRestrictions
}

export interface ResolvedQuestionRecord {
  interactionId: string
  questions: Array<{
    id: string
    header?: string
    question: string
    multiSelect?: boolean
    options?: Array<{ label: string; description?: string }>
  }>
  answers: Record<string, string>
  selectedLabels?: Record<string, string[]>
  customAnswers?: Record<string, string>
  goalChangeDetails?: Array<{
    label: string
    changes: Array<{ before: Goal | null; after: Goal | null }>
  }>
  timestamp?: number
}

export type DemoTurn = PersistedTurn & {
  diagram?: StoredDiagram
  hostActions?: HostActionResult
  resolvedQuestions?: ResolvedQuestionRecord[]
}

const goalSnapshotSchema = z.strictObject({
  id: z.string().min(1),
  source: z.string(),
  condition: z.string(),
  acceptance: z.string(),
})

const resolvedQuestionSchema: z.ZodType<ResolvedQuestionRecord> = z.strictObject({
  interactionId: z.string().min(1),
  questions: z.array(z.strictObject({
    id: z.string(),
    header: z.string().optional(),
    question: z.string(),
    multiSelect: z.boolean().optional(),
    options: z.array(z.strictObject({
      label: z.string(),
      description: z.string().optional(),
    })).optional(),
  })),
  answers: z.record(z.string(), z.string()),
  selectedLabels: z.record(z.string(), z.array(z.string())).optional(),
  customAnswers: z.record(z.string(), z.string()).optional(),
  goalChangeDetails: z.array(z.strictObject({
    label: z.string(),
    changes: z.array(z.strictObject({
      before: goalSnapshotSchema.nullable(),
      after: goalSnapshotSchema.nullable(),
    })),
  })).optional(),
  timestamp: z.number().optional(),
})

const storedDiagram = z.object({
  data: z.object({ kind: z.literal('app-design') }).passthrough(),
  skillRestrictions: z.record(z.string(), z.enum(['unavailable', 'blocked'])).optional(),
})

type ParsedTurnSidecar = {
  diagram?: StoredDiagram
  hostActions?: HostActionResult
  resolvedQuestions?: ResolvedQuestionRecord[]
}

type StoredResultInput =
  | StoredDiagram
  | { hostActions: HostActionResult }
  | { resolvedQuestion: ResolvedQuestionRecord }

const parsedDiagram = storedDiagram.transform((diagram): StoredDiagram => ({
  ...diagram,
  data: parseAppDesign(diagram.data),
}))

const storedResult: z.ZodType<ParsedTurnSidecar> = z.union([
  storedDiagram.extend({
    resolvedQuestions: z.array(resolvedQuestionSchema).optional(),
  }).transform(({ resolvedQuestions, ...diagram }): ParsedTurnSidecar => ({
    diagram: { ...diagram, data: parseAppDesign(diagram.data) },
    ...(resolvedQuestions?.length ? { resolvedQuestions } : {}),
  })),
  z.strictObject({
    diagram: parsedDiagram.optional(),
    hostActions: hostActionResultSchema.optional(),
    resolvedQuestions: z.array(resolvedQuestionSchema).optional(),
  }),
  z.strictObject({ projectActions: hostActionResultSchema }).transform(({ projectActions }): ParsedTurnSidecar => ({
    hostActions: projectActions,
  })),
  z.strictObject({ projectAction: z.literal('project.create.open') }).transform((): ParsedTurnSidecar => ({
    hostActions: { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } } as const,
  })),
])

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export function accountDirectoryName(userId?: string): string {
  return userId === undefined ? 'default' : hash(userId)
}

export class ResultHistory {
  constructor(private readonly root: string) {}

  private sessionDirectory(sessionId: string, userId?: string): string {
    return join(this.root, accountDirectoryName(userId), hash(sessionId))
  }

  private readTurnSidecar(filePath: string, warnOnInvalid = false): ParsedTurnSidecar | undefined {
    try {
      return storedResult.parse(JSON.parse(readFileSync(filePath, 'utf8')))
    } catch (error) {
      if (warnOnInvalid && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('ELECTRON_RESULT_HISTORY_READ_FAILED:', (error as NodeJS.ErrnoException).code ?? 'invalid saved result')
      }
      return undefined
    }
  }

  save(sessionId: string, userId: string | undefined, runId: string, result: StoredResultInput): void {
    try {
      const filePath = join(this.sessionDirectory(sessionId, userId), `${hash(runId)}.json`)
      const existing = this.readTurnSidecar(filePath)
      const mergedQuestions = [...(existing?.resolvedQuestions ?? [])]
      let nextDiagram = existing?.diagram
      let nextHostActions = existing?.hostActions

      if ('resolvedQuestion' in result) {
        const idx = mergedQuestions.findIndex(item => item.interactionId === result.resolvedQuestion.interactionId)
        if (idx >= 0) mergedQuestions[idx] = result.resolvedQuestion
        else mergedQuestions.push(result.resolvedQuestion)
      } else if ('hostActions' in result) {
        nextHostActions = result.hostActions
        nextDiagram = undefined
      } else {
        nextDiagram = result
        nextHostActions = undefined
      }

      const payload: Record<string, unknown> = nextDiagram
        ? { ...nextDiagram }
        : nextHostActions
          ? { hostActions: nextHostActions }
          : {}
      if (mergedQuestions.length > 0) payload.resolvedQuestions = mergedQuestions
      writePrivateJsonFile(filePath, payload)
    } catch (error) {
      console.warn('ELECTRON_RESULT_HISTORY_WRITE_FAILED:', (error as NodeJS.ErrnoException).code ?? 'write failed')
    }
  }

  withResults(sessionId: string, userId: string | undefined, turns: PersistedTurn[]): DemoTurn[] {
    const directory = this.sessionDirectory(sessionId, userId)
    return turns.map(turn => {
      const sidecar = this.readTurnSidecar(join(directory, `${hash(turn.runId)}.json`), true)
      if (!sidecar) return turn
      if (turn.status !== 'completed') {
        return sidecar.resolvedQuestions?.length
          ? { ...turn, resolvedQuestions: sidecar.resolvedQuestions }
          : turn
      }
      return {
        ...turn,
        ...(sidecar.diagram ? { diagram: sidecar.diagram } : {}),
        ...(sidecar.hostActions ? { hostActions: sidecar.hostActions } : {}),
        ...(sidecar.resolvedQuestions?.length ? { resolvedQuestions: sidecar.resolvedQuestions } : {}),
      }
    })
  }

  delete(sessionId: string, userId?: string): void {
    try {
      rmSync(this.sessionDirectory(sessionId, userId), { recursive: true, force: true })
    } catch (error) {
      console.warn('ELECTRON_RESULT_HISTORY_DELETE_FAILED:', (error as NodeJS.ErrnoException).code ?? 'delete failed')
    }
  }
}
