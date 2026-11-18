import { expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { getOriginalCwd, setOriginalCwd } from '../../bootstrap/state.js'
import { runInThread } from '../../bootstrap/threadContext.js'
import { scanAndPrepareDomainKnowledge } from '../../cli/domainKnowledge.js'
import { deleteDirectProviderThreadState, setDirectProviderThreadState } from '../../cli/directProviderState.js'
import { getEmptyToolPermissionContext, type Tool } from '../../Tool.js'
import { SubmitResultTool } from '../../tools/SubmitResultTool/SubmitResultTool.js'
import { findSimilarFile, suggestPathUnderCwd } from '../file.js'
import { getFsImplementation } from '../fsOperations.js'
import { checkReadPermissionForTool, checkWritePermissionForTool } from './filesystem.js'

ensureBootstrapMacro()

it.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')(
  'keeps domain documentation read-only for path case variants',
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-domain-case-')))
    const threadId = 'domain-case'
    const oldCwd = getOriginalCwd()
    const oldMode = process.env.LOOM_DIRECT_PROVIDER
    const oldConfig = process.env.LOOM_CONFIG_DIR
    try {
      process.env.LOOM_DIRECT_PROVIDER = '1'
      process.env.LOOM_CONFIG_DIR = join(root, 'config')
      setOriginalCwd(root)
      const domainKnowledgeDir = join(root, 'DomainDocs')
      mkdirSync(domainKnowledgeDir)
      setDirectProviderThreadState({ threadId, workspaceRoot: root, domainKnowledgeDir })

      const path = join(root, 'domaindocs', 'new-subdirectory', 'new.md')
      const tool = { name: 'Write', getPath: () => path } as Tool
      const decision = runInThread({ threadId }, () =>
        checkWritePermissionForTool(tool, {}, getEmptyToolPermissionContext(), [path]),
      )
      expect(decision.behavior).toBe('deny')
    } finally {
      deleteDirectProviderThreadState(threadId)
      setOriginalCwd(oldCwd)
      if (oldMode === undefined) delete process.env.LOOM_DIRECT_PROVIDER
      else process.env.LOOM_DIRECT_PROVIDER = oldMode
      if (oldConfig === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = oldConfig
      rmSync(root, { recursive: true, force: true })
    }
  },
)

it('denies Windows network and device namespace paths before checking file permissions or results', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-domain-network-')))
  const threadId = 'domain-network'
  const oldMode = process.env.LOOM_DIRECT_PROVIDER
  const oldPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  let realpathSpy: ReturnType<typeof spyOn> | undefined
  let lstatSpy: ReturnType<typeof spyOn> | undefined
  try {
    process.env.LOOM_DIRECT_PROVIDER = '1'
    setDirectProviderThreadState({ threadId, workspaceRoot: root, domainKnowledgeDir: root })
    Object.defineProperty(process, 'platform', { ...oldPlatform, value: 'win32' })
    realpathSpy = spyOn(fs, 'realpathSync').mockImplementation(() => {
      throw new Error('Fixture intercepted filesystem access')
    })
    lstatSpy = spyOn(fs, 'lstatSync').mockImplementation(() => {
      throw new Error('Fixture intercepted filesystem access')
    })
    const context = getEmptyToolPermissionContext()
    for (const path of ['//fixture-host/share/probe.md', '\\\\.\\pipe\\loom-fixture']) {
      const tool = { name: 'Read', getPath: () => path } as Tool
      const read = runInThread({ threadId }, () => checkReadPermissionForTool(tool, {}, context))
      const write = runInThread({ threadId }, () => checkWritePermissionForTool(tool, {}, context))
      const result = await runInThread({ threadId }, () => SubmitResultTool.call({ files: [{ path }] } as never, {} as never))
      expect(realpathSpy).not.toHaveBeenCalled()
      expect(lstatSpy).not.toHaveBeenCalled()
      expect(read.behavior).toBe('deny')
      expect(write.behavior).toBe('deny')
      expect(result.data).toMatchObject({ ok: false, error: expect.stringContaining('requires a local file path') })
    }
  } finally {
    realpathSpy?.mockRestore()
    lstatSpy?.mockRestore()
    Object.defineProperty(process, 'platform', oldPlatform)
    deleteDirectProviderThreadState(threadId)
    if (oldMode === undefined) delete process.env.LOOM_DIRECT_PROVIDER
    else process.env.LOOM_DIRECT_PROVIDER = oldMode
    rmSync(root, { recursive: true, force: true })
  }
})

it('rejects Windows links and junctions before following any path component', async () => {
  const { GrepTool } = await import('../../tools/GrepTool/GrepTool.js')
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-domain-link-')))
  const threadId = 'domain-link'
  const oldMode = process.env.LOOM_DIRECT_PROVIDER
  const oldPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const oldCwd = getOriginalCwd()
  const workspaceRoot = join(root, 'workspace')
  const otherDir = join(root, 'other')
  const alias = join(workspaceRoot, 'alias')
  const path = join(alias, 'README.md')
  const localPath = join(workspaceRoot, 'README.md')
  try {
    mkdirSync(workspaceRoot)
    mkdirSync(otherDir)
    writeFileSync(localPath, 'Local entry document')
    writeFileSync(join(otherDir, 'README.md'), 'LINK_TARGET_MUST_NOT_BE_READ')
    symlinkSync(otherDir, alias, 'junction')
    process.env.LOOM_DIRECT_PROVIDER = '1'
    setOriginalCwd(workspaceRoot)
    setDirectProviderThreadState({ threadId, workspaceRoot, domainKnowledgeDir: workspaceRoot })
    Object.defineProperty(process, 'platform', { ...oldPlatform, value: 'win32' })
    const statSpy = spyOn(getFsImplementation(), 'stat')
    try {
      const grepValidation = await GrepTool.validateInput!({ path, pattern: '.' }, {} as never)
      const tool = { name: 'Read', getPath: () => path } as Tool
      const read = runInThread({ threadId }, () => checkReadPermissionForTool(tool, {}, getEmptyToolPermissionContext()))
      const result = await runInThread({ threadId }, () => SubmitResultTool.call({ files: [{ path }] } as never, {} as never))
      const scan = scanAndPrepareDomainKnowledge(alias)
      expect(grepValidation.result).toBe(false)
      expect(statSpy).not.toHaveBeenCalled()
      expect(read.behavior).toBe('deny')
      expect(result.data).toMatchObject({ ok: false, error: expect.stringContaining('links') })
      expect(scan).toMatchObject({ status: 'error', entryFiles: [] })
      const localScan = scanAndPrepareDomainKnowledge(workspaceRoot)
      expect(localScan).toMatchObject({ status: 'loaded', entryFiles: [localPath], totalMarkdownFiles: 1 })
      expect(localScan.contextBlock).not.toContain('LINK_TARGET_MUST_NOT_BE_READ')
      expect(await GrepTool.validateInput!({ path: localPath, pattern: '.' }, {} as never)).toEqual({ result: true })
      expect(findSimilarFile(join(alias, 'README.txt'))).toBeUndefined()
      expect(await suggestPathUnderCwd(join(root, 'alias', 'README.md'))).toBeUndefined()
    } finally {
      statSpy.mockRestore()
    }
  } finally {
    Object.defineProperty(process, 'platform', oldPlatform)
    setOriginalCwd(oldCwd)
    deleteDirectProviderThreadState(threadId)
    if (oldMode === undefined) delete process.env.LOOM_DIRECT_PROVIDER
    else process.env.LOOM_DIRECT_PROVIDER = oldMode
    rmSync(root, { recursive: true, force: true })
  }
})

it('denies symlinked tool-results artifacts and protected SDK journals even when domainKnowledgeDir is an ancestor', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-sec-perm-')))
  const threadId = 'sec-perm-1'
  const oldCwd = getOriginalCwd()
  const oldMode = process.env.LOOM_DIRECT_PROVIDER
  const oldHome = process.env.LOOM_AGENT_SDK_HOME
  try {
    const workspaceRoot = join(root, 'ws')
    const homeDir = join(root, 'home')
    const loomRoot = join(homeDir, '.loom')
    const outsideDir = join(root, 'outside')
    const sdkProjectDir = join(loomRoot, 'projects', 'agent-sdk', '0'.repeat(64))
    const journalFile = join(sdkProjectDir, `${threadId}.jsonl`)
    const lockFile = join(loomRoot, 'agent-sdk', 'locks', `${threadId}.lock`)
    const artifactsDir = join(loomRoot, 'agent-sdk', 'artifacts', threadId)
    mkdirSync(workspaceRoot, { recursive: true })
    mkdirSync(sdkProjectDir, { recursive: true })
    mkdirSync(join(loomRoot, 'agent-sdk', 'locks'), { recursive: true })
    mkdirSync(artifactsDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })
    writeFileSync(journalFile, '{"type":"session.created"}\n')
    writeFileSync(join(outsideDir, 'leak.txt'), 'OUTSIDE_SECRET')
    symlinkSync(outsideDir, join(artifactsDir, 'tool-results'))

    process.env.LOOM_DIRECT_PROVIDER = '1'
    process.env.LOOM_AGENT_SDK_HOME = homeDir
    setOriginalCwd(workspaceRoot)
    setDirectProviderThreadState({
      threadId,
      sessionId: threadId,
      workspaceRoot,
      domainKnowledgeDir: loomRoot,
      journalFile,
      lockFile,
      artifactsDir,
      disablePersistence: false,
    })

    const leakPath = join(artifactsDir, 'tool-results', 'leak.txt')
    const readTool = { name: 'Read', getPath: () => leakPath } as Tool
    const symlinkDecision = runInThread({ threadId }, () =>
      checkReadPermissionForTool(readTool, { file_path: leakPath }, getEmptyToolPermissionContext()),
    )
    expect(symlinkDecision.behavior).toBe('deny')

    const journalReadTool = { name: 'Read', getPath: () => journalFile } as Tool
    const journalDecision = runInThread({ threadId }, () =>
      checkReadPermissionForTool(journalReadTool, { file_path: journalFile }, getEmptyToolPermissionContext()),
    )
    expect(journalDecision.behavior).toBe('deny')
  } finally {
    deleteDirectProviderThreadState(threadId)
    setOriginalCwd(oldCwd)
    if (oldMode === undefined) delete process.env.LOOM_DIRECT_PROVIDER
    else process.env.LOOM_DIRECT_PROVIDER = oldMode
    if (oldHome === undefined) delete process.env.LOOM_AGENT_SDK_HOME
    else process.env.LOOM_AGENT_SDK_HOME = oldHome
    rmSync(root, { recursive: true, force: true })
  }
})
