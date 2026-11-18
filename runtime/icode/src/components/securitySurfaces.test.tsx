import { describe, expect, it } from 'bun:test'
import { renderToString } from 'ink'
import React from 'react'
import { LOOM_PRODUCT_NAME } from '../constants/product.js'
import { TerminalSizeContext } from '../ink/components/TerminalSizeContext.js'
import { BypassPermissionsModeDialog } from './BypassPermissionsModeDialog.js'
import { AssistantTextMessage } from './messages/AssistantTextMessage.js'
import { PluginTrustWarning } from '../commands/plugin/PluginTrustWarning.js'
import { getAssistantMessageFromError } from '../services/api/errors.js'

function renderAtTerminalSize(node: React.ReactNode): string {
  return renderToString(
    <TerminalSizeContext.Provider value={{ columns: 120, rows: 40 }}>
      {node}
    </TerminalSizeContext.Provider>,
    { columns: 120 },
  )
}

describe('启动安全界面', () => {
  it('Bypass 权限警告保留风险说明，但不再展示 Claude 安全文档', () => {
    const output = renderAtTerminalSize(
      <BypassPermissionsModeDialog onAccept={() => {}} />,
    )

    expect(output).toContain(
      `${LOOM_PRODUCT_NAME} will not ask for your approval before running potentially dangerous commands`,
    )
    expect(output).toContain('Yes, I accept')
    expect(output).not.toContain('claude.com')
  })
})

describe('供应商无关的用户提示', () => {
  it('余额不足错误保留处置建议，不引导用户向其他供应商充值', () => {
    const savedApiKey = process.env.LOOM_API_API_KEY
    process.env.LOOM_API_API_KEY = 'test-provider-neutral-key'
    let message: ReturnType<typeof getAssistantMessageFromError>
    try {
      message = getAssistantMessageFromError(new Error('Your credit balance is too low'), 'test-model')
    } finally {
      if (savedApiKey === undefined) delete process.env.LOOM_API_API_KEY
      else process.env.LOOM_API_API_KEY = savedApiKey
    }
    expect(message.error).toBe('billing_error')
    const block = message.message.content[0]!
    if (block.type !== 'text') throw new Error('Expected a text error')
    const output = renderAtTerminalSize(
      <AssistantTextMessage param={block} addMargin={false} shouldShowDot={false} verbose={false} />,
    )
    expect(output).toContain('Credit balance too low')
    expect(output).not.toMatch(/anthropic|claude|https?:\/\//i)
    expect(output).toContain('administrator')
  })

  it('插件信任提示保留风险说明，不把插件责任归属到 Anthropic', () => {
    const output = renderAtTerminalSize(<PluginTrustWarning />)
    expect(output).toContain('trust a plugin')
    expect(output).toContain('MCP servers')
    expect(output).not.toMatch(/anthropic|claude/i)
    expect(output).toContain('may change')
  })
})
