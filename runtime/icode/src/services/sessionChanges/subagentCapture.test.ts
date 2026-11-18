import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSubagentContext } from '../../utils/forkedAgent.js'
import { openSessionChanges } from './service.js'
import type { SessionChangesService } from './types.js'
import type { ToolUseContext } from '../../Tool.js'
import { FileWriteTool } from '../../tools/FileWriteTool/FileWriteTool.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { randomUUID } from 'crypto'

/**
 * T3 子代理归属反证（实施计划 §5）：createSubagentContext 必须共享
 * parentContext.sessionChanges —— 主会话、后台子代理、嵌套子代理产生同一会话统计；
 * 另一根会话保持隔离。同时用真实文件工具写入验证共享服务收到变化，
 * 不只证明引用相等。
 */

let tempDir: string
let configDir: string

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'loom-sc-sub-'))
  configDir = mkdtempSync(join(tmpdir(), 'loom-sc-sub-config-'))
  process.chdir(tempDir)
})

afterAll(() => {
  process.chdir('/')
  rmSync(tempDir, { recursive: true, force: true })
  rmSync(configDir, { recursive: true, force: true })
})

function makeContext(service: SessionChangesService | undefined): ToolUseContext {
  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: 'test-model',
      tools: [],
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(),
    readFileState: createFileStateCacheWithSizeLimit(10),
    getAppState: () => ({}) as ToolUseContext['getAppState'] extends () => infer R ? R : never,
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
    ...(service !== undefined ? { sessionChanges: service } : {}),
  }
}

const parentMessage = {
  uuid: randomUUID() as `${string}-${string}-${string}-${string}-${string}`,
} as Parameters<typeof FileWriteTool.call>[3]

describe('子代理归属', () => {
  test('createSubagentContext 共享 sessionChanges 引用（含嵌套）', async () => {
    const opened = await openSessionChanges({ sessionId: 'sub-shared', cwd: tempDir, configDir })
    if (!opened.available) throw new Error(opened.reason)
    const service = opened.service
    const parentContext = makeContext(service)

    const child = createSubagentContext(parentContext)
    expect(child.sessionChanges).toBe(parentContext.sessionChanges)
    const nested = createSubagentContext(child)
    expect(nested.sessionChanges).toBe(parentContext.sessionChanges)

    // 通过真实文件工具写入验证共享服务收到变化（子代理 context 的 service 生效）
    const filePath = join(tempDir, 'subagent-write.txt')
    child.readFileState.set(filePath, { content: '', timestamp: 1, offset: undefined, limit: undefined })
    await service.prepareExecution({ toolUseId: 'sub-t1', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 'sub-t1',
      before: { exists: false },
    })
    const ctx = { ...child, toolUseId: 'sub-t1' }
    await FileWriteTool.call({ file_path: filePath, content: 'from subagent\n' }, ctx, undefined, parentMessage)
    await service.finishCapture(token!, 'completed')
    await service.finishExecution('sub-t1', 'completed')

    const snap = service.readSnapshot()
    expect(snap.confirmedFileCount).toBe(1)
    expect(snap.files[0]?.changeKind).toBe('added')
    await service.dispose()
  })

  test('另一根会话保持隔离', async () => {
    const a = await openSessionChanges({ sessionId: 'root-a', cwd: tempDir, configDir })
    const b = await openSessionChanges({ sessionId: 'root-b', cwd: tempDir, configDir })
    if (!a.available || !b.available) throw new Error('open failed')

    const ctxA = makeContext(a.service)
    const childA = createSubagentContext(ctxA)
    const childB = createSubagentContext(makeContext(b.service))
    expect(childA.sessionChanges).not.toBe(childB.sessionChanges)

    // A 写文件：只反映在 A 的统计里
    const filePath = join(tempDir, 'iso-file.txt')
    ctxA.readFileState.set(filePath, { content: '', timestamp: 1, offset: undefined, limit: undefined })
    await a.service.prepareExecution({ toolUseId: 'iso-t', tracking: 'captured' })
    const token = a.service.beginCapture({ filePath, toolUseId: 'iso-t', before: { exists: false } })
    await FileWriteTool.call({ file_path: filePath, content: 'only A\n' }, ctxA, undefined, parentMessage)
    await a.service.finishCapture(token!, 'completed')
    await a.service.finishExecution('iso-t', 'completed')

    expect(a.service.readSnapshot().confirmedFileCount).toBe(1)
    expect(b.service.readSnapshot().confirmedFileCount).toBe(0)
    await a.service.dispose()
    await b.service.dispose()
  })
})
