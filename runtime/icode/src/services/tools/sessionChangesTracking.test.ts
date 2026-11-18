import { describe, expect, spyOn, test } from 'bun:test'
import { sessionChangesTracking } from './toolExecution.js'
import { FileReadTool } from '../../tools/FileReadTool/FileReadTool.js'
import { FileWriteTool } from '../../tools/FileWriteTool/FileWriteTool.js'
import { GrepTool } from '../../tools/GrepTool/GrepTool.js'
import { GlobTool } from '../../tools/GlobTool/GlobTool.js'
import { BashTool } from '../../tools/BashTool/BashTool.js'
import { TodoWriteTool } from '../../tools/TodoWriteTool/TodoWriteTool.js'

describe('会话变更执行分类', () => {
  test('内置搜索和读取不污染覆盖状态，Write 保留捕获', () => {
    expect(sessionChangesTracking(GrepTool, { pattern: 'needle' })).toBe('readOnly')
    expect(sessionChangesTracking(GlobTool, { pattern: '*.ts' })).toBe('readOnly')
    expect(sessionChangesTracking(FileReadTool, { file_path: '/tmp/read.txt' })).toBe('readOnly')
    expect(sessionChangesTracking(FileWriteTool, { file_path: '/tmp/new.txt', content: '' })).toBe('captured')
    expect(sessionChangesTracking(TodoWriteTool, { todos: [] })).toBe('readOnly')
  })

  test('外部只读声明、伪装内置名称和 Shell 都不授予完整追踪', () => {
    expect(sessionChangesTracking({ ...GrepTool, name: 'mcp__search', isMcp: true }, {})).toBe('untracked')
    expect(sessionChangesTracking({ ...GrepTool }, {})).toBe('untracked')
    expect(sessionChangesTracking({ ...FileWriteTool }, {})).toBe('untracked')
    expect(sessionChangesTracking(BashTool, { command: 'pwd' })).toBe('untracked')
  })

  test('内置只读判定异常时保守标记未追踪', () => {
    const check = spyOn(GrepTool, 'isReadOnly').mockImplementation(() => { throw new Error('classification failed') })
    try {
      expect(sessionChangesTracking(GrepTool, { pattern: 'needle' })).toBe('untracked')
    } finally {
      check.mockRestore()
    }
  })
})
