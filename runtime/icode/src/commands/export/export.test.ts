import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import {
  resetStateForTests,
  setCwdState,
  setOriginalCwd,
  switchSession,
} from '../../bootstrap/state.js'
import type { SessionId } from '../../bootstrap/state.js'
import { getCommands } from '../../commands.js'
import { clearSessionDate, logEvent, flushSessionLog } from '../../sessionLogger.js'
import type { ToolUseContext } from '../../Tool.js'
import {
  resetProjectForTesting,
  saveCustomTitle,
} from '../../utils/sessionStorage.js'

ensureBootstrapMacro()
process.env.LOOM_API_API_KEY ??= 'sk-ant-test-export-command'

function makeExportContext(messages: unknown[] = []): ToolUseContext {
  return {
    messages,
    options: {
      tools: [],
    },
  } as unknown as ToolUseContext
}

describe('/export raw in TUI kernel', () => {
  it('/export raw 导出当前会话的原始 .jsonl 日志（带脱敏、按日期与轮转顺序拼接），而非写成 raw.txt', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'loom-export-raw-'))
    const configDir = join(tmpRoot, 'config')
    const workDir = join(tmpRoot, 'workspace')
    const projectDir = join(tmpRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    const prevConfigDir = process.env.LOOM_CONFIG_DIR
    const prevLoomSessionId = process.env.LOOM_SESSION_ID
    const hostSessionId = `sess-${randomUUID()}`
    const transcriptSessionId = randomUUID() as SessionId

    process.env.LOOM_CONFIG_DIR = configDir
    process.env.LOOM_SESSION_ID = hostSessionId
    clearSessionDate(hostSessionId)
    resetStateForTests()
    resetProjectForTesting()
    setOriginalCwd(workDir)
    setCwdState(workDir)
    switchSession(transcriptSessionId, projectDir)

    try {
      await saveCustomTitle(
        transcriptSessionId,
        '修复串口超时',
        join(projectDir, `${transcriptSessionId}.jsonl`),
      )

      // 准备跨日期分区 + 同日轮转 .jsonl.1 + 撕裂半行 + 待擦除凭证
      const oldDir = join(configDir, 'logs', 'sessions', '2026-08-05')
      const todayStr = new Date().toISOString().slice(0, 10)
      const curDir = join(configDir, 'logs', 'sessions', todayStr)
      mkdirSync(oldDir, { recursive: true })
      mkdirSync(curDir, { recursive: true })

      writeFileSync(
        join(oldDir, `${hostSessionId}.jsonl`),
        JSON.stringify({ ts: 1, type: 'cli_lifecycle', sessionId: hostSessionId, phase: 'spawn' }) + '\n',
      )
      writeFileSync(
        join(curDir, `${hostSessionId}.jsonl.1`),
        JSON.stringify({
          ts: 2,
          type: 'network_detail',
          sessionId: hostSessionId,
          request: { bodyPreview: 'Authorization: Bearer sk-ant-secret-token-1234567890' },
        }) + '\n',
      )
      writeFileSync(
        join(curDir, `${hostSessionId}.jsonl`),
        '{"ts":3,"type":"cli_ev\n',
      )

      // 再经内存队列追加一条，验证导出前会自动 flushSessionLog
      void logEvent({
        ts: 4,
        type: 'cli_lifecycle',
        sessionId: hostSessionId,
        phase: 'ready',
      })

      const command = (await getCommands(workDir)).find(c => c.name === 'export')
      expect(command?.type).toBe('local-jsx')
      if (!command || command.type !== 'local-jsx') {
        throw new Error('/export command is not local-jsx')
      }

      let doneMsg: string | undefined
      const impl = await command.load()
      const node = await impl.call(
        msg => {
          doneMsg = msg
        },
        makeExportContext(),
        ' RAW ',
      )

      expect(node).toBeNull()
      // 绝不能再把 "RAW" 当成文件名写出 raw.txt
      expect(existsSync(join(workDir, 'raw.txt'))).toBe(false)
      expect(existsSync(join(workDir, 'RAW.txt'))).toBe(false)

      const files = readdirSync(workDir)
      expect(files.length).toBe(1)
      const exportedFile = files[0]!
      expect(exportedFile).toMatch(/^loom-raw-修复串口超时-\d{8}-\d{6}\.jsonl$/)
      expect(doneMsg).toContain(`已导出原始日志（4 行）到 ${join(workDir, exportedFile)}`)

      const exportedLines = readFileSync(join(workDir, exportedFile), 'utf8')
        .trimEnd()
        .split('\n')
      expect(exportedLines).toHaveLength(4)
      expect(JSON.parse(exportedLines[0]!).ts).toBe(1)
      expect(exportedLines[1]!.startsWith('{"ts":2,"type":"network_detail"')).toBe(true)
      expect(exportedLines[1]).not.toContain('sk-ant-secret-token-1234567890')
      // 撕裂的半行必须原样保留，不能被丢弃
      expect(exportedLines[2]).toBe('{"ts":3,"type":"cli_ev')
      expect(JSON.parse(exportedLines[3]!).ts).toBe(4)
    } finally {
      await flushSessionLog()
      clearSessionDate(hostSessionId)
      if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevConfigDir
      if (prevLoomSessionId === undefined) delete process.env.LOOM_SESSION_ID
      else process.env.LOOM_SESSION_ID = prevLoomSessionId
      resetProjectForTesting()
      resetStateForTests()
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('伪会话桶（_loom_cli）不跨天串读旧日期分区', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'loom-export-raw-bucket-'))
    const configDir = join(tmpRoot, 'config')
    const workDir = join(tmpRoot, 'workspace')
    const projectDir = join(tmpRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    const prevConfigDir = process.env.LOOM_CONFIG_DIR
    const prevLoomSessionId = process.env.LOOM_SESSION_ID
    const transcriptSessionId = randomUUID() as SessionId

    process.env.LOOM_CONFIG_DIR = configDir
    process.env.LOOM_SESSION_ID = '_loom_cli'
    clearSessionDate('_loom_cli')
    resetStateForTests()
    resetProjectForTesting()
    setOriginalCwd(workDir)
    setCwdState(workDir)
    switchSession(transcriptSessionId, projectDir)

    try {
      const oldDir = join(configDir, 'logs', 'sessions', '2026-08-01')
      const todayStr = new Date().toISOString().slice(0, 10)
      const curDir = join(configDir, 'logs', 'sessions', todayStr)
      mkdirSync(oldDir, { recursive: true })
      mkdirSync(curDir, { recursive: true })

      writeFileSync(
        join(oldDir, '_loom_cli.jsonl'),
        JSON.stringify({ ts: 10, type: 'cli_lifecycle', sessionId: '_loom_cli', phase: 'spawn' }) + '\n',
      )
      writeFileSync(
        join(curDir, '_loom_cli.jsonl'),
        JSON.stringify({ ts: 20, type: 'cli_lifecycle', sessionId: '_loom_cli', phase: 'ready' }) + '\n',
      )

      const command = (await getCommands(workDir)).find(c => c.name === 'export')!
      const impl = await command.load()
      let doneMsg: string | undefined
      await impl.call(
        msg => {
          doneMsg = msg
        },
        makeExportContext(),
        'raw',
      )

      const files = readdirSync(workDir)
      expect(files).toHaveLength(1)
      expect(doneMsg).toContain('已导出原始日志（1 行）')
      const lines = readFileSync(join(workDir, files[0]!), 'utf8').trimEnd().split('\n')
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0]!).ts).toBe(20)
    } finally {
      clearSessionDate('_loom_cli')
      if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevConfigDir
      if (prevLoomSessionId === undefined) delete process.env.LOOM_SESSION_ID
      else process.env.LOOM_SESSION_ID = prevLoomSessionId
      resetProjectForTesting()
      resetStateForTests()
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('无落盘日志时不写空文件并返回与 GUI 宿主一致的提示', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'loom-export-raw-empty-'))
    const configDir = join(tmpRoot, 'config')
    const workDir = join(tmpRoot, 'workspace')
    const projectDir = join(tmpRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    const prevConfigDir = process.env.LOOM_CONFIG_DIR
    const prevLoomSessionId = process.env.LOOM_SESSION_ID
    const hostSessionId = `empty-${randomUUID()}`

    process.env.LOOM_CONFIG_DIR = configDir
    process.env.LOOM_SESSION_ID = hostSessionId
    clearSessionDate(hostSessionId)
    resetStateForTests()
    resetProjectForTesting()
    setOriginalCwd(workDir)
    setCwdState(workDir)
    switchSession(randomUUID() as SessionId, projectDir)

    try {
      const command = (await getCommands(workDir)).find(c => c.name === 'export')!
      const impl = await command.load()
      let doneMsg: string | undefined
      await impl.call(
        msg => {
          doneMsg = msg
        },
        makeExportContext(),
        'raw',
      )

      expect(readdirSync(workDir)).toEqual([])
      expect(doneMsg).toBe('本会话没有落盘日志（可能未开启采集，或日志已被清理）')
    } finally {
      clearSessionDate(hostSessionId)
      if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevConfigDir
      if (prevLoomSessionId === undefined) delete process.env.LOOM_SESSION_ID
      else process.env.LOOM_SESSION_ID = prevLoomSessionId
      resetProjectForTesting()
      resetStateForTests()
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('普通文件名参数（如 /export notes）仍按原行为导出会话文本 .txt', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'loom-export-txt-'))
    const workDir = join(tmpRoot, 'workspace')
    mkdirSync(workDir, { recursive: true })
    resetStateForTests()
    setOriginalCwd(workDir)
    setCwdState(workDir)

    try {
      const command = (await getCommands(workDir)).find(c => c.name === 'export')!
      const impl = await command.load()
      let doneMsg: string | undefined
      await impl.call(
        msg => {
          doneMsg = msg
        },
        makeExportContext(),
        'notes',
      )

      expect(existsSync(join(workDir, 'notes.txt'))).toBe(true)
      expect(doneMsg).toBe(`Conversation exported to: ${join(workDir, 'notes.txt')}`)
    } finally {
      resetStateForTests()
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('仅设置 ICODE_SESSION_ID 时仍能与 tunnelLog 同源解析日志分区并剥离 CRLF', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'loom-export-raw-icode-sid-'))
    const configDir = join(tmpRoot, 'config')
    const workDir = join(tmpRoot, 'workspace')
    const projectDir = join(tmpRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    mkdirSync(workDir, { recursive: true })
    mkdirSync(projectDir, { recursive: true })

    const prevConfigDir = process.env.LOOM_CONFIG_DIR
    const prevLoomSessionId = process.env.LOOM_SESSION_ID
    const prevIcodeSessionId = process.env.ICODE_SESSION_ID
    const icodeSessionId = `icode-${randomUUID()}`

    process.env.LOOM_CONFIG_DIR = configDir
    delete process.env.LOOM_SESSION_ID
    process.env.ICODE_SESSION_ID = icodeSessionId
    clearSessionDate(icodeSessionId)
    resetStateForTests()
    resetProjectForTesting()
    setOriginalCwd(workDir)
    setCwdState(workDir)
    switchSession(randomUUID() as SessionId, projectDir)

    try {
      const todayStr = new Date().toISOString().slice(0, 10)
      const curDir = join(configDir, 'logs', 'sessions', todayStr)
      mkdirSync(curDir, { recursive: true })
      writeFileSync(
        join(curDir, `${icodeSessionId}.jsonl`),
        '{"ts":1,"type":"cli_event"}\r\n{"ts":2,"type":"cli_event"}\r\n',
      )

      const command = (await getCommands(workDir)).find(c => c.name === 'export')!
      const impl = await command.load()
      let doneMsg: string | undefined
      await impl.call(
        msg => {
          doneMsg = msg
        },
        makeExportContext(),
        'raw',
      )

      const files = readdirSync(workDir)
      expect(files).toHaveLength(1)
      expect(doneMsg).toContain('已导出原始日志（2 行）')
      const rawText = readFileSync(join(workDir, files[0]!), 'utf8')
      expect(rawText).toBe('{"ts":1,"type":"cli_event"}\n{"ts":2,"type":"cli_event"}\n')
    } finally {
      clearSessionDate(icodeSessionId)
      if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevConfigDir
      if (prevLoomSessionId === undefined) delete process.env.LOOM_SESSION_ID
      else process.env.LOOM_SESSION_ID = prevLoomSessionId
      if (prevIcodeSessionId === undefined) delete process.env.ICODE_SESSION_ID
      else process.env.ICODE_SESSION_ID = prevIcodeSessionId
      resetProjectForTesting()
      resetStateForTests()
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('目标目录不可写时返回「导出失败：...」而不抛未捕获异常', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'loom-export-raw-err-'))
    const configDir = join(tmpRoot, 'config')
    const blockedWorkDir = join(tmpRoot, 'not-a-dir')
    const projectDir = join(tmpRoot, 'project')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(blockedWorkDir, 'file-blocking-dir')
    mkdirSync(projectDir, { recursive: true })

    const prevConfigDir = process.env.LOOM_CONFIG_DIR
    const prevLoomSessionId = process.env.LOOM_SESSION_ID
    const hostSessionId = `err-${randomUUID()}`

    process.env.LOOM_CONFIG_DIR = configDir
    process.env.LOOM_SESSION_ID = hostSessionId
    clearSessionDate(hostSessionId)
    resetStateForTests()
    resetProjectForTesting()
    setOriginalCwd(blockedWorkDir)
    setCwdState(blockedWorkDir)
    switchSession(randomUUID() as SessionId, projectDir)

    try {
      const todayStr = new Date().toISOString().slice(0, 10)
      const curDir = join(configDir, 'logs', 'sessions', todayStr)
      mkdirSync(curDir, { recursive: true })
      writeFileSync(join(curDir, `${hostSessionId}.jsonl`), '{"ts":1,"type":"cli_event"}\n')

      const command = (await getCommands(tmpRoot)).find(c => c.name === 'export')!
      const impl = await command.load()
      let doneMsg: string | undefined
      await impl.call(
        msg => {
          doneMsg = msg
        },
        makeExportContext(),
        'raw',
      )

      expect(doneMsg).toMatch(/^导出失败：/)
    } finally {
      clearSessionDate(hostSessionId)
      if (prevConfigDir === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = prevConfigDir
      if (prevLoomSessionId === undefined) delete process.env.LOOM_SESSION_ID
      else process.env.LOOM_SESSION_ID = prevLoomSessionId
      resetProjectForTesting()
      resetStateForTests()
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
