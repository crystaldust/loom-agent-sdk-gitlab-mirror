import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { bootstrapDaemonRuntime } from '../../cli/appServerTurnRunner.js'
import { findCommand, getCommands } from '../../commands.js'
import { getEffortNotificationText } from '../../components/EffortIndicator.js'
import { processSlashCommand } from '../../utils/processUserInput/processSlashCommand.js'
import * as settings from '../../utils/settings/settings.js'
import { initializeShellCapabilities } from '../../utils/shell/shellCapabilities.js'
import { generateCommandSuggestions } from '../../utils/suggestions/commandSuggestions.js'

ensureBootstrapMacro()
const cwd = mkdtempSync(join(tmpdir(), 'loom-effort-disabled-'))
const savedApiKey = process.env.LOOM_API_API_KEY
beforeAll(() => { process.env.LOOM_API_API_KEY = 'test-disabled-effort-command' })
afterAll(() => {
  if (savedApiKey === undefined) delete process.env.LOOM_API_API_KEY
  else process.env.LOOM_API_API_KEY = savedApiKey
  rmSync(cwd, { recursive: true, force: true })
})

describe('暂时禁用 /effort', () => {
  it('CLI 命令池和补全不提供 /effort，普通命令仍可用', async () => {
    const commands = await getCommands(cwd)
    expect(findCommand('effort', commands)).toBeUndefined()
    expect(findCommand('help', commands)).toBeDefined()
    expect(generateCommandSuggestions('/effort', commands).map(item => item.displayText)).not.toContain('/effort')
  })

  it('GUI 共用的 daemon 命令池不提供 /effort', async () => {
    // 其他测试会重置 shell 状态；daemon 的 init 缓存不随测试重置。
    await initializeShellCapabilities()
    const runtime = await bootstrapDaemonRuntime(cwd)
    expect(findCommand('effort', runtime.commands)).toBeUndefined()
    expect(findCommand('help', runtime.commands)).toBeDefined()
  })

  for (const daemon of [false, true]) {
    it.each(['', 'low', 'medium', 'high', 'max', 'auto', 'current', 'help'])(
      `${daemon ? 'GUI' : 'CLI'} 手动输入 /effort %s 不执行、不改配置、不请求模型`,
      async args => {
        const savedDaemon = process.env.LOOM_APP_SERVER
        process.env.LOOM_APP_SERVER = daemon ? '1' : '0'
        const unexpected = () => { throw new Error('Disabled effort command executed') }
        const writeSettings = spyOn(settings, 'updateSettingsForSource').mockImplementation(unexpected)
        try {
          const commands = await getCommands(cwd)
          const result = await processSlashCommand(`/effort ${args}`.trim(), [], [], [], {
            options: { commands, isNonInteractiveSession: daemon },
            getAppState: unexpected,
            setAppState: unexpected,
          } as never, unexpected)

          expect(result.shouldQuery).toBe(false)
          expect(result.resultText).toStartWith('Unknown skill: effort')
          expect(JSON.stringify(result.messages)).not.toContain('Opus')
          expect(writeSettings).not.toHaveBeenCalled()
        } finally {
          writeSettings.mockRestore()
          if (savedDaemon === undefined) delete process.env.LOOM_APP_SERVER
          else process.env.LOOM_APP_SERVER = savedDaemon
        }
      },
    )
  }

  it('effort 状态提示保留当前级别，不再推荐已禁用的命令', () => {
    const text = getEffortNotificationText('high', 'claude-opus-4-6')
    expect(text).toContain('high')
    expect(text).not.toContain('/effort')
  })
})
