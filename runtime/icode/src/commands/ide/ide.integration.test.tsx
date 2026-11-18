import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { renderToString } from 'ink'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import React from 'react'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import { getOriginalCwd } from '../../bootstrap/state.js'
import { TerminalSizeContext } from '../../ink/components/TerminalSizeContext.js'
import { AppStoreContext, type AppState } from '../../state/AppState.js'
import { createStore } from '../../state/store.js'
import * as config from '../../utils/config.js'
import * as exec from '../../utils/execFileNoThrow.js'
import * as ide from '../../utils/ide.js'
import * as platform from '../../utils/platform.js'
import * as sleep from '../../utils/sleep.js'
import * as mcp from '../../services/mcp/client.js'
import * as selects from '../../components/CustomSelect/index.js'
import { call } from './ide.js'

const bridge: ide.DetectedIDEInfo = {
  name: 'VS Code',
  port: 12345,
  workspaceFolders: ['/workspace'],
  url: 'ws://127.0.0.1:12345',
  isValid: true,
  authToken: 'test-bridge-token',
  ideRunningInWindows: false,
}

const cleanConfig = config.getGlobalConfig()
const spies: Array<{ mockRestore(): void }> = []
const originalMacro = (globalThis as any).MACRO
const originalUserType = process.env.USER_TYPE
const originalSkipInstall = process.env.LOOM_IDE_SKIP_AUTO_INSTALL

beforeEach(() => {
  delete process.env.USER_TYPE
  delete process.env.LOOM_IDE_SKIP_AUTO_INSTALL
  ;(globalThis as any).MACRO = { ...originalMacro, VERSION: '1.0.0' }
  spies.push(
    spyOn(config, 'getGlobalConfig').mockReturnValue({
      ...cleanConfig,
      autoInstallIdeExtension: true,
      autoConnectIde: false,
      hasIdeAutoConnectDialogBeenShown: true,
    }),
    spyOn(config, 'saveGlobalConfig').mockImplementation(() => {}),
    spyOn(ide, 'isSupportedTerminal').mockReturnValue(false),
    spyOn(ide, 'isSupportedJetBrainsTerminal').mockReturnValue(false),
  )
})

afterEach(() => {
  for (const spy of spies.splice(0).reverse()) spy.mockRestore()
  if (originalMacro === undefined) delete (globalThis as any).MACRO
  else (globalThis as any).MACRO = originalMacro
  if (originalUserType === undefined) delete process.env.USER_TYPE
  else process.env.USER_TYPE = originalUserType
  if (originalSkipInstall === undefined) delete process.env.LOOM_IDE_SKIP_AUTO_INSTALL
  else process.env.LOOM_IDE_SKIP_AUTO_INSTALL = originalSkipInstall
})

function renderCommand(node: React.ReactNode, store = createStore({ mcp: { clients: [], tools: [], commands: [] } } as AppState)): string {
  return renderToString(
    <TerminalSizeContext.Provider value={{ columns: 150, rows: 40 }}>
      <AppStoreContext.Provider value={store}>{node}</AppStoreContext.Provider>
    </TerminalSizeContext.Provider>,
    { columns: 150 },
  )
}

function commandContext(onInstallIDEExtension = mock(() => {})) {
  return {
    options: { dynamicMcpConfig: {} },
    onInstallIDEExtension,
    onChangeDynamicMcpConfig: mock(() => {}),
  } as unknown as Parameters<typeof call>[1]
}

describe('IDE compatibility bridge boundaries', () => {
  it('discovers an existing bridge without installing another product even with legacy auto-install enabled', async () => {
    const commands: string[][] = []
    const run = async (command: string, args: string[]) => {
      commands.push([command, ...args])
      return { code: 0, stdout: '', stderr: '' }
    }
    spies.push(
      spyOn(ide, 'findAvailableIDE').mockResolvedValue(bridge),
      spyOn(platform, 'getPlatform').mockReturnValue('linux'),
      spyOn(exec, 'execFileNoThrow').mockImplementation(run),
      spyOn(exec, 'execFileNoThrowWithCwd').mockImplementation(run),
      spyOn(sleep, 'sleep').mockResolvedValue(undefined),
    )
    const found = mock(() => {})
    const showOnboarding = mock(() => {})
    const installed = mock(() => {})

    await ide.initializeIdeIntegration(found, 'vscode', showOnboarding, installed)
    await new Promise(resolve => setImmediate(resolve))

    expect(found).toHaveBeenCalledWith(bridge)
    expect(commands.filter(args => args.includes('--install-extension'))).toEqual([])
    expect(installed).not.toHaveBeenCalled()
    expect(showOnboarding).not.toHaveBeenCalled()
  })

  it.each(['vscode', 'intellij'] as const)('does not install or claim success when only %s is running without a bridge', async runningIDE => {
    spies.push(
      spyOn(ide, 'detectIDEs').mockResolvedValue([]),
      spyOn(ide, 'detectRunningIDEs').mockResolvedValue([runningIDE]),
    )
    const install = mock(() => {})
    const done = mock(() => {})
    const node = await call(done, commandContext(install), '')
    const output = renderCommand(node)

    expect(install).not.toHaveBeenCalled()
    expect(output).toContain('compatible IDE bridge')
    expect(output).toContain(`${LOOM_PRODUCT_NAME} panel`)
    expect(output).not.toMatch(/docs\.claude|Installed|install.*extension/i)
    expect(done.mock.calls.flat().join(' ')).not.toContain('Installed')
  })

  it('keeps an existing bridge selectable and preserves its connection credentials', async () => {
    spies.push(spyOn(ide, 'detectIDEs').mockResolvedValue([bridge]))
    let onSelect: ((value: string) => void) | undefined
    const originalSelect = selects.Select
    spies.push(spyOn(selects, 'Select').mockImplementation(props => {
      onSelect = props.onChange as (value: string) => void
      return originalSelect(props)
    }))
    const context = commandContext()
    const node = await call(() => {}, context, '')
    expect(renderCommand(node)).toContain('VS Code')
    expect(onSelect).toBeDefined()
    onSelect!('12345')
    expect(context.onChangeDynamicMcpConfig).toHaveBeenCalledWith({
      ide: {
        type: 'ws-ide',
        url: 'ws://127.0.0.1:12345',
        ideName: 'VS Code',
        authToken: 'test-bridge-token',
        ideRunningInWindows: false,
        scope: 'dynamic',
      },
    })
  })

  it('disconnects the selected bridge while preserving unrelated MCP configuration', async () => {
    const bridgeConfig = {
      type: 'ws-ide' as const,
      url: bridge.url,
      ideName: bridge.name,
      scope: 'dynamic' as const,
    }
    const otherConfig = { type: 'sse' as const, url: 'http://127.0.0.1:23456/sse', scope: 'dynamic' as const }
    const client = { name: 'ide', type: 'connected', config: bridgeConfig, client: { onclose: mock(() => {}) } }
    const store = createStore({ mcp: {
      clients: [client, { name: 'other', type: 'pending', config: otherConfig }],
      tools: [{ name: 'mcp__ide__openDiff' }, { name: 'mcp__other__read' }],
      commands: [{ name: 'mcp__ide__command' }, { name: 'mcp__other__command' }],
    } } as unknown as AppState)
    let onSelect: ((value: string) => void) | undefined
    const originalSelect = selects.Select
    const closeTransport = spyOn(mcp, 'clearServerCache').mockResolvedValue(undefined)
    spies.push(
      closeTransport,
      spyOn(ide, 'detectIDEs').mockResolvedValue([bridge]),
      spyOn(selects, 'Select').mockImplementation(props => {
        onSelect = props.onChange as (value: string) => void
        return originalSelect(props)
      }),
    )
    const done = mock(() => {})
    const context = commandContext()
    context.options.dynamicMcpConfig = { ide: bridgeConfig, other: otherConfig }
    renderCommand(await call(done, context, ''), store)
    expect(onSelect).toBeDefined()
    onSelect!('None')

    expect(closeTransport).toHaveBeenCalledWith('ide', bridgeConfig)
    expect(context.onChangeDynamicMcpConfig).toHaveBeenCalledWith({ other: otherConfig })
    expect(store.getState().mcp.clients.map(item => item.name)).toEqual(['other'])
    expect(store.getState().mcp.tools.map(item => item.name)).toEqual(['mcp__other__read'])
    expect(store.getState().mcp.commands.map(item => item.name)).toEqual(['mcp__other__command'])
    expect(done).toHaveBeenCalledWith('Disconnected from VS Code.')
  })

  it.each(['ws', 'sse'] as const)('discovers an existing %s bridge from its real lockfile', async transport => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-ide-bridge-test-'))
    const originalConfigDirectory = process.env.LOOM_CONFIG_DIR
    const originalPort = process.env.LOOM_SSE_PORT
    try {
      process.env.LOOM_CONFIG_DIR = directory
      delete process.env.LOOM_SSE_PORT
      mkdirSync(join(directory, 'ide'))
      writeFileSync(join(directory, 'ide', '12345.lock'), JSON.stringify({
        workspaceFolders: [getOriginalCwd()],
        pid: process.pid,
        ideName: 'VS Code',
        transport,
        authToken: 'test-bridge-token',
      }))
      expect(await ide.findAvailableIDE()).toEqual({
        ...bridge,
        workspaceFolders: [getOriginalCwd()],
        url: transport === 'ws' ? 'ws://127.0.0.1:12345' : 'http://127.0.0.1:12345/sse',
      })
    } finally {
      if (originalConfigDirectory === undefined) delete process.env.LOOM_CONFIG_DIR
      else process.env.LOOM_CONFIG_DIR = originalConfigDirectory
      if (originalPort === undefined) delete process.env.LOOM_SSE_PORT
      else process.env.LOOM_SSE_PORT = originalPort
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each(['VS Code', 'Visual Studio Code', 'Cursor', 'VSCode Insiders', 'Cursor Beta'])('keeps /ide open for %s bridges', async name => {
    const openBridge = { ...bridge, name }
    spies.push(spyOn(ide, 'detectIDEs').mockResolvedValue([openBridge]))
    const open = spyOn(exec, 'execFileNoThrow').mockResolvedValue({ code: 0, stdout: '', stderr: '' })
    spies.push(open)
    const done = mock(() => {})
    const node = await call(done, commandContext(), 'open')
    expect(renderCommand(node)).toContain(name)
    if (!React.isValidElement<{ onSelectIDE(ide: ide.DetectedIDEInfo): Promise<void> }>(node)) {
      throw new Error('Expected IDE selection')
    }
    await node.props.onSelectIDE(openBridge)
    expect(open).toHaveBeenCalledWith('code', [expect.any(String)])
    expect(done).toHaveBeenCalledWith(expect.stringContaining('Opened project'))
  })

  it('explains the missing compatibility bridge for /ide open', async () => {
    spies.push(spyOn(ide, 'detectIDEs').mockResolvedValue([]))
    const done = mock(() => {})
    expect(await call(done, commandContext(), 'open')).toBeNull()
    expect(done).toHaveBeenCalledWith(expect.stringContaining('compatible IDE bridge'))
  })
})
