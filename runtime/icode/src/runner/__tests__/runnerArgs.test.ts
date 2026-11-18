import { expect, it } from 'bun:test'
import { join } from 'node:path'
import { parseRunnerArgs } from '../index.js'

it('keeps directory serve and attach separate from the default legacy account root', () => {
  const legacy = parseRunnerArgs(['serve', '--account-key', 'account'])
  const directory = parseRunnerArgs(['serve', '--account-key', 'account', '--namespace', 'directory-v1'])
  const attach = parseRunnerArgs(['attach', '--account-key', 'account', '--namespace', 'directory-v1'])
  expect(directory.rootDir).toBe(join(legacy.rootDir, 'directory-v1'))
  expect(attach.rootDir).toBe(directory.rootDir)
  expect(parseRunnerArgs(['serve', '--account-key', 'account', '--namespace', 'directory-v1', '--root-dir', '/isolated/root']).rootDir).toBe('/isolated/root')
})
