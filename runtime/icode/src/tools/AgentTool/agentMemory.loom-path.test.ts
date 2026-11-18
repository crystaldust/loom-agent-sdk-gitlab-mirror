import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { join, sep } from 'path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import {
  getAgentMemoryDir,
  getMemoryScopeDisplay,
  isAgentMemoryPath,
} from './agentMemory.js'
import { getSnapshotDirForAgent } from './agentMemorySnapshot.js'

ensureBootstrapMacro()

const originalConfigDir = process.env.LOOM_PROJECT_CONFIG_DIRNAME
const originalRemoteDir = process.env.LOOM_REMOTE_MEMORY_DIR
beforeEach(() => {
  delete process.env.LOOM_REMOTE_MEMORY_DIR
})
afterEach(() => {
  if (originalConfigDir === undefined) delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
  else process.env.LOOM_PROJECT_CONFIG_DIRNAME = originalConfigDir
  if (originalRemoteDir === undefined) delete process.env.LOOM_REMOTE_MEMORY_DIR
  else process.env.LOOM_REMOTE_MEMORY_DIR = originalRemoteDir
})

describe('agent memory in an isolated project', () => {
  it('writes project and local memory under .loom and recognizes those paths', () => {
    process.env.LOOM_PROJECT_CONFIG_DIRNAME = '.loom'
    runWithCwdOverride('/tmp/project', () => {
      const project = join('/tmp/project', '.loom', 'agent-memory', 'reviewer') + sep
      const local = join('/tmp/project', '.loom', 'agent-memory-local', 'reviewer') + sep
      expect(getAgentMemoryDir('reviewer', 'project')).toBe(project)
      expect(getAgentMemoryDir('reviewer', 'local')).toBe(local)
      expect(isAgentMemoryPath(join(project, 'MEMORY.md'))).toBe(true)
      expect(isAgentMemoryPath(join(local, 'MEMORY.md'))).toBe(true)
      expect(getMemoryScopeDisplay('project')).toContain('.loom/agent-memory/')
      expect(getSnapshotDirForAgent('reviewer')).toBe(join('/tmp/project', '.loom', 'agent-memory-snapshots', 'reviewer'))
    })
  })

  it('preserves the legacy directory for hosts without project isolation', () => {
    delete process.env.LOOM_PROJECT_CONFIG_DIRNAME
    runWithCwdOverride('/tmp/project', () => {
      expect(getAgentMemoryDir('reviewer', 'project')).toBe(join('/tmp/project', '.loom', 'agent-memory', 'reviewer') + sep)
    })
  })
})
