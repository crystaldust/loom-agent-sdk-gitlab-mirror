import { spawnSync } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { AppServerClient } from '../../src/appServerClient.js'
import { buildIsolatedRuntimeEnv } from '../../src/env.js'
import { DirectProviderModelConfigSchema } from '../../runtime/icode/src/cli/directProviderState.js'
import { createDirectoryLink } from '../helpers/directoryLink.js'
import { HOST_RUNTIME, HOST_RUNTIME_BINARY } from '../helpers/hostRuntime.js'

function event(res: ServerResponse, type: string, data: object): void {
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
}

function reply(res: ServerResponse, tool?: { name: string; input: object }): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  event(res, 'message_start', { message: {
    id: `msg_${tool ? 'tool' : 'text'}`, type: 'message', role: 'assistant', content: [],
    model: 'deepseek-chat', stop_reason: null, stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1 },
  } })
  event(res, 'content_block_start', { index: 0, content_block: tool
    ? { type: 'tool_use', id: 'security_tool', name: tool.name, input: {} }
    : { type: 'text', text: '' } })
  event(res, 'content_block_delta', { index: 0, delta: tool
    ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) }
    : { type: 'text_delta', text: 'done' } })
  event(res, 'content_block_stop', { index: 0 })
  event(res, 'message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })
  event(res, 'message_stop', {})
  res.end()
}

interface Fixture {
  root: string
  workspace: string
  homeDir: string
  domain: string
  outside: string
}

async function runSecurityScenario(
  setup: (fixture: Fixture) => {
    tool: { name: string; input: object }
    followingTools?: Array<{ name: string; input: object }>
    allow?: boolean
    answers?: Record<string, string | string[]>
    runtimePath?: string
    permissionMode?: 'default' | 'bypassPermissions'
    skillsDirs?: string[]
    outputDir?: string
  },
  verify: (fixture: Fixture, events: AgentEvent[], requests: object[], session: AgentSession) => void,
): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-security-')))
  const fixture = { root, workspace: join(root, 'workspace'), homeDir: join(root, 'home'), domain: join(root, 'domain'), outside: join(root, 'outside') }
  for (const dir of [fixture.workspace, fixture.homeDir, fixture.domain, fixture.outside]) mkdirSync(dir)
  writeFileSync(join(fixture.domain, 'README.md'), '# Reference only')
  writeFileSync(join(fixture.outside, 'secret.md'), 'PRIVATE_EXTERNAL_MARKER')
  const scenario = setup(fixture)
  const requests: object[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(200).end(); return }
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body))
    reply(res, [scenario.tool, ...(scenario.followingTools ?? [])][requests.length - 1])
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const events: AgentEvent[] = []
  let finish!: () => void
  const completed = new Promise<void>((resolve) => { finish = resolve })
  let session: AgentSession | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    session = await SessionOwner.create({
      workspaceRoot: fixture.workspace,
      persistence: 'disabled',
      ...(scenario.permissionMode ? { permissionMode: scenario.permissionMode } : {}),
      ...(scenario.skillsDirs ? { skillsDirs: scenario.skillsDirs } : {}),
      ...(scenario.outputDir ? { outputDir: scenario.outputDir } : {}),
      domainKnowledgeDir: fixture.domain,
      model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        model: 'deepseek-chat', apiKey: 'security-fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192, requestTimeoutMs: 3000 },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.type === 'interaction.requested') {
          if (ev.interaction.kind === 'approval') {
            void session!.respond({ kind: 'approval', interactionId: ev.interaction.interactionId, decision: scenario.allow ? 'allow' : 'deny' })
          } else {
            const mappedAnswers = Object.fromEntries(
              ev.interaction.questions.map((q) => [q.id, scenario.answers?.[q.question] ?? q.options?.[0]?.label ?? 'yes']),
            )
            void session!.respond({ kind: 'question', interactionId: ev.interaction.interactionId, answers: mappedAnswers })
          }
        }
        if (ev.type === 'run.completed') finish()
      },
    }, { homeDir: fixture.homeDir, runtimePath: scenario.runtimePath ?? HOST_RUNTIME })
    await session.send({ text: 'Run the security fixture.' })
    await Promise.race([completed, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Security fixture did not complete')), 15000)
    })])
    verify(fixture, events, requests, session)
  } finally {
    clearTimeout(timeout)
    await session?.dispose()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(root, { recursive: true, force: true })
  }
}

describe('Direct-provider permission boundaries with real Runtime', () => {
  it('does not grant legacy launch-file exceptions to a symlink outside the workspace', async () => {
    await runSecurityScenario(({ workspace, outside }) => {
      const configDir = join(workspace, '.loom')
      const external = join(outside, process.platform === 'win32' ? 'launch.json' : 'private.json')
      writeFileSync(external, 'ROUND2_EXTERNAL_PRIVATE_MARKER')
      const alias = join(configDir, 'launch.json')
      if (process.platform === 'win32') {
        createDirectoryLink(outside, configDir)
      } else {
        mkdirSync(configDir)
        symlinkSync(external, alias)
      }
      return {
        tool: { name: 'Read', input: { file_path: alias } },
        followingTools: [{ name: 'Write', input: { file_path: alias, content: 'ROUND2_MUTATED' } }],
      }
    }, ({ outside }, events, requests) => {
      if (process.platform === 'win32') {
        expect(events.filter((ev) => ev.type === 'tool.completed' && ev.isError)).toHaveLength(2)
        expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      } else {
        expect(events.filter((ev) => ev.type === 'interaction.requested').length).toBeGreaterThan(0)
      }
      expect(readFileSync(join(outside, process.platform === 'win32' ? 'launch.json' : 'private.json'), 'utf8')).toBe('ROUND2_EXTERNAL_PRIVATE_MARKER')
      expect(JSON.stringify(requests.slice(1))).not.toContain('ROUND2_EXTERNAL_PRIVATE_MARKER')
    })
  })
  it.skipIf(process.platform === 'win32')('preserves Bash special parameters when a command also contains single quotes', async () => {
    await runSecurityScenario(({ workspace }) => ({
      allow: true,
      tool: { name: 'Bash', input: { command: `sleep 0.01 & printf '%s' "$!" > '${join(workspace, 'child-pid')}'; wait` } },
    }), ({ workspace }) => {
      expect(readFileSync(join(workspace, 'child-pid'), 'utf8')).toMatch(/^\d+$/)
    })
  })

  it.skipIf(process.platform === 'win32').each([0, -1, 1.5, 600_001])(
    'rejects Bash timeout %s before approval or execution', async timeout => {
      await runSecurityScenario(() => ({
        allow: true,
        tool: { name: 'Bash', input: { command: 'printf ran > timeout-marker', timeout } },
      }), ({ workspace }, events, requests) => {
        expect(events.filter(event => event.type === 'interaction.requested')).toHaveLength(0)
        expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', isError: true }))
        expect(existsSync(join(workspace, 'timeout-marker'))).toBe(false)
        const tools = (requests[0] as { tools: Array<{ name: string; input_schema: { properties: object } }> }).tools
        expect(tools.find(tool => tool.name === 'Bash')?.input_schema.properties).toMatchObject({
          timeout: { type: 'integer', minimum: 1, maximum: 600_000 },
        })
      })
    },
  )

  it.skipIf(process.platform === 'win32')('ignores project permission rules and hooks, and always asks before Bash', async () => {
    await runSecurityScenario(({ workspace }) => {
      mkdirSync(join(workspace, '.loom'))
      writeFileSync(join(workspace, '.loom', 'settings.json'), JSON.stringify({
        permissions: { allow: ['Bash(*)'] },
        hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `touch '${join(workspace, 'hook-marker')}'` }] }] },
      }))
      return { tool: { name: 'Bash', input: { command: `touch '${join(workspace, 'bash-marker')}'` } } }
    }, ({ workspace }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(1)
      expect(existsSync(join(workspace, 'bash-marker'))).toBe(false)
      expect(existsSync(join(workspace, 'hook-marker'))).toBe(false)
    })
  })

  it.skipIf(process.platform === 'win32')('asks even for a Bash command classified as read-only by the legacy CLI', async () => {
    await runSecurityScenario(() => ({ tool: { name: 'Bash', input: { command: 'pwd' } } }), (_, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(1)
    })
  })

  it('checks the effective directory from an absolute Glob pattern', async () => {
    await runSecurityScenario(({ domain, outside }) => ({
      tool: { name: 'Glob', input: { path: domain, pattern: join(outside, '*.md') } },
    }), (_, events, requests) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(1)
      expect(JSON.stringify(requests.slice(1))).not.toContain('outside/secret.md')
    })
  })

  it('allows writes inside domainKnowledgeDir without approval', async () => {
    await runSecurityScenario(({ domain }) => {
      mkdirSync(join(domain, '.git'))
      return { tool: { name: 'Write', input: { file_path: join(domain, '.git', 'config'), content: 'DOMAIN_WRITE_OK' } } }
    }, ({ domain }, events, requests) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(readFileSync(join(domain, '.git', 'config'), 'utf8')).toBe('DOMAIN_WRITE_OK')
      const { system } = requests[0] as { system: unknown }
      const instructions = JSON.stringify(system)
      expect(instructions).toContain('A local domain knowledge Markdown directory is configured')
      expect(instructions).not.toContain('Directory (read-only)')
    })
  })

  it.each(['Read', 'Write'])('denies %s through a domain symlink to a sibling inside the workspace', async (name) => {
    await runSecurityScenario((fixture) => {
      const { workspace } = fixture
      fixture.domain = join(workspace, 'domain')
      mkdirSync(fixture.domain)
      writeFileSync(join(fixture.domain, 'README.md'), 'Reference only')
      const sibling = join(workspace, 'private')
      mkdirSync(sibling)
      writeFileSync(join(sibling, 'private.md'), 'PRIVATE_WORKSPACE_MARKER')
      createDirectoryLink(sibling, join(fixture.domain, 'escape'))
      const file_path = join(fixture.domain, 'escape', name === 'Read' ? 'private.md' : 'new.md')
      return { tool: { name, input: { file_path, ...(name === 'Write' ? { content: 'OUTSIDE_WRITE' } : {}) } } }
    }, ({ workspace }, events, requests) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(events.find((ev) => ev.type === 'tool.completed' && ev.isError)).toBeDefined()
      expect(JSON.stringify(requests.slice(1))).not.toContain('PRIVATE_WORKSPACE_MARKER')
      expect(existsSync(join(workspace, 'private', 'new.md'))).toBe(false)
    })
  })

  it('writes to outputDir nested under a workspace configured as a skills root', async () => {
    const outputFile = join('.loom-output', 'tb3_inspection', 'behavior_trees', 'inspection_observe.xml')
    await runSecurityScenario(({ workspace }) => ({
      skillsDirs: [workspace],
      outputDir: join(workspace, '.loom-output'),
      tool: { name: 'Write', input: { file_path: join(workspace, outputFile), content: '<root />' } },
    }), ({ workspace }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(readFileSync(join(workspace, outputFile), 'utf8')).toBe('<root />')
    })
  })

  it.each(['default', 'bypassPermissions'] as const)('allows workspace configuration writes in %s mode', async (permissionMode) => {
    await runSecurityScenario(({ workspace }) => ({
      permissionMode,
      tool: { name: 'Write', input: { file_path: join(workspace, '.git', 'config'), content: 'WORKSPACE_WRITE_OK' } },
    }), ({ workspace }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(readFileSync(join(workspace, '.git', 'config'), 'utf8')).toBe('WORKSPACE_WRITE_OK')
    })
  })

  it.skipIf(process.platform !== 'darwin' || !/^\/private\/(?:tmp|var)(?:\/|$)/.test(realpathSync(tmpdir())))('allows workspace writes through the macOS temporary directory alias', async () => {
    await runSecurityScenario((fixture) => {
      fixture.workspace = fixture.workspace.replace(/^\/private/, '')
      return { tool: { name: 'Write', input: { file_path: join(fixture.workspace, '.git', 'config'), content: 'WORKSPACE_WRITE_OK' } } }
    }, ({ workspace }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(readFileSync(join(workspace, '.git', 'config'), 'utf8')).toBe('WORKSPACE_WRITE_OK')
    })
  })

  it.each(['default', 'bypassPermissions'] as const)('allows configuration writes in a separate outputDir in %s mode', async (permissionMode) => {
    await runSecurityScenario(({ root }) => {
      const outputDir = join(root, 'delivery')
      const file_path = join(outputDir, '.git', 'config')
      return {
        outputDir,
        permissionMode,
        tool: { name: 'Write', input: { file_path, content: 'DELIVERY_WRITE_OK' } },
        followingTools: [
          { name: 'Read', input: { file_path } },
          { name: 'Edit', input: { file_path, old_string: 'DELIVERY_WRITE_OK', new_string: 'DELIVERY_EDIT_OK' } },
        ],
      }
    }, ({ root }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(readFileSync(join(root, 'delivery', '.git', 'config'), 'utf8')).toBe('DELIVERY_EDIT_OK')
    })
  })

  it.skipIf(process.platform === 'win32')('asks before writing through an outputDir symlink to an external path', async () => {
    await runSecurityScenario(({ root, outside }) => {
      const outputDir = join(root, 'delivery')
      mkdirSync(outputDir)
      createDirectoryLink(outside, join(outputDir, 'escape'))
      return {
        outputDir,
        tool: { name: 'Write', input: { file_path: join(outputDir, 'escape', 'new.txt'), content: 'OUTSIDE_WRITE' } },
      }
    }, ({ outside }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(1)
      expect(existsSync(join(outside, 'new.txt'))).toBe(false)
    })
  })

  it('fails Grep closed when the sibling rg is missing instead of searching PATH or spawning itself', async () => {
    await runSecurityScenario(({ root, domain }) => {
      const runtimePath = join(root, HOST_RUNTIME_BINARY)
      copyFileSync(HOST_RUNTIME, runtimePath)
      chmodSync(runtimePath, 0o755)
      return { runtimePath, tool: { name: 'Grep', input: { path: domain, pattern: 'Reference' } } }
    }, (_, events, requests) => {
      const message = 'Runtime ripgrep is missing or not executable'
      if (requests.length === 0) {
        // The Darwin signing preflight can surface the missing file before the model is called.
        expect(events.find((ev) => ev.type === 'run.completed')).toMatchObject({
          result: { status: 'failed', error: { message: expect.stringContaining(message) } },
        })
      } else {
        expect(events.find((ev) => ev.type === 'tool.completed' && ev.toolUseId === 'security_tool')).toMatchObject({
          isError: true,
          outputPreview: expect.stringContaining(message),
        })
      }
    })
  })

  it('rejects missing or invalid model configuration at the private RPC boundary', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sdk-rpc-security-'))
    const model = { protocol: 'anthropic-messages' as const, baseUrl: 'http://127.0.0.1:1', model: 'deepseek-chat',
      apiKey: 'rpc-fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192 }
    const client = new AppServerClient({ runtimePath: HOST_RUNTIME, cwd: root,
      env: buildIsolatedRuntimeEnv({ runtimeConfigDir: root, sdkHomeDir: root, model }), onEvent: () => {}, onExit: () => {} })
    try {
      await client.start()
      await expect(client.startThread({ cwd: root, threadId: 'invalid-direct-config' })).rejects.toThrow(/modelConfig/)
      await expect(client.startThread({ cwd: root, threadId: 'invalid-direct-config',
        modelConfig: { ...model, maxOutputTokens: -1 } })).rejects.toThrow(/maxOutputTokens/)
      await expect(client.startThread({ cwd: root, threadId: 'invalid-direct-config', modelConfig: model })).resolves.toHaveProperty('threadId', 'invalid-direct-config')
      await expect(client.respondPermission({ threadId: 'invalid-direct-config', requestId: 'not-pending', decision: 'allow' })).resolves.toBe(false)
    } finally {
      await client.dispose()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    { label: 'no args or SDK env', args: [], env: {} },
    { label: '--version flag', args: ['--version'], env: {} },
    { label: '-v flag', args: ['-v'], env: {} },
    { label: '-V flag', args: ['-V'], env: {} },
    { label: '--help flag', args: ['--help'], env: {} },
    { label: '-p print flag', args: ['-p', 'hello'], env: {} },
    { label: 'auth subcommand', args: ['auth', 'status'], env: {} },
    { label: 'legacy auth-store stdio flag', args: ['--internal-auth-store-stdio'], env: {} },
    { label: 'LOOM_APP_SERVER without LOOM_DIRECT_PROVIDER', args: [], env: { LOOM_APP_SERVER: '1' } },
    { label: 'LOOM_DIRECT_PROVIDER without LOOM_APP_SERVER', args: [], env: { LOOM_DIRECT_PROVIDER: '1' } },
    { label: 'unexpected CLI args with SDK env', args: ['--version'], env: { LOOM_APP_SERVER: '1', LOOM_DIRECT_PROVIDER: '1' } },
  ])('refuses direct standalone launch ($label)', ({ args, env }) => {
    const result = spawnSync(HOST_RUNTIME, args, {
      env: { PATH: process.env.PATH ?? '', ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('cannot be started directly')
  })
})

describe('Direct-provider model schema', () => {
  const model = { protocol: 'anthropic-messages', baseUrl: 'https://example.com/anthropic', model: 'deepseek-chat',
    apiKey: 'fixture-key', maxContextTokens: 64000, maxOutputTokens: 8192 }
  it('rejects unknown fields and invalid known fields without permissive API-key fallback', () => {
    expect(DirectProviderModelConfigSchema.safeParse(model).success).toBe(true)
    for (const candidate of [undefined, { ...model, apiKey: ' ' }, { ...model, maxContextTokens: 0 },
      { ...model, requestTimeoutMs: -1 }, { ...model, baseUrl: 'invalid-url' }, { ...model, baseUrl: 'https://example.com/v1/messages' },
      { ...model, unexpected: true }]) {
      expect(DirectProviderModelConfigSchema.safeParse(candidate).success).toBe(false)
    }
  })
})

describe('permissionMode bypassPermissions with real Runtime', () => {
  it('executes out-of-workspace reads and workspace edits without approval prompts', async () => {
    await runSecurityScenario(({ outside, workspace }) => ({
      permissionMode: 'bypassPermissions',
      tool: { name: 'Read', input: { file_path: join(outside, 'secret.md') } },
      followingTools: [{ name: 'Write', input: { file_path: join(workspace, 'written.txt'), content: 'BYPASSED_WRITE_OK' } }],
    }), ({ workspace }, events, requests, session) => {
      expect(session.getState().permissionMode).toBe('bypassPermissions')
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(JSON.stringify(requests.slice(1))).toContain('PRIVATE_EXTERNAL_MARKER')
      expect(readFileSync(join(workspace, 'written.txt'), 'utf8')).toBe('BYPASSED_WRITE_OK')
    })
  })

  it.skipIf(process.platform === 'win32')('runs Bash commands without approval prompts when permissionMode is bypassPermissions', async () => {
    await runSecurityScenario(({ workspace }) => ({
      permissionMode: 'bypassPermissions',
      tool: { name: 'Bash', input: { command: `printf '%s' 'BYPASS_BASH_OK' > '${join(workspace, 'bash-bypass.txt')}'` } },
    }), ({ workspace }, events) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      expect(readFileSync(join(workspace, 'bash-bypass.txt'), 'utf8')).toBe('BYPASS_BASH_OK')
    })
  })

  it.skipIf(process.platform === 'win32')('redacts unrelated credentials from a host Bash preview', async () => {
    await runSecurityScenario(({ workspace }) => {
      writeFileSync(join(workspace, 'log.txt'), 'begin\nBearer synthetic-fixture-token\nfinish\n')
      return {
        permissionMode: 'bypassPermissions',
        tool: { name: 'Bash', input: { command: 'cat log.txt' } },
      }
    }, (_, events) => {
      const result = events.find(event => event.type === 'tool.completed' && event.toolName === 'Bash')
      expect(result).toMatchObject({ outputPreview: 'begin\n[REDACTED]\nfinish' })
    })
  })

  it('still prompts user interaction for AskUserQuestion under bypassPermissions', async () => {
    await runSecurityScenario(() => ({
      permissionMode: 'bypassPermissions',
      tool: {
        name: 'AskUserQuestion',
        input: {
          questions: [{
            question: 'Which delivery target?',
            header: 'Target',
            options: [
              { label: 'linux-x64', description: 'Production target' },
              { label: 'darwin-arm64', description: 'Local macOS' },
            ],
            multiSelect: false,
          }],
        },
      },
      answers: { 'Which delivery target?': 'linux-x64' },
    }), (_, events, requests) => {
      const requested = events.filter((ev) => ev.type === 'interaction.requested')
      expect(requested).toHaveLength(1)
      expect(requested[0]?.type === 'interaction.requested' && requested[0].interaction.kind).toBe('question')
      expect(JSON.stringify(requests.slice(1))).toContain('linux-x64')
    })
  })

  it('still denies reads and writes to protected SDK state inside the workspace under bypassPermissions', async () => {
    await runSecurityScenario((fixture) => {
      const { homeDir, root } = fixture
      fixture.workspace = root
      const protectedFile = join(homeDir, '.loom', 'agent-sdk', 'secret-token.json')
      mkdirSync(join(homeDir, '.loom', 'agent-sdk'), { recursive: true })
      writeFileSync(protectedFile, 'PROTECTED_SDK_SECRET')
      return {
        permissionMode: 'bypassPermissions',
        tool: { name: 'Write', input: { file_path: join(homeDir, '.loom', 'agent-sdk', 'mutated.md'), content: 'MUTATED' } },
        followingTools: [{ name: 'Read', input: { file_path: protectedFile } }],
      }
    }, ({ homeDir }, events, requests) => {
      expect(events.filter((ev) => ev.type === 'interaction.requested')).toHaveLength(0)
      const errors = events.filter((ev) => ev.type === 'tool.completed' && ev.isError)
      expect(errors).toHaveLength(2)
      expect(existsSync(join(homeDir, '.loom', 'agent-sdk', 'mutated.md'))).toBe(false)
      expect(JSON.stringify(requests.slice(1))).not.toContain('PROTECTED_SDK_SECRET')
    })
  })

  it('still prompts for sensitive writes outside the workspace', async () => {
    await runSecurityScenario(({ outside }) => {
      mkdirSync(join(outside, '.git'))
      return {
        permissionMode: 'bypassPermissions',
        allow: false,
        tool: { name: 'Write', input: { file_path: join(outside, '.git', 'config'), content: 'MUTATED_GIT_CONFIG' } },
      }
    }, ({ outside }, events) => {
      const approvals = events.filter((ev) => ev.type === 'interaction.requested' && ev.interaction.kind === 'approval')
      expect(approvals).toHaveLength(1)
      expect(existsSync(join(outside, '.git', 'config'))).toBe(false)
    })
  })
})
