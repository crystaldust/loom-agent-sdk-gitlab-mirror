import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'fs'

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8')
}

describe('integration capability 三路径接线 gate', () => {
  it('legacy print 每轮 buildAllTools 读 runtime，并在 finally/进程退出释放', () => {
    const print = source('./print.ts')

    expect(print).toContain('IntegrationGatewayRuntime.create(')
    expect(print).toContain(
      'integrationRuntime.getIntegrationTools(coreTools)',
    )
    expect(print).toContain('mcpTools: mcpControlOwner.effectiveTools()')
    expect(print).toMatch(
      /assembleToolPool\(\s*appState\.toolPermissionContext,\s*mcpTools,\s*integrationTools,?\s*\)/,
    )
    expect(print).toContain('registerCleanup(() => integrationRuntime.dispose())')
    expect(print).toContain('await integrationRuntime.dispose()')
  })

  it('app-server 每 thread 持有 runtime/ready，runTurn 读取且 stop 精确释放', () => {
    const runner = source('./appServerTurnRunner.ts')
    const daemon = source('./appServerDaemon.ts')

    expect(runner).toContain('integrationRuntime: IntegrationGatewayRuntime')
    expect(runner).toContain('integrationReady: Promise<void>')
    expect(runner).toMatch(
      /waitForIntegrationReadyOrAbort\(\s*session\.integrationReady,\s*abortController\.signal,?\s*\)/,
    )
    expect(runner).toContain(
      'session.integrationRuntime.getIntegrationTools(runtime.baseTools)',
    )
    expect(runner).toContain('await session.integrationRuntime.dispose()')
    expect(daemon).toContain('await options.onThreadStop?.(threadId)')
    expect(daemon).toContain(
      'await options.onSeedHistory?.(threadId, restored ? [] : initialMessages ?? [])',
    )
  })

  it('Agent worker 继续只传 assembleToolPool 两参数', () => {
    const agentTool = source('../tools/AgentTool/AgentTool.tsx')
    const resumeAgent = source('../tools/AgentTool/resumeAgent.ts')

    expect(agentTool).toContain(
      'assembleToolPool(workerPermissionContext, appState.mcp.tools)',
    )
    expect(resumeAgent).toContain(
      'assembleToolPool(workerPermissionContext, appState.mcp.tools)',
    )
  })
})
