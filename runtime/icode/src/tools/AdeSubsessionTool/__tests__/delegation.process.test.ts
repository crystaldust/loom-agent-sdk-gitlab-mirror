import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const childPath = fileURLToPath(new URL('./fixtures/delegationClient.ts', import.meta.url))
type Frame = { id: number; method: string; params: Record<string, unknown> }

describe('integration 委派真实进程与本地 ADE', () => {
  for (const scenario of [
    { name: 'ACP 直接委派', mode: 'acp', target: 'gitlab-subagent', enabled: true, delegation: 'effective' },
    { name: 'HTTP 更新后委派', mode: 'http', target: 'gitlab-subagent', enabled: true, delegation: 'effective' },
    { name: 'HTTP 旧服务端拒绝更新后继续', mode: 'http', target: 'gitlab-subagent', enabled: true, delegation: 'update_failed' },
    { name: 'ACP 旧服务端缺安全策略', mode: 'acp', target: 'gitlab-subagent', enabled: true, delegation: 'unsupported_policy' },
    { name: 'HTTP 旧服务端缺安全策略', mode: 'http', target: 'gitlab-subagent', enabled: true, delegation: 'unsupported_policy' },
    { name: '内核开关关闭', mode: 'acp', target: 'gitlab-subagent', enabled: false, delegation: 'off' },
    { name: 'MCP 目标排除', mode: 'acp', target: 'teambition-subagent', enabled: true, delegation: 'off' },
  ] as const) {
    it(scenario.name, async () => {
      const directory = await mkdtemp(join(tmpdir(), 'loom-delegation-process-'))
      const order: string[] = []
      const frames: Frame[] = []
      const server = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        async fetch(request, server) {
          if (request.headers.get('authorization') !== 'Bearer fixture-bearer') {
            return new Response('missing fixture authorization', { status: 401 })
          }
          if (server.upgrade(request)) return
          order.push('http/create')
          expect(await request.json()).not.toHaveProperty('delegated_subagent')
          return Response.json({ code: 200, data: { user_session_id: 'S' } })
        },
        websocket: {
          message(socket, data) {
            const frame: Frame = JSON.parse(String(data))
            frames.push(frame)
            order.push(frame.method)
            const reply = (result: unknown) => socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }))
            if (frame.method === 'session/new') reply({ sessionId: 'S' })
            if (frame.method === 'initialize') reply({
              protocolVersion: 2,
              agentCapabilities: {
                '_aicoda.tech/integrationCapabilities': [{ name: scenario.target, summary: '测试集成', description: '只读测试' }],
                '_aicoda.tech/subagentCapabilities': [{ name: scenario.target, summary: '', description: '' }],
                ...(scenario.delegation === 'unsupported_policy' ? {} : {
                  '_aicoda.tech/integrationSubsession': { delegationPolicyVersion: 1 },
                }),
              },
            })
            if (frame.method === 'session/update') {
              if (scenario.delegation === 'update_failed') {
                socket.send(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32602, message: 'legacy server' } }))
              } else reply(null)
            }
            if (frame.method === 'session/prompt') {
              for (const update of [
                { sessionUpdate: 'tool_call_update', toolCallId: 'T', title: 'GitLab query', status: 'in_progress', kind: 'search' },
                { sessionUpdate: 'agent_message_chunk', messageId: 'M', content: { type: 'text', text: 'process integration result' } },
              ]) {
                socket.send(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update } }))
              }
              reply({ stopReason: 'end_turn' })
            }
            if (frame.method === 'session/close' || frame.method === 'session/delete') reply(null)
          },
        },
      })
      const child = Bun.spawn([process.execPath, childPath, server.url.origin, scenario.mode, scenario.target, String(scenario.enabled)], {
        env: { ...process.env, LOOM_CONFIG_DIR: directory },
        stdout: 'pipe', stderr: 'pipe',
      })
      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ])
        expect(exitCode, stderr).toBe(0)
        const output = JSON.parse(stdout)
        expect(output.result).toEqual({ content: 'process integration result', truncated: false, stopReason: 'end_turn' })
        expect(output.activities).toContainEqual(expect.objectContaining({ kind: 'tool_use' }))
        expect(frames.find(frame => frame.method === 'session/prompt')?.params.prompt).toEqual([
          expect.objectContaining({ type: 'text', text: expect.stringContaining(
            scenario.delegation === 'effective' ? '请直接使用当前可用的' : '请使用已注册的',
          ) }),
        ])
        for (const message of ['subsession_initialize', 'subsession_teardown']) {
          expect(output.logs.find((log: { message: string }) => log.message === message)?.meta)
            .toMatchObject({ delegation: scenario.delegation })
        }
        if (scenario.mode === 'acp') expect(frames[0].params).not.toHaveProperty('delegated_subagent')
        const hasUpdate = scenario.delegation === 'effective' || scenario.delegation === 'update_failed'
        expect(order).toEqual([
          scenario.mode === 'acp' ? 'session/new' : 'http/create', 'initialize',
          ...(hasUpdate ? ['session/update'] : []),
          'session/prompt', 'session/close', 'session/delete',
        ])
        if (hasUpdate) {
          expect(frames.find(frame => frame.method === 'session/update')?.params.update).toEqual({
            sessionUpdate: 'delegated_subagent_update', delegatedSubagent: scenario.target,
          })
        }
      } finally {
        child.kill()
        server.stop(true)
        await rm(directory, { recursive: true, force: true })
      }
    }, 15_000)
  }
})
