import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FileEditTool } from '../../tools/FileEditTool/FileEditTool.js'
import { FileWriteTool } from '../../tools/FileWriteTool/FileWriteTool.js'
import { NotebookEditTool } from '../../tools/NotebookEditTool/NotebookEditTool.js'
import { openSessionChanges } from './service.js'
import type { SessionChangesService } from './types.js'
import type { ToolUseContext } from '../../Tool.js'
import { createFileStateCacheWithSizeLimit } from '../../utils/fileStateCache.js'
import { randomUUID } from 'crypto'

/**
 * T3 工具集成反证（实施计划 §5）：真实工具（Edit / Write / NotebookEdit）写入边界
 * 接入 beginCapture / finishCapture。断言工具真实落盘后的净差异，不手工注入统计。
 */

let tempDir: string
let configDir: string

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'loom-sc-tool-'))
  configDir = mkdtempSync(join(tmpdir(), 'loom-sc-tool-config-'))
  process.chdir(tempDir)
})

afterAll(() => {
  process.chdir('/')
  rmSync(tempDir, { recursive: true, force: true })
  rmSync(configDir, { recursive: true, force: true })
})

/** 构造最小 ToolUseContext（对齐 forkedAgent 现有测试风格；setAppState 为 no-op）。 */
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

let service: SessionChangesService
let sessionSeq = 0

beforeEach(async () => {
  sessionSeq += 1
  const opened = await openSessionChanges({ sessionId: `tool-${sessionSeq}`, cwd: tempDir, configDir })
  if (!opened.available) throw new Error(opened.reason)
  service = opened.service
})

afterEach(async () => {
  await service.dispose()
})

describe('FileWriteTool 接入捕获', () => {
  test('Write 覆盖旧文件按修改计（不是新建）', async () => {
    const filePath = join(tempDir, 'overwrite.txt')
    writeFileSync(filePath, 'original\n')
    // 预置 readFileState（Write 要求先读）
    const ctx = makeContext(service)
    ctx.readFileState.set(filePath, { content: 'original\n', timestamp: 1, offset: undefined, limit: undefined })

    await service.prepareExecution({ toolUseId: 'tw1', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 'tw1',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    const result = await FileWriteTool.call(
      { file_path: filePath, content: 'replaced\n' },
      ctx,
      undefined,
      parentMessage,
    )
    expect((result.data as { error?: string }).error).toBeUndefined()
    await service.finishCapture(token!, 'completed')
    await service.finishExecution('tw1', 'completed')

    const snap = service.readSnapshot()
    expect(snap.confirmedFileCount).toBe(1)
    expect(snap.files[0]?.changeKind).toBe('modified')
    expect(snap.totals).toEqual({ additions: 1, deletions: 1 })
  })

  test('Write 新建文件计为 added', async () => {
    const filePath = join(tempDir, `fresh-${sessionSeq}.txt`)
    const ctx = makeContext(service)
    await service.prepareExecution({ toolUseId: 'tw2', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 'tw2',
      before: { exists: false },
    })
    await FileWriteTool.call(
      { file_path: filePath, content: 'new file\n' },
      ctx,
      undefined,
      parentMessage,
    )
    await service.finishCapture(token!, 'completed')
    await service.finishExecution('tw2', 'completed')
    const snap = service.readSnapshot()
    expect(snap.confirmedFileCount).toBe(1)
    expect(snap.files[0]?.changeKind).toBe('added')
  })
})

describe('FileEditTool 接入捕获', () => {
  test('Edit 多次修改同一文件只算一个，行数为最终净差异', async () => {
    const filePath = join(tempDir, 'edit-me.txt')
    writeFileSync(filePath, 'alpha\nbeta\n')
    const ctx = makeContext(service)
    ctx.readFileState.set(filePath, { content: 'alpha\nbeta\n', timestamp: 1, offset: undefined, limit: undefined })

    for (let i = 0; i < 2; i++) {
      const currentContent = readFileSync(filePath, 'utf-8')
      const next = i === 0 ? 'alpha\nBETA\n' : 'gamma\nBETA\n'
      await service.prepareExecution({ toolUseId: `te${i}`, tracking: 'captured' })
      const token = service.beginCapture({
        filePath,
        toolUseId: `te${i}`,
        before: { exists: true, bytes: new Uint8Array(Buffer.from(currentContent)) },
      })
      await FileEditTool.call(
        {
          file_path: filePath,
          old_string: i === 0 ? 'beta' : 'alpha',
          new_string: i === 0 ? 'BETA' : 'gamma',
          replace_all: false,
        },
        ctx,
        undefined,
        parentMessage,
      )
      await service.finishCapture(token!, 'completed')
      await service.finishExecution(`te${i}`, 'completed')
      ctx.readFileState.set(filePath, { content: next, timestamp: Date.now(), offset: undefined, limit: undefined })
    }

    const snap = service.readSnapshot()
    expect(snap.confirmedFileCount).toBe(1)
    // alpha\nbeta\n → gamma\nBETA\n = 修改两行
    expect(snap.totals).toEqual({ additions: 2, deletions: 2 })
  })

  test('Edit 校验失败（文件被外部修改）不触发统计', async () => {
    const filePath = join(tempDir, `stale-${sessionSeq}.txt`)
    writeFileSync(filePath, 'v1\n')
    const ctx = makeContext(service)
    // 模拟外部修改：readFileState 记录 'v1\n'，磁盘已被外部改成 'external\n' 且 mtime 更新
    // （全量读 + 内容相同不算 stale 的内核容错要求内容也变）
    ctx.readFileState.set(filePath, { content: 'v1\n', timestamp: 1, offset: undefined, limit: undefined })
    writeFileSync(filePath, 'external\n')
    utimesSync(filePath, new Date(), new Date(Date.now() + 10_000))

    await service.prepareExecution({ toolUseId: 'te-stale', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 'te-stale',
      before: { exists: true, bytes: new Uint8Array(Buffer.from('external\n')) },
    })
    const result = await FileEditTool.call(
      { file_path: filePath, old_string: 'external', new_string: 'v2', replace_all: false },
      ctx,
      undefined,
      parentMessage,
    ).catch((err: Error) => err)
    // 工具抛错（stale write：磁盘内容 'external\n' ≠ readFileState 的 'v1\n'）→
    // 捕获按失败收尾；磁盘内容与捕获基线一致（工具没写入）→ 不计数
    expect(result instanceof Error).toBe(true)
    await service.finishCapture(token!, 'failed')
    await service.finishExecution('te-stale', 'failed')
    const snap = service.readSnapshot()
    expect(snap.confirmedFileCount).toBe(0)
  })
})

describe('NotebookEditTool 接入捕获（按 JSON 文件内容比较）', () => {
  test('NotebookEdit 修改 cell 计入文件净差异', async () => {
    const filePath = join(tempDir, `nb-${sessionSeq}.ipynb`)
    const notebook = {
      cells: [{ cell_type: 'code', id: 'cell-0', source: 'print(1)', metadata: {}, execution_count: null, outputs: [] }],
      metadata: { language_info: { name: 'python' } },
      nbformat: 4,
      nbformat_minor: 5,
    }
    writeFileSync(filePath, JSON.stringify(notebook, null, 1))
    const ctx = makeContext(service)
    ctx.readFileState.set(filePath, { content: JSON.stringify(notebook, null, 1), timestamp: 1, offset: undefined, limit: undefined })

    await service.prepareExecution({ toolUseId: 'tn1', tracking: 'captured' })
    const token = service.beginCapture({
      filePath,
      toolUseId: 'tn1',
      before: { exists: true, bytes: new Uint8Array(readFileSync(filePath)) },
    })
    const result = await NotebookEditTool.call(
      {
        notebook_path: filePath,
        new_source: 'print(2)',
        cell_id: 'cell-0',
        cell_type: undefined,
        edit_mode: 'replace',
      },
      ctx,
      undefined,
      parentMessage,
    )
    expect((result.data as { error?: string }).error).toBe('')
    await service.finishCapture(token!, 'completed')
    await service.finishExecution('tn1', 'completed')

    const snap = service.readSnapshot()
    expect(snap.confirmedFileCount).toBe(1)
    expect(snap.files[0]?.changeKind).toBe('modified')
  })
})

describe('未启用（sessionChanges undefined）零影响', () => {
  test('legacy / CLI 路径：service 为 undefined 时工具照常工作', async () => {
    const filePath = join(tempDir, 'legacy.txt')
    writeFileSync(filePath, 'before\n')
    const ctx = makeContext(undefined)
    ctx.readFileState.set(filePath, { content: 'before\n', timestamp: 1, offset: undefined, limit: undefined })
    const result = await FileWriteTool.call(
      { file_path: filePath, content: 'after\n' },
      ctx,
      undefined,
      parentMessage,
    )
    expect((result.data as { error?: string }).error).toBeUndefined()
    expect(readFileSync(filePath, 'utf-8')).toBe('after\n')
  })
})
