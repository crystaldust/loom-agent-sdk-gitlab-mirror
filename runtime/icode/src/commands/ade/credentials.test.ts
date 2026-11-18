import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readCredentials, writeCredentials } from './credentials'

const previous = { ...process.env }
let root: string
const service = 'https://loom.test/Deployment'
const userId = '7'
let preferencePath: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'loom-ade-shared-'))
  process.env.LOOM_CONFIG_DIR = root
  process.env.LOOM_SERVER_URL = service
  process.env.ICODE_USER_ID = userId
  process.env.LOOM_API_AUTH_TOKEN = 'synthetic-runtime-token'
  process.env.LOOM_INTERNAL_AUTH_BINDING = JSON.stringify({ storeId: randomUUID(), authEpoch: randomUUID(), credentialId: randomUUID() })
  preferencePath = join(root, 'clients', 'loom-cli', createHash('sha256').update(JSON.stringify([service, userId])).digest('hex') + '.json')
  await mkdir(dirname(preferencePath), { recursive: true })
  await writeFile(preferencePath, JSON.stringify({ selectedAdeId: 11, adeList: [{ id: 11, name: 'first' }, { id: 12, name: 'second' }] }))
})
afterEach(async () => {
  process.env = { ...previous }
  await rm(root, { recursive: true, force: true })
})

test('shared TUI reads and updates the same account preferences as the wrapper without recreating legacy credentials', async () => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return
  const creds = await readCredentials()
  expect(creds?.selectedAdeId).toBe(11)
  expect(creds?.adeList.map(ade => ade.id)).toEqual([11, 12])
  await writeCredentials({ ...creds!, selectedAdeId: 12 })
  const saved = await readFile(preferencePath, 'utf8')
  expect(JSON.parse(saved).selectedAdeId).toBe(12)
  expect(saved).not.toContain('synthetic-runtime-token')
  expect(await readFile(join(root, 'credentials.json'), 'utf8').catch(() => undefined)).toBeUndefined()
  process.env.ICODE_USER_ID = '8'
  expect((await readCredentials())?.adeList).toEqual([])
  await expect(writeCredentials({ ...creds!, selectedAdeId: 12 })).rejects.toThrow()
})

test('unbound runtimes retain the legacy preference path', async () => {
  delete process.env.LOOM_INTERNAL_AUTH_BINDING
  const legacy = { version: 1 as const, token: 'synthetic-legacy', serverUrl: service, userInfo: { userId: 7 }, adeList: [{ id: 21 }], updatedAt: '', updatedBy: 'cli' as const }
  await writeCredentials(legacy)
  expect((await readCredentials())?.adeList).toEqual([{ id: 21 }])
})
