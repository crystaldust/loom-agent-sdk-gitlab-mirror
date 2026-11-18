import { describe, expect, it } from 'bun:test'
import type { Tool } from '../../../Tool.js'
import { emptyLocalIntegrationCapabilityProvider } from '../localRegistry.js'
import type { LocalIntegrationRegistration } from '../localRegistry.js'
import { resolveIntegrationTools } from '../resolveIntegrationTools.js'
import type {
  IntegrationCapability,
  IntegrationToolInput,
  RemoteIntegrationInvoker,
} from '../types.js'

const NAME = 'gitlab-subagent'

function localRegistration(
  invoke: LocalIntegrationRegistration['invoke'],
): LocalIntegrationRegistration {
  return {
    name: NAME,
    summary: '操作 GitLab Issue/MR',
    description: '处理 GitLab Issue 和 Merge Request。',
    invoke,
  }
}

function remoteCapability(name = NAME): IntegrationCapability {
  return {
    name,
    summary: '远端操作 GitLab Issue/MR',
    description: '通过 adeworker 处理 GitLab Issue 和 Merge Request。',
  }
}

function remoteInvoker(
  invoke: RemoteIntegrationInvoker['invoke'],
): RemoteIntegrationInvoker {
  return { invoke }
}

async function callResolved(tool: Tool | undefined): Promise<unknown> {
  if (!tool) return undefined
  return tool.call(
    { task: '处理 issue' },
    { abortController: new AbortController() } as never,
    undefined as never,
    undefined as never,
  )
}

describe('resolveIntegrationTools', () => {
  it.each([
    { local: false, remote: false, expected: undefined },
    { local: true, remote: false, expected: 'local' },
    { local: false, remote: true, expected: 'remote' },
    { local: true, remote: true, expected: 'remote' },
  ])('按 name 解析执行端：$expected', async ({
    local,
    remote,
    expected,
  }) => {
    const tools = resolveIntegrationTools({
      coreTools: [],
      local: local
        ? [
            localRegistration(async () => ({
              content: 'local',
              truncated: false,
            })),
          ]
        : [],
      remote: remote ? [remoteCapability()] : [],
      remoteInvoker: remoteInvoker(async () => ({
        content: 'remote',
        truncated: false,
      })),
      generation: 7,
    })

    const result = (await callResolved(
      tools.find(tool => tool.name === NAME),
    )) as { data: { content: string } } | undefined
    expect(result?.data.content).toBe(expected)
  })

  it.each([
    {
      coreTool: { name: NAME } as Tool,
      remoteName: NAME,
      conflict: 'name',
    },
    {
      coreTool: { name: 'core-tool', aliases: [NAME] } as Tool,
      remoteName: NAME,
      conflict: 'alias',
    },
    {
      coreTool: { name: 'GitLab-SubAgent' } as Tool,
      remoteName: NAME,
      conflict: '大小写变体',
    },
  ])('拒绝远端名称与核心 $conflict 冲突', ({ coreTool, remoteName }) => {
    expect(() =>
      resolveIntegrationTools({
        coreTools: [coreTool],
        local: [],
        remote: [remoteCapability(remoteName)],
        remoteInvoker: remoteInvoker(async () => ({
          content: '',
          truncated: false,
        })),
        generation: 1,
      }),
    ).toThrow(/reserved|conflict/i)
  })

  it.each(['GitLab-SubAgent', 'gitlab_subagent', '-gitlab'])(
    '拒绝不符合 lower-kebab 的名称：%s',
    name => {
      expect(() =>
        resolveIntegrationTools({
          coreTools: [],
          local: [],
          remote: [remoteCapability(name)],
          remoteInvoker: remoteInvoker(async () => ({
            content: '',
            truncated: false,
          })),
          generation: 1,
        }),
      ).toThrow(/lower-kebab/i)
    },
  )

  it('远端执行失败时不降级调用同名本地能力', async () => {
    let localInvocations = 0
    const tools = resolveIntegrationTools({
      coreTools: [],
      local: [
        localRegistration(async () => {
          localInvocations++
          return { content: 'local', truncated: false }
        }),
      ],
      remote: [remoteCapability()],
      remoteInvoker: remoteInvoker(async () => {
        throw new Error('remote failed')
      }),
      generation: 1,
    })

    await expect(callResolved(tools[0])).rejects.toThrow('remote failed')
    expect(localInvocations).toBe(0)
  })

  it('空生产 provider 不读取任何配置并返回空数组', async () => {
    expect(
      await emptyLocalIntegrationCapabilityProvider.listCapabilities(),
    ).toEqual([])
  })

  it('把完整 input 和取消信号交给远端 invoker', async () => {
    let received:
      | {
          capabilityName: string
          requestId: string
          input: IntegrationToolInput
          signal: AbortSignal
        }
      | undefined
    const abortController = new AbortController()
    const tools = resolveIntegrationTools({
      coreTools: [],
      local: [],
      remote: [remoteCapability()],
      remoteInvoker: remoteInvoker(
        async (capabilityName, requestId, input, options) => {
          received = {
            capabilityName,
            requestId,
            input,
            signal: options.signal,
          }
          return { content: 'ok', truncated: false }
        },
      ),
      generation: 1,
    })

    await tools[0]!.call(
      {
        task: '处理 issue',
        context: { project: 'loom' },
        target: { iid: 123 },
      },
      { abortController } as never,
      undefined as never,
      undefined as never,
    )

    expect(received?.capabilityName).toBe(NAME)
    expect(received?.requestId).toMatch(/^[0-9a-f-]{36}$/)
    expect(received?.input).toEqual({
      task: '处理 issue',
      context: { project: 'loom' },
      target: { iid: 123 },
    })
    expect(received?.signal).toBe(abortController.signal)
  })
})
