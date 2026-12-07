import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export interface SavedSettings {
  baseUrl?: string
  model?: string
  apiKey?: string
  encryptedApiKey?: string
  workspaceRoot?: string
  domainKnowledgeDir?: string
  skillsDirs?: string[]
  maxContextTokens?: number
}

const fields = ['baseUrl', 'model', 'apiKey', 'encryptedApiKey', 'workspaceRoot', 'domainKnowledgeDir'] as const

export function isSkillDirectoryList(value: unknown): value is string[] {
  return Array.isArray(value) && Array.from(value).every(dir => typeof dir === 'string' && dir.trim().length > 0)
}

export function isContextTokenLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function loadSettings(path: string): SavedSettings {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const raw = value as Record<string, unknown>
    const settings: SavedSettings = {}
    for (const field of fields) {
      const item = raw[field]
      if (typeof item === 'string') settings[field] = item
    }
    if (isSkillDirectoryList(raw.skillsDirs)) settings.skillsDirs = raw.skillsDirs
    if (isContextTokenLimit(raw.maxContextTokens)) settings.maxContextTokens = raw.maxContextTokens
    return settings
  } catch {
    return {}
  }
}

export function saveSettingsFile(path: string, settings: SavedSettings): void {
  writePrivateJsonFile(path, settings)
}

export function writePrivateJsonFile(path: string, value: unknown): void {
  writePrivateFile(path, JSON.stringify(value, null, 2) + '\n')
}

export function writePrivateFile(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, contents)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // On POSIX, the new file also replaces any previous looser permissions.
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
