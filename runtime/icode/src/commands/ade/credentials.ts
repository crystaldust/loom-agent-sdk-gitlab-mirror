import { promises as fs } from 'fs'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { readCliAdePreferences, writeCliAdePreferences } from '@loom/config'
import { AuthBindingSchema, type AuthBinding } from '@loom/host-protocol/auth-store/v1'
import { assertCurrentSharedAuth } from '../../authStore/runtimeGuard'
import { currentTranscriptAccountBinding } from '../../utils/transcriptAccountBoundary'

export interface AdeModel {
  name?: string
  aliasName?: string
  status?: string
}

export interface AdeData {
  id: number
  name?: string
  resourceId?: number
  models?: AdeModel[]
}

export interface Credentials {
  version: 1
  serverUrl: string
  token: string
  authBinding?: AuthBinding
  userInfo: {
    userId?: number | string
    username?: string
    nickname?: string
    email?: string | null
    avatarUrl?: string | null
  }
  selectedAdeId?: number
  adeList: AdeData[]
  updatedAt: string
  updatedBy: 'cli' | 'vscode'
}

function credentialsPath(): string {
  return join(getClaudeConfigHomeDir(), 'credentials.json')
}

export async function readCredentials(): Promise<Credentials | null> {
  const account = currentTranscriptAccountBinding()
  if (account) {
    await assertCurrentSharedAuth()
    const preferences = await readCliAdePreferences({ root: getClaudeConfigHomeDir(), ...account })
    await assertCurrentSharedAuth()
    return { version: 1, serverUrl: account.service, token: process.env.LOOM_API_AUTH_TOKEN ?? '',
      authBinding: AuthBindingSchema.parse(JSON.parse(process.env.LOOM_INTERNAL_AUTH_BINDING!)),
      userInfo: { userId: account.userId }, ...preferences, updatedAt: '', updatedBy: 'cli' }
  }
  const path = credentialsPath()
  let raw: string
  try {
    raw = await fs.readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const parsed = JSON.parse(raw) as { version?: unknown }
    if (parsed.version !== 1) return null
    return parsed as Credentials
  } catch {
    return null
  }
}

export async function writeCredentials(creds: Credentials): Promise<void> {
  const account = currentTranscriptAccountBinding()
  if (account) {
    await assertCurrentSharedAuth()
    const binding = AuthBindingSchema.parse(JSON.parse(process.env.LOOM_INTERNAL_AUTH_BINDING!))
    if (creds.serverUrl !== account.service || String(creds.userInfo.userId) !== account.userId
      || creds.authBinding?.storeId !== binding.storeId || creds.authBinding.authEpoch !== binding.authEpoch || creds.authBinding.credentialId !== binding.credentialId) throw new Error('Shared authentication changed; ADE selection was not saved')
    await writeCliAdePreferences({ root: getClaudeConfigHomeDir(), ...account }, creds)
    return
  }
  const path = credentialsPath()
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(creds, null, 2), { mode: 0o600 })
  await fs.rename(tmp, path)
}

export function getAdeLabel(ade: AdeData): string {
  return ade.name ?? `ADE #${ade.id}`
}

export function getAdeModelName(ade: AdeData): string | undefined {
  return ade.models?.find((m) => m.status === 'enable')?.name
}
