import { describe, expect, it } from 'bun:test'
import { clearThreadSessionId, runInThread, setThreadSessionId } from '../../../bootstrap/threadContext.js'
import { createIntegrationTool } from '../IntegrationTool.js'

describe('integration request identity', () => {
  it('keeps the same execution identity when one approved tool invocation is retried', async () => {
    const requestIds: string[] = []
    const tool = createIntegrationTool({
      source: 'local', generation: 1,
      registration: {
        name: 'gitlab-subagent', summary: 'GitLab', description: 'GitLab operations',
        async invoke(requestId) {
          requestIds.push(requestId)
          return { content: 'ok', truncated: false }
        },
      },
    })
    const invoke = (toolUseId: string) => tool.call(
      { task: 'Create an issue' },
      { toolUseId, abortController: new AbortController() } as never,
      undefined as never, undefined as never, undefined,
    )
    setThreadSessionId('request-identity-A', 'host-A')
    setThreadSessionId('request-identity-B', 'host-B')
    try {
      await runInThread({ threadId: 'request-identity-A' }, async () => {
        await invoke('tool-1')
        await invoke('tool-1')
        await invoke('tool-2')
      })
      await runInThread({ threadId: 'request-identity-B' }, () => invoke('tool-1'))
      expect(requestIds[0]).toBe(requestIds[1])
      expect(new Set(requestIds).size).toBe(3)
    } finally {
      clearThreadSessionId('request-identity-A')
      clearThreadSessionId('request-identity-B')
    }
  })
})
