import { describe, expect, it } from 'bun:test'
import { randomUUID, type UUID } from 'crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  resetStateForTests,
  switchSession,
} from '../../bootstrap/state.js'
import type { SessionId } from '../../bootstrap/state.js'
import { getCommands } from '../../commands.js'
import type { LocalJSXCommandContext } from '../../commands.js'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import type { ToolUseContext } from '../../Tool.js'
import {
  getCurrentSessionTitle,
  resetProjectForTesting,
  saveCustomTitle,
} from '../../utils/sessionStorage.js'
import {
  resetSettingsCache,
  setSessionSettingsCache,
} from '../../utils/settings/settingsCache.js'

ensureBootstrapMacro()
process.env.LOOM_API_API_KEY ??= 'sk-ant-test-rename-command'

describe('/rename', () => {
  it('以 /rename <title> 注册为立即执行的本地命令', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'loom-rename-command-'))
    const rename = (await getCommands(cwd)).find(
      command => command.name === 'rename',
    )

    expect(rename).toMatchObject({
      type: 'local-jsx',
      name: 'rename',
      argumentHint: '<title>',
      immediate: true,
    })
  })

  it('去除首尾空白并把自定义标题持久化到当前 session', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'loom-rename-session-'))
    const sessionId = randomUUID() as SessionId

    resetStateForTests()
    resetProjectForTesting()
    switchSession(sessionId, projectDir)

    try {
      const command = (await getCommands(projectDir)).find(
        candidate => candidate.name === 'rename',
      )
      expect(command?.type).toBe('local-jsx')
      if (!command || command.type !== 'local-jsx') {
        throw new Error('/rename command is not local-jsx')
      }

      let completion:
        | { result: string | undefined; display: string | undefined }
        | undefined
      const implementation = await command.load()
      await implementation.call(
        (result, options) => {
          completion = { result, display: options?.display }
        },
        {
          getAppState: () => ({ replBridgeSessionId: undefined }),
        } as unknown as ToolUseContext & LocalJSXCommandContext,
        '  发布版本 2.1  ',
      )

      const transcriptPath = join(projectDir, `${sessionId}.jsonl`)
      expect(JSON.parse(readFileSync(transcriptPath, 'utf8'))).toEqual({
        type: 'custom-title',
        customTitle: '发布版本 2.1',
        sessionId,
      })
      expect(getCurrentSessionTitle(sessionId)).toBe('发布版本 2.1')
      expect(completion).toEqual({
        result: 'Session renamed to: 发布版本 2.1',
        display: 'system',
      })
    } finally {
      resetProjectForTesting()
      resetStateForTests()
      rmSync(projectDir, { recursive: true, force: true })
    }
  })

  it('标题为空时只显示用法且不创建 session 记录', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'loom-rename-empty-'))
    const sessionId = randomUUID() as SessionId

    resetStateForTests()
    resetProjectForTesting()
    switchSession(sessionId, projectDir)

    try {
      const command = (await getCommands(projectDir)).find(
        candidate => candidate.name === 'rename',
      )
      expect(command?.type).toBe('local-jsx')
      if (!command || command.type !== 'local-jsx') {
        throw new Error('/rename command is not local-jsx')
      }

      let completion:
        | { result: string | undefined; display: string | undefined }
        | undefined
      const implementation = await command.load()
      await implementation.call(
        (result, options) => {
          completion = { result, display: options?.display }
        },
        {
          getAppState: () => ({ replBridgeSessionId: undefined }),
        } as unknown as ToolUseContext & LocalJSXCommandContext,
        '   ',
      )

      expect(existsSync(join(projectDir, `${sessionId}.jsonl`))).toBe(false)
      expect(getCurrentSessionTitle(sessionId)).toBeUndefined()
      expect(completion).toEqual({
        result: 'Usage: /rename <title>',
        display: 'system',
      })
    } finally {
      resetProjectForTesting()
      resetStateForTests()
      rmSync(projectDir, { recursive: true, force: true })
    }
  })

  it('cleanupPeriodDays=0 时拒绝重命名且不创建 session 记录', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'loom-rename-disabled-'))
    const sessionId = randomUUID() as SessionId

    resetStateForTests()
    resetProjectForTesting()
    setSessionSettingsCache({
      settings: { cleanupPeriodDays: 0 },
      errors: [],
    })
    switchSession(sessionId, projectDir)

    try {
      const command = (await getCommands(projectDir)).find(
        candidate => candidate.name === 'rename',
      )
      expect(command?.type).toBe('local-jsx')
      if (!command || command.type !== 'local-jsx') {
        throw new Error('/rename command is not local-jsx')
      }

      let completion:
        | { result: string | undefined; display: string | undefined }
        | undefined
      const implementation = await command.load()
      await implementation.call(
        (result, options) => {
          completion = { result, display: options?.display }
        },
        {
          getAppState: () => ({ replBridgeSessionId: undefined }),
        } as unknown as ToolUseContext & LocalJSXCommandContext,
        '不应持久化',
      )

      expect(existsSync(join(projectDir, `${sessionId}.jsonl`))).toBe(false)
      expect(getCurrentSessionTitle(sessionId)).toBeUndefined()
      expect(completion).toEqual({
        result: 'Session persistence is disabled. Enable it to use /rename.',
        display: 'system',
      })
    } finally {
      resetSettingsCache()
      resetProjectForTesting()
      resetStateForTests()
      rmSync(projectDir, { recursive: true, force: true })
    }
  })

  it('sessionStorage 在持久化禁用时也不允许旁路写入自定义标题', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'loom-rename-storage-guard-'))
    const sessionId = randomUUID() as SessionId

    resetStateForTests()
    resetProjectForTesting()
    setSessionSettingsCache({
      settings: { cleanupPeriodDays: 0 },
      errors: [],
    })
    switchSession(sessionId, projectDir)

    try {
      await saveCustomTitle(
        sessionId as UUID,
        '不应持久化',
        join(projectDir, `${sessionId}.jsonl`),
      )

      expect(existsSync(join(projectDir, `${sessionId}.jsonl`))).toBe(false)
      expect(getCurrentSessionTitle(sessionId)).toBeUndefined()
    } finally {
      resetSettingsCache()
      resetProjectForTesting()
      resetStateForTests()
      rmSync(projectDir, { recursive: true, force: true })
    }
  })

  it('标题无法持久化时返回可见错误且不报告成功', async () => {
    const parentDir = mkdtempSync(join(tmpdir(), 'loom-rename-failure-'))
    const blockedProjectDir = join(parentDir, 'not-a-directory')
    const sessionId = randomUUID() as SessionId
    writeFileSync(blockedProjectDir, 'blocks transcript directory creation')

    resetStateForTests()
    resetProjectForTesting()
    switchSession(sessionId, blockedProjectDir)

    try {
      const command = (await getCommands(parentDir)).find(
        candidate => candidate.name === 'rename',
      )
      expect(command?.type).toBe('local-jsx')
      if (!command || command.type !== 'local-jsx') {
        throw new Error('/rename command is not local-jsx')
      }

      let completion:
        | { result: string | undefined; display: string | undefined }
        | undefined
      const implementation = await command.load()
      await expect(
        implementation.call(
          (result, options) => {
            completion = { result, display: options?.display }
          },
          {
            getAppState: () => ({ replBridgeSessionId: undefined }),
          } as unknown as ToolUseContext & LocalJSXCommandContext,
          '无法保存',
        ),
      ).resolves.toBeNull()

      expect(getCurrentSessionTitle(sessionId)).toBeUndefined()
      expect(completion).toEqual({
        result:
          'Failed to rename session. Check that the session directory is writable and has free disk space.',
        display: 'system',
      })
    } finally {
      resetProjectForTesting()
      resetStateForTests()
      rmSync(parentDir, { recursive: true, force: true })
    }
  })

  it('app-server 下指向客户端原生入口且不改内核 session', async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'loom-rename-daemon-'))
    const sessionId = randomUUID() as SessionId
    const originalAppServer = process.env.LOOM_APP_SERVER

    resetStateForTests()
    resetProjectForTesting()
    switchSession(sessionId, projectDir)
    process.env.LOOM_APP_SERVER = '1'

    try {
      const command = (await getCommands(projectDir)).find(
        candidate => candidate.name === 'rename',
      )
      expect(command?.type).toBe('local-jsx')
      if (!command || command.type !== 'local-jsx') {
        throw new Error('/rename command is not local-jsx')
      }

      let completion:
        | { result: string | undefined; display: string | undefined }
        | undefined
      const implementation = await command.load()
      await implementation.call(
        (result, options) => {
          completion = { result, display: options?.display }
        },
        {
          getAppState: () => ({ replBridgeSessionId: undefined }),
        } as unknown as ToolUseContext & LocalJSXCommandContext,
        '不应写入',
      )

      expect(existsSync(join(projectDir, `${sessionId}.jsonl`))).toBe(false)
      expect(getCurrentSessionTitle(sessionId)).toBeUndefined()
      expect(completion).toEqual({
        result: '当前客户端已有会话重命名入口，请在会话历史中操作。',
        display: 'system',
      })
    } finally {
      if (originalAppServer === undefined) delete process.env.LOOM_APP_SERVER
      else process.env.LOOM_APP_SERVER = originalAppServer
      resetProjectForTesting()
      resetStateForTests()
      rmSync(projectDir, { recursive: true, force: true })
    }
  })
})
