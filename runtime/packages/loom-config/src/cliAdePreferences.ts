import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWriteFile } from './atomicWriteFile'

export interface AdeData {
  id: number
  name?: string
  resourceId?: number
  adeRoleKey?: string
  adeRoleName?: string
  projectId?: number
  autoModelRouter?: boolean
  modelPoolId?: number
  routingRevision?: string
  models?: Array<Record<string, unknown>>
}

interface CliAccount { root: string; service: string; userId: string }
export interface CliAdePreferences { selectedAdeId?: number; adeList: AdeData[] }

function preferencesPath(account: CliAccount): string {
  const key = createHash('sha256').update(JSON.stringify([account.service, account.userId])).digest('hex')
  return join(account.root, 'clients', 'loom-cli', `${key}.json`)
}

/** Wrapper commands and the kernel's /ade picker share preferences, never auth. */
export async function readCliAdePreferences(account: CliAccount): Promise<CliAdePreferences> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(preferencesPath(account), 'utf8'))
    if (!raw || typeof raw !== 'object' || !('adeList' in raw) || !Array.isArray(raw.adeList)) return { adeList: [] }
    const adeList = raw.adeList.filter((value): value is AdeData => value !== null && typeof value === 'object' && 'id' in value && typeof value.id === 'number' && Number.isSafeInteger(value.id))
    return { adeList, ...('selectedAdeId' in raw && typeof raw.selectedAdeId === 'number' && Number.isSafeInteger(raw.selectedAdeId) ? { selectedAdeId: raw.selectedAdeId } : {}) }
  } catch (error) {
    if (error instanceof SyntaxError || error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return { adeList: [] }
    throw error
  }
}

export async function writeCliAdePreferences(account: CliAccount, preferences: CliAdePreferences): Promise<void> {
  const path = preferencesPath(account)
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await atomicWriteFile(path, JSON.stringify({ adeList: preferences.adeList, selectedAdeId: preferences.selectedAdeId }), { mode: 0o600 })
}
