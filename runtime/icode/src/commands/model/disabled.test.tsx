import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { APIError } from '@anthropic-ai/sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import React from 'react'
import { renderToString } from 'ink'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import { findCommand, getCommands } from '../../commands.js'
import { PromptInputHelpMenu } from '../../components/PromptInput/PromptInputHelpMenu.js'
import { AssistantTextMessage } from '../../components/messages/AssistantTextMessage.js'
import { DEFAULT_BINDINGS } from '../../keybindings/defaultBindings.js'
import { parseBindings } from '../../keybindings/parser.js'
import { resolveKey } from '../../keybindings/resolver.js'
import type { Key } from '../../ink.js'
import { TerminalSizeContext } from '../../ink/components/TerminalSizeContext.js'
import { CUSTOM_OFF_SWITCH_MESSAGE, getAssistantMessageFromError } from '../../services/api/errors.js'
import * as rateLimitMocking from '../../services/rateLimitMocking.js'
import * as modelSettings from '../../utils/model/model.js'
import * as contextAccess from '../../utils/model/check1mAccess.js'
import { getUpgradeMessage } from '../../utils/model/contextWindowUpgradeCheck.js'
import { processSlashCommand } from '../../utils/processUserInput/processSlashCommand.js'
import { generateCommandSuggestions } from '../../utils/suggestions/commandSuggestions.js'

ensureBootstrapMacro()
const cwd = mkdtempSync(join(tmpdir(), 'loom-model-disabled-'))
const savedApiKey = process.env.LOOM_API_API_KEY
beforeAll(() => { process.env.LOOM_API_API_KEY = 'test-disabled-model-command' })
afterAll(() => {
  if (savedApiKey === undefined) delete process.env.LOOM_API_API_KEY
  else process.env.LOOM_API_API_KEY = savedApiKey
  rmSync(cwd, { recursive: true, force: true })
})

describe('禁用旧的本地模型选择入口', () => {
  it('命令池不再提供 /model，保留 /ade 和普通命令', async () => {
    const commands = await getCommands(cwd)
    expect(findCommand('model', commands)).toBeUndefined()
    expect(findCommand('ade', commands)).toBeDefined()
    expect(findCommand('help', commands)).toBeDefined()
    expect(generateCommandSuggestions('/model', commands).map(item => item.displayText)).not.toContain('/model')
  })

  it.each(['/model', '/model sonnet', '/model default'])('%s 不打开选择器、不改状态、不发模型请求', async input => {
    const commands = await getCommands(cwd)
    const unexpected = () => { throw new Error('Disabled model command executed') }
    const result = await processSlashCommand(input, [], [], [], {
      options: { commands },
      getAppState: unexpected,
      setAppState: unexpected,
    } as never, unexpected)

    expect(result.shouldQuery).toBe(false)
    expect(result.resultText).toBe('Unknown skill: model')
  })

  it('默认 Alt+P 不再打开旧模型菜单', () => {
    const result = resolveKey('p', { meta: true, ctrl: false, shift: false, super: false } as Key, ['Chat'], parseBindings(DEFAULT_BINDINGS))
    expect(result).toEqual({ type: 'none' })
  })

  it('输入区帮助不再提示旧模型切换快捷键', () => {
    const output = renderToString(<PromptInputHelpMenu />, { columns: 160 })
    expect(output).toContain('to paste images')
    expect(output).not.toContain('to switch model')
  })

  it.each([
    ['model 404', new APIError(404, { message: 'model not found' }, undefined, new Headers()), false],
    ['Bedrock model ID', new Error("You don't have access to the model with the specified model ID."), true],
    ['long context 429', new APIError(429, { message: 'Extra usage is required for long context' }, undefined, new Headers()), false],
    ['capacity off switch', new Error(CUSTOM_OFF_SWITCH_MESSAGE), false],
  ] as const)('%s 的交互恢复提示使用仍可用的启动参数', (_name, error, bedrock) => {
    const wasInteractive = getIsInteractive()
    const savedBedrock = process.env.LOOM_USE_BEDROCK
    const rateLimits = spyOn(rateLimitMocking, 'shouldProcessRateLimits').mockReturnValue(true)
    try {
      setIsInteractive(true)
      process.env.LOOM_USE_BEDROCK = bedrock ? '1' : '0'
      const message = getAssistantMessageFromError(error, 'missing-model')
      const text = message.message.content.find(block => block.type === 'text')
      if (text?.type !== 'text') throw new Error('Expected a readable API error')
      expect(text.text).not.toContain('/model')
      expect(text.text).toContain('--model')
      expect(text.text.toLowerCase()).toContain('restart')
    } finally {
      setIsInteractive(wasInteractive)
      if (savedBedrock === undefined) delete process.env.LOOM_USE_BEDROCK
      else process.env.LOOM_USE_BEDROCK = savedBedrock
      rateLimits.mockRestore()
    }
  })

  it('历史容量错误的终端渲染不再指向已禁用命令', () => {
    const output = renderToString(
      <TerminalSizeContext.Provider value={{ columns: 160, rows: 40 }}>
        <AssistantTextMessage
          param={{ type: 'text', text: CUSTOM_OFF_SWITCH_MESSAGE }}
          addMargin={false} verbose={false} shouldShowDot={false}
        />
      </TerminalSizeContext.Provider>,
      { columns: 160 },
    )
    expect(output).not.toContain('/model')
    expect(output).toContain('--model')
    expect(output).toContain('restart')
  })

  it('上下文升级提示使用启动参数，保留目标模型别名', () => {
    const setting = spyOn(modelSettings, 'getUserSpecifiedModelSetting').mockReturnValue('sonnet')
    const access = spyOn(contextAccess, 'checkSonnet1mAccess').mockReturnValue(true)
    try {
      expect(getUpgradeMessage('warning')).toBe('Restart with --model "sonnet[1m]"')
    } finally {
      setting.mockRestore()
      access.mockRestore()
    }
  })
})
