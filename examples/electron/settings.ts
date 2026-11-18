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
}

const fields = ['baseUrl', 'model', 'apiKey', 'encryptedApiKey', 'workspaceRoot', 'domainKnowledgeDir'] as const

export function loadSettings(path: string): SavedSettings {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const settings: SavedSettings = {}
    for (const field of fields) {
      const item = (value as Record<string, unknown>)[field]
      if (typeof item === 'string') settings[field] = item
    }
    return settings
  } catch {
    return {}
  }
}

export function saveSettingsFile(path: string, settings: SavedSettings): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(settings, null, 2) + '\n')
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
