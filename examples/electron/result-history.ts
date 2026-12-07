import type { PersistedTurn } from '@loom/agent-sdk'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { parseAppDesign, type AppDesign } from './app-design'
import type { DiagramSkillRestrictions } from './diagram-availability'
import { hostActionResultSchema, type HostActionResult } from './host-actions'
import { writePrivateJsonFile } from './settings'

export interface StoredDiagram {
  data: AppDesign
  skillRestrictions?: DiagramSkillRestrictions
}

export type DemoTurn = PersistedTurn & { diagram?: StoredDiagram; hostActions?: HostActionResult }

const storedDiagram = z.object({
  data: z.object({ kind: z.literal('app-design') }).passthrough(),
  skillRestrictions: z.record(z.string(), z.enum(['unavailable', 'blocked'])).optional(),
})

type StoredResult = StoredDiagram | { hostActions: HostActionResult }

const storedResult = z.union([
  storedDiagram.transform(diagram => ({ diagram: { ...diagram, data: parseAppDesign(diagram.data) } })),
  z.strictObject({ hostActions: hostActionResultSchema }),
  z.strictObject({ projectActions: hostActionResultSchema }).transform(({ projectActions }) => ({ hostActions: projectActions })),
  z.strictObject({ projectAction: z.literal('project.create.open') }).transform(() => ({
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

  save(sessionId: string, userId: string | undefined, runId: string, result: StoredResult): void {
    try {
      writePrivateJsonFile(join(this.sessionDirectory(sessionId, userId), `${hash(runId)}.json`), result)
    } catch (error) {
      console.warn('ELECTRON_RESULT_HISTORY_WRITE_FAILED:', (error as NodeJS.ErrnoException).code ?? 'write failed')
    }
  }

  withResults(sessionId: string, userId: string | undefined, turns: PersistedTurn[]): DemoTurn[] {
    const directory = this.sessionDirectory(sessionId, userId)
    return turns.map(turn => {
      if (turn.status !== 'completed') return turn
      try {
        const result = storedResult.parse(JSON.parse(readFileSync(join(directory, `${hash(turn.runId)}.json`), 'utf8')))
        return { ...turn, ...result }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn('ELECTRON_RESULT_HISTORY_READ_FAILED:', (error as NodeJS.ErrnoException).code ?? 'invalid saved result')
        }
        return turn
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
