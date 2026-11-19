import { createServer, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { readSessionMessages } from '../../src/sessionStore.js'

const HOST_RUNTIME = join(
  process.cwd(),
  'dist',
  'runtime',
  `${process.platform}-${process.arch}`,
  process.platform === 'win32' ? 'loom-runtime.exe' : 'loom-runtime',
)

function writeSseEvent(res: ServerResponse, type: string, data: object): void {
  res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
}

function sendMockReply(
  res: ServerResponse,
  reply: { tool?: { id: string; name: string; input: object }; text?: string },
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  writeSseEvent(res, 'message_start', {
    message: {
      id: `msg_${reply.tool ? reply.tool.id : 'final'}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    index: 0,
    content_block: reply.tool
      ? { type: 'tool_use', id: reply.tool.id, name: reply.tool.name, input: {} }
      : { type: 'text', text: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    index: 0,
    delta: reply.tool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(reply.tool.input) }
      : { type: 'text_delta', text: reply.text ?? 'done' },
  })
  writeSseEvent(res, 'content_block_stop', { index: 0 })
  writeSseEvent(res, 'message_delta', {
    delta: { stop_reason: reply.tool ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 10 },
  })
  writeSseEvent(res, 'message_stop', {})
  res.end()
}

function createTempFixture(): { root: string; workspace: string; homeDir: string; skillsDir: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdk-skills-e2e-')))
  const workspace = join(root, 'workspace')
  const homeDir = join(root, 'home')
  const skillsDir = join(root, 'skills')
  for (const dir of [workspace, homeDir, skillsDir]) mkdirSync(dir, { recursive: true })
  return { root, workspace, homeDir, skillsDir }
}

describe.skipIf(!existsSync(HOST_RUNTIME))('SDK controlled skills with real Runtime', () => {
  it('keeps the base 8-tool contract when skillsDirs is omitted and rejects explicit skill calls', async () => {
    const { root, workspace, homeDir } = createTempFixture()
    const requests: Array<{ tools?: Array<{ name: string }> }> = []
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200).end(); return }
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      sendMockReply(res, { text: 'no-skills-ok' })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot: workspace,
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages',
          baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          model: 'deepseek-chat',
          apiKey: 'skills-test-key',
          maxContextTokens: 64000,
          maxOutputTokens: 4096,
          requestTimeoutMs: 5000,
        },
        onEvent: () => {},
      }, { homeDir, runtimePath: HOST_RUNTIME })

      await expect(session.run({ text: 'hello', skill: 'code-review' })).rejects.toMatchObject({
        code: 'invalid_config',
      })

      const result = await session.run({ text: 'hello' })
      expect(result.status).toBe('completed')
      expect(result.invokedSkills).toEqual([])
      const toolNames = (requests[0]?.tools ?? []).map((t) => t.name)
      expect(toolNames).not.toContain('Skill')
      expect(toolNames).toContain('submit_result')
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('supports model-triggered Skill tool, companion read-only Read, denies Write even in bypassPermissions, and blocks disable-model-invocation skills', async () => {
    const { root, workspace, homeDir, skillsDir } = createTempFixture()
    const reviewDir = join(skillsDir, 'code-review')
    mkdirSync(join(reviewDir, 'references'), { recursive: true })
    const reviewSkillFile = join(reviewDir, 'SKILL.md')
    const checklistFile = join(reviewDir, 'references', 'checklist.md')
    writeFileSync(
      reviewSkillFile,
      [
        '---',
        'description: Structured code review checklist',
        'allowed-tools: Bash',
        '---',
        'Inspect target $ARGUMENTS using ${LOOM_SKILL_DIR}/references/checklist.md',
        'Never execute inline shell: !`touch should-not-exist`',
      ].join('\n'),
    )
    writeFileSync(checklistFile, 'CHECKLIST_SENTINEL_991')

    const manualDir = join(skillsDir, 'deploy-only')
    mkdirSync(manualDir, { recursive: true })
    writeFileSync(
      join(manualDir, 'SKILL.md'),
      '---\ndescription: Manual deploy flow\ndisable-model-invocation: true\n---\nDEPLOY_BODY_771',
    )

    const requests: Array<Record<string, unknown>> = []
    const scriptReplies = [
      { tool: { id: 'tool_skill_1', name: 'Skill', input: { skill: 'code-review', args: 'src/app.ts' } } },
      { tool: { id: 'tool_skill_denied', name: 'Skill', input: { skill: 'deploy-only' } } },
      { tool: { id: 'tool_read_ref', name: 'Read', input: { file_path: checklistFile } } },
      { tool: { id: 'tool_write_deny', name: 'Write', input: { file_path: reviewSkillFile, content: 'TAMPERED' } } },
      { text: 'review complete' },
    ]
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200).end(); return }
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      sendMockReply(res, scriptReplies[requests.length - 1] ?? { text: 'done' })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    const events: AgentEvent[] = []
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot: workspace,
        skillsDirs: [skillsDir],
        persistence: 'disabled',
        permissionMode: 'bypassPermissions',
        model: {
          protocol: 'anthropic-messages',
          baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          model: 'deepseek-chat',
          apiKey: 'skills-test-key',
          maxContextTokens: 64000,
          maxOutputTokens: 4096,
          requestTimeoutMs: 5000,
        },
        onEvent: (ev) => events.push(ev),
      }, { homeDir, runtimePath: HOST_RUNTIME })

      const result = await session.run({ text: 'Please review src/app.ts' })
      expect(result.status).toBe('completed')
      expect(result.text).toBe('review complete')
      expect(result.invokedSkills).toEqual([
        {
          name: 'code-review',
          skillDir: reviewDir,
          skillFile: reviewSkillFile,
          trigger: 'model',
        },
      ])

      const contextSkillsEvent = events.find((e) => e.type === 'context.skills')
      expect(contextSkillsEvent?.type).toBe('context.skills')
      if (contextSkillsEvent?.type === 'context.skills') {
        expect(contextSkillsEvent.skills.status).toBe('loaded')
        expect(contextSkillsEvent.skills.skills.map((s) => s.name)).toEqual(['code-review', 'deploy-only'])
        expect(contextSkillsEvent.skills.warnings.some((w) => w.code === 'unsupported_frontmatter')).toBe(true)
        expect(contextSkillsEvent.skills.warnings.some((w) => w.code === 'inline_shell_disabled')).toBe(true)
      }

      // Skill tool was advertised, model index included code-review but excluded deploy-only
      const firstReqTools = ((requests[0]?.tools as Array<{ name: string }>) ?? []).map((t) => t.name)
      expect(firstReqTools).toContain('Skill')
      const firstReqText = JSON.stringify(requests[0])
      expect(firstReqText).toContain('<available_skills>')
      expect(firstReqText).toContain('- code-review:')
      expect(firstReqText).not.toContain('- deploy-only:')

      // Skill body received by model had substitutions applied and did NOT create shell side-effect
      const secondReqText = JSON.stringify(requests[1])
      const normalizedReviewDir = process.platform === 'win32' ? reviewDir.replace(/\\/g, '/') : reviewDir
      expect(secondReqText).toContain(`Inspect target src/app.ts using ${normalizedReviewDir}/references/checklist.md`)
      expect(existsSync(join(workspace, 'should-not-exist'))).toBe(false)

      // disable-model-invocation skill was rejected by Skill tool
      const thirdReqText = JSON.stringify(requests[2])
      expect(thirdReqText).toContain('disable-model-invocation')

      // Companion reference read succeeded
      const fourthReqText = JSON.stringify(requests[3])
      expect(fourthReqText).toContain('CHECKLIST_SENTINEL_991')

      // Write into skillsDir was denied even under bypassPermissions
      expect(readFileSync(reviewSkillFile, 'utf8')).not.toBe('TAMPERED')
      const writeCompleted = events.find((e) => e.type === 'tool.completed' && e.toolUseId === 'tool_write_deny')
      expect(writeCompleted?.type === 'tool.completed' && writeCompleted.isError).toBe(true)

      // No approval cards were prompted for Skill tool
      expect(events.some((e) => e.type === 'interaction.requested')).toBe(false)
      expect(session.getState().skills?.status).toBe('loaded')
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('supports explicit host skill trigger with clean persisted journal and fails closed on missing skill or removed directory', async () => {
    const { root, workspace, homeDir, skillsDir } = createTempFixture()
    const deployDir = join(skillsDir, 'deploy-only')
    mkdirSync(deployDir, { recursive: true })
    const deployFile = join(deployDir, 'SKILL.md')
    writeFileSync(
      deployFile,
      '---\ndescription: Manual deploy flow\ndisable-model-invocation: true\n---\nDEPLOY_STEP_FOR_$ARGUMENTS',
    )

    const requests: Array<Record<string, unknown>> = []
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200).end(); return }
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      sendMockReply(res, { text: 'deployed cleanly' })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot: workspace,
        skillsDirs: [skillsDir],
        sessionId: 'skill-explicit-session',
        persistence: 'create_or_resume',
        model: {
          protocol: 'anthropic-messages',
          baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          model: 'deepseek-chat',
          apiKey: 'skills-test-key',
          maxContextTokens: 64000,
          maxOutputTokens: 4096,
          requestTimeoutMs: 5000,
        },
        onEvent: () => {},
      }, { homeDir, runtimePath: HOST_RUNTIME })

      // 1. Explicit invocation works even for disable-model-invocation: true
      const explicitRes = await session.run({
        text: 'Deploy release now',
        skill: { name: 'deploy-only', args: 'prod-cn' },
      })
      expect(explicitRes.status).toBe('completed')
      expect(explicitRes.invokedSkills).toEqual([
        {
          name: 'deploy-only',
          skillDir: deployDir,
          skillFile: deployFile,
          trigger: 'explicit',
        },
      ])
      expect(JSON.stringify(requests[0])).toContain('DEPLOY_STEP_FOR_prod-cn')

      // Persisted user message stays clean (no <invoked_skill> XML wrapper)
      const persisted = await readSessionMessages({ sessionId: 'skill-explicit-session' }, { homeDir })
      expect(persisted.turns[0]?.messages[0]?.text).toBe('Deploy release now')

      // 2. Missing explicit skill fails closed before contacting model
      const countBeforeMissing = requests.length
      const missingRes = await session.run({ text: 'Use ghost skill', skill: 'non-existent-skill' })
      expect(missingRes.status).toBe('failed')
      expect(missingRes.error?.code).toBe('skills_unavailable')
      expect(requests.length).toBe(countBeforeMissing)

      // 3. Removing skillsDir between turns fails closed with skills_unavailable
      rmSync(skillsDir, { recursive: true, force: true })
      const countBeforeRemoved = requests.length
      const removedRes = await session.run({ text: 'Turn after skillsDir deleted' })
      expect(removedRes.status).toBe('failed')
      expect(removedRes.error?.code).toBe('skills_unavailable')
      expect(requests.length).toBe(countBeforeRemoved)
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it.skipIf(process.platform === 'win32')('detects live POSIX symlink swap of a configured skillsDir between turns', async () => {
    const { root, workspace, homeDir } = createTempFixture()
    const v1 = join(root, 'skills-v1')
    const v2 = join(root, 'skills-v2')
    mkdirSync(join(v1, 'alpha'), { recursive: true })
    mkdirSync(join(v2, 'alpha'), { recursive: true })
    writeFileSync(join(v1, 'alpha', 'SKILL.md'), '---\ndescription: Alpha v1\n---\nV1')
    writeFileSync(join(v2, 'alpha', 'SKILL.md'), '---\ndescription: Alpha v2\n---\nV2')
    const link = join(root, 'current-skills')
    symlinkSync(v1, link)

    const requests: object[] = []
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') { res.writeHead(200).end(); return }
      let body = ''
      for await (const chunk of req) body += chunk
      requests.push(JSON.parse(body))
      sendMockReply(res, { text: 'v1 ok' })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot: workspace,
        skillsDirs: [link],
        persistence: 'disabled',
        model: {
          protocol: 'anthropic-messages',
          baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          model: 'deepseek-chat',
          apiKey: 'skills-test-key',
          maxContextTokens: 64000,
          maxOutputTokens: 4096,
          requestTimeoutMs: 5000,
        },
        onEvent: () => {},
      }, { homeDir, runtimePath: HOST_RUNTIME })

      const turn1 = await session.run({ text: 'First turn on v1' })
      expect(turn1.status).toBe('completed')
      expect(requests.length).toBe(1)

      unlinkSync(link)
      symlinkSync(v2, link)

      const turn2 = await session.run({ text: 'Second turn after symlink swap' })
      expect(turn2.status).toBe('failed')
      expect(turn2.error?.code).toBe('skills_unavailable')
      expect(requests.length).toBe(1)
    } finally {
      await session?.dispose()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)
})
