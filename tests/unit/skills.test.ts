import { execFileSync } from 'node:child_process'
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentSdkError } from '../../src/errors.js'
import {
  SDK_ALL_ALLOWED_TOOLS,
  SDK_ALLOWED_TOOLS,
  ThreadStartParamsSchema,
  TurnSendParamsSchema,
} from '../../src/protocol/v1.js'
import {
  buildSkillsSystemPrompt,
  hasInlineShellSyntax,
  listLocalSkills,
  loadSkillBodySafe,
  MAX_SKILL_BODY_BYTES,
  MAX_SKILLS_INDEX_BYTES,
  OPEN_SKILL_FILE_FLAGS,
  parseSkillFrontmatter,
  scanSkillsDirectories,
  validateSkillInvocationInput,
  validateSkillsDirsInput,
} from '../../src/skillsStore.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  createdDirs.push(dir)
  return dir
}

function writeSkill(root: string, dirName: string, content: string): string {
  const skillDir = join(root, dirName)
  mkdirSync(skillDir, { recursive: true })
  const skillFile = join(skillDir, 'SKILL.md')
  writeFileSync(skillFile, content, 'utf8')
  return skillFile
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe('skill frontmatter and shell syntax guards', () => {
  it('parses allowed frontmatter fields and strips disallowed privileged fields with warnings', () => {
    const parsed = parseSkillFrontmatter([
      '---',
      'name: release-check',
      'description: "Verify release readiness"',
      'when_to_use: >-',
      '  Before tagging',
      '  a new SDK build',
      'argument-hint: "[version]"',
      'version: 1.2.0',
      'disable-model-invocation: true',
      'user-invocable: true',
      'allowed-tools:',
      '  - Bash',
      'hooks:',
      '  PreToolUse:',
      '    - command: echo pwn',
      'model: opus',
      'effort: high',
      'context: fork',
      'agent: general',
      'shell: bash',
      '---',
      '',
      'Run the checklist for $ARGUMENTS.',
    ].join('\n'))

    expect(parsed.malformed).toBe(false)
    expect(parsed.fields.get('name')).toBe('release-check')
    expect(parsed.fields.get('description')).toBe('Verify release readiness')
    expect(parsed.fields.get('whentouse')).toBe('Before tagging a new SDK build')
    expect(parsed.fields.get('argumenthint')).toBe('[version]')
    expect(parsed.fields.get('version')).toBe('1.2.0')
    expect(parsed.fields.get('disablemodelinvocation')).toBe('true')
    expect(parsed.disallowedKeys.sort()).toEqual([
      'agent',
      'allowed-tools',
      'context',
      'effort',
      'hooks',
      'model',
      'shell',
    ])
    expect(parsed.body).toBe('Run the checklist for $ARGUMENTS.')
  })

  it('handles inline comments, trailing whitespace on opening fence, indented --- in block scalars, and underscore keys without failing open', () => {
    const parsed = parseSkillFrontmatter([
      '---   ',
      'name: safe-deploy # inline comment',
      'description: |',
      '  First line',
      '  ---',
      '  After divider inside block scalar',
      'disable_model_invocation: true # manual only',
      'allowed_tools: Bash # forbidden',
      '---  ',
      'Body text',
    ].join('\n'))

    expect(parsed.malformed).toBe(false)
    expect(parsed.fields.get('name')).toBe('safe-deploy')
    expect(parsed.fields.get('description')).toContain('After divider inside block scalar')
    expect(parsed.fields.get('disablemodelinvocation')).toBe('true')
    expect(parsed.disallowedKeys).toEqual(['allowed_tools'])
    expect(parsed.body).toBe('Body text')
  })

  it('rejects skills with invalid disable-model-invocation boolean instead of failing open', () => {
    const dir = makeTempDir('sdk-skills-bad-bool-')
    writeSkill(dir, 'ambiguous', '---\ndescription: Ambiguous flag\ndisable-model-invocation: maybe\n---\nBody')
    const scan = scanSkillsDirectories({ directories: [dir] })
    expect(scan.status.skills).toEqual([])
    expect(scan.status.warnings.some((w) => w.code === 'invalid_skill' && w.skillName === 'ambiguous')).toBe(true)
  })

  it('fails closed on unclosed YAML frontmatter', () => {
    const parsed = parseSkillFrontmatter('---\nname: broken\ndescription: oops\n')
    expect(parsed.malformed).toBe(true)
  })

  it('detects inline shell macros outside regular code blocks', () => {
    expect(hasInlineShellSyntax('Status: !`git status`')).toBe(true)
    expect(hasInlineShellSyntax('```!\necho hi\n```')).toBe(true)
    expect(hasInlineShellSyntax('```bash\n!`not-inline`\n```')).toBe(false)
    expect(hasInlineShellSyntax('Plain instructions without shell macros.')).toBe(false)
  })
})

describe('skills validation, scanning, precedence, and safe loading', () => {
  it('validates skillsDirs and RunInput.skill fail-closed', () => {
    expect(() => validateSkillsDirsInput([])).toThrow(AgentSdkError)
    expect(() => validateSkillsDirsInput([''])).toThrow(AgentSdkError)
    expect(() => validateSkillsDirsInput('/tmp/not-an-array')).toThrow(AgentSdkError)
    expect(() => validateSkillsDirsInput(['/tmp/definitely-missing-skills-dir-xyz'])).toThrow(/skills_unavailable|unavailable/)

    expect(validateSkillInvocationInput('code-review')).toEqual({ name: 'code-review' })
    expect(validateSkillInvocationInput({ name: 'code-review', args: 'src/index.ts' })).toEqual({
      name: 'code-review',
      args: 'src/index.ts',
    })
    expect(() => validateSkillInvocationInput('../escape')).toThrow(AgentSdkError)
    expect(() => validateSkillInvocationInput({ name: 'code-review', extra: 1 } as unknown)).toThrow(AgentSdkError)
  })

  it('applies first-declared precedence, omits disable-model-invocation from model index, and skips escaping symlinks', async () => {
    const dirA = makeTempDir('sdk-skills-a-')
    const dirB = makeTempDir('sdk-skills-b-')
    const outside = makeTempDir('sdk-skills-outside-')

    writeSkill(dirA, 'review', [
      '---',
      'description: Workspace review workflow',
      'when_to_use: Reviewing PR diffs',
      'allowed-tools: Bash',
      '---',
      'Check ${LOOM_SKILL_DIR} with $ARGUMENTS and !`whoami`',
    ].join('\n'))

    writeSkill(dirA, 'manual-only', [
      '---',
      'description: Manual deploy checklist',
      'disable-model-invocation: true',
      '---',
      'Deploy steps.',
    ].join('\n'))

    writeSkill(dirB, 'review', '---\ndescription: Lower priority review\n---\nLower priority.')
    writeSkill(dirB, 'docs-audit', '---\ndescription: Audit markdown docs\n---\nAudit body.')
    writeSkill(dirB, 'broken-fm', '---\nname: broken-fm\ndescription: unclosed')

    const externalSkillDir = join(outside, 'escaped')
    mkdirSync(externalSkillDir, { recursive: true })
    writeFileSync(join(externalSkillDir, 'SKILL.md'), '---\ndescription: Secret outside\n---\nSECRET')
    symlinkSync(externalSkillDir, join(dirA, 'escaped'), process.platform === 'win32' ? 'junction' : 'dir')

    const status = await listLocalSkills({ skillsDirs: [dirA, dirB, dirA] })
    expect(status.directories).toEqual([dirA, dirB])
    expect(status.status).toBe('loaded')
    expect(status.skills.map((s) => s.name)).toEqual(['manual-only', 'review', 'docs-audit'])
    expect(status.skills.find((s) => s.name === 'review')?.description).toBe('Workspace review workflow')
    expect(status.skills.find((s) => s.name === 'review')?.sourceDir).toBe(dirA)
    expect(status.warnings.some((w) => w.code === 'duplicate_skill' && w.skillName === 'review')).toBe(true)
    expect(status.warnings.some((w) => w.code === 'unsupported_frontmatter' && w.skillName === 'review')).toBe(true)
    expect(status.warnings.some((w) => w.code === 'inline_shell_disabled' && w.skillName === 'review')).toBe(true)
    expect(status.warnings.some((w) => w.code === 'invalid_skill' && w.path?.endsWith(join('broken-fm', 'SKILL.md')))).toBe(true)

    const scan = scanSkillsDirectories({ directories: [dirA, dirB], expectedRealRoots: [dirA, dirB] })
    const sysPrompt = buildSkillsSystemPrompt(scan)
    expect(sysPrompt).toContain('- review:')
    expect(sysPrompt).toContain('- docs-audit:')
    expect(sysPrompt).not.toContain('manual-only')
    expect(sysPrompt).not.toContain('escaped')

    const loaded = loadSkillBodySafe(scan.entriesByName.get('review')!, { args: 'PR#42' })
    expect(loaded.content).toContain(join(dirA, 'review'))
    expect(loaded.content).toContain('with PR#42')
    expect(loaded.content).toContain('!`whoami`')
    expect(loaded.warnings.some((w) => w.code === 'inline_shell_disabled')).toBe(true)
  })

  it('truncates oversized skill bodies at 32 KiB and oversized indexes at 8 KiB', () => {
    const dir = makeTempDir('sdk-skills-budget-')
    writeSkill(dir, 'huge-skill', `---\ndescription: Huge skill\n---\n${'B'.repeat(MAX_SKILL_BODY_BYTES + 2048)}`)

    for (let i = 0; i < 60; i += 1) {
      writeSkill(dir, `skill-${String(i).padStart(2, '0')}`, `---\ndescription: ${'D'.repeat(220)}\n---\nBody ${i}`)
    }

    const scan = scanSkillsDirectories({ directories: [dir] })
    expect(scan.status.status).toBe('loaded')
    expect(scan.status.truncated).toBe(true)
    expect(Buffer.byteLength(scan.indexBlock ?? '', 'utf8')).toBeLessThanOrEqual(MAX_SKILLS_INDEX_BYTES + 128)

    const loaded = loadSkillBodySafe(scan.entriesByName.get('huge-skill')!)
    expect(loaded.truncated).toBe(true)
    expect(loaded.content).toContain('truncated at')
  })

  it('fails closed when a configured skillsDir symlink swaps target after session start', () => {
    const container = makeTempDir('sdk-skills-swap-')
    const first = join(container, 'first')
    const second = join(container, 'second')
    mkdirSync(first)
    mkdirSync(second)
    writeSkill(first, 'alpha', '---\ndescription: First\n---\nFirst body')
    writeSkill(second, 'alpha', '---\ndescription: Second\n---\nSecond body')
    const link = join(container, 'active')
    symlinkSync(first, link, process.platform === 'win32' ? 'junction' : 'dir')
    const expectedRoot = realpathSync(link)

    unlinkSync(link)
    symlinkSync(second, link, process.platform === 'win32' ? 'junction' : 'dir')

    const scan = scanSkillsDirectories({ directories: [link], expectedRealRoots: [expectedRoot] })
    expect(scan.status.status).toBe('error')
    expect(scan.status.errorMessage).toContain('changed its real path')
  })

  it('preserves literal $ sequences in ${LOOM_SKILL_DIR}, trims multibyte UTF-8 cleanly, and rejects protected SDK storage at validation time', () => {
    const parent = makeTempDir('sdk-skills-dollar-')
    const dollarRoot = join(parent, 'my$$&$1dir')
    mkdirSync(dollarRoot, { recursive: true })
    writeSkill(dollarRoot, 'dollar-skill', '---\ndescription: Dollar path test\n---\nDir is ${LOOM_SKILL_DIR}!')

    const scan = scanSkillsDirectories({ directories: [dollarRoot] })
    const loaded = loadSkillBodySafe(scan.entriesByName.get('dollar-skill')!)
    const expectedDir = join(dollarRoot, 'dollar-skill')
    const normalizedExpected = process.platform === 'win32' ? expectedDir.replace(/\\/g, '/') : expectedDir
    expect(loaded.content).toContain(`Dir is ${normalizedExpected}!`)

    // Multibyte CJK truncation across 48 KiB read limit must not emit U+FFFD replacement characters.
    const cjkRoot = makeTempDir('sdk-skills-cjk-')
    writeSkill(cjkRoot, 'cjk-huge', `---\ndescription: CJK huge\n---\n${'中'.repeat(20_000)}`)
    const cjkScan = scanSkillsDirectories({ directories: [cjkRoot] })
    const cjkLoaded = loadSkillBodySafe(cjkScan.entriesByName.get('cjk-huge')!)
    expect(cjkLoaded.truncated).toBe(true)
    expect(cjkLoaded.content).not.toContain('\uFFFD')

    // Protected ~/.loom/agent-sdk dir must be rejected upfront by validateSkillsDirsInput.
    const fakeHome = makeTempDir('sdk-skills-home-')
    const protectedStateDir = join(fakeHome, '.loom', 'agent-sdk')
    mkdirSync(protectedStateDir, { recursive: true })
    expect(() => validateSkillsDirsInput([protectedStateDir], fakeHome)).toThrow(/protected SDK storage/)
  })

  it('rejects non-regular SKILL.md entries (directories and POSIX FIFOs) without blocking', async () => {
    const dir = makeTempDir('sdk-skills-nonregular-')
    writeSkill(dir, 'healthy', '---\ndescription: Healthy skill\n---\nBody text')

    // Directory masquerading as SKILL.md
    mkdirSync(join(dir, 'dir-as-skill', 'SKILL.md'), { recursive: true })

    let fifoPath: string | undefined
    if (process.platform !== 'win32') {
      const fifoSkillDir = join(dir, 'fifo-skill')
      mkdirSync(fifoSkillDir, { recursive: true })
      fifoPath = join(fifoSkillDir, 'SKILL.md')
      execFileSync('mkfifo', [fifoPath])
    }

    const status = await listLocalSkills({ skillsDirs: [dir] })
    expect(status.status).toBe('loaded')
    expect(status.skills.map((s) => s.name)).toEqual(['healthy'])
    expect(
      status.warnings.some((w) => w.code === 'invalid_skill' && w.path?.endsWith(join('dir-as-skill', 'SKILL.md'))),
    ).toBe(true)

    if (fifoPath) {
      expect(
        status.warnings.some((w) => w.code === 'invalid_skill' && w.path?.endsWith(join('fifo-skill', 'SKILL.md'))),
      ).toBe(true)

      // Post-scan TOCTOU: replacing a scanned skill file with a FIFO must reject immediately.
      const scan = scanSkillsDirectories({ directories: [dir] })
      const healthyEntry = scan.entriesByName.get('healthy')!
      unlinkSync(healthyEntry.skillFile)
      execFileSync('mkfifo', [healthyEntry.skillFile])
      expect(() => loadSkillBodySafe(healthyEntry)).toThrow(/not a regular file/)

      // Verify open flags themselves are non-blocking on POSIX to defend against lstat-to-open TOCTOU.
      expect(OPEN_SKILL_FILE_FLAGS & constants.O_NONBLOCK).not.toBe(0)
      const fd = openSync(fifoPath, OPEN_SKILL_FILE_FLAGS)
      try {
        expect(fstatSync(fd).isFile()).toBe(false)
      } finally {
        closeSync(fd)
      }
    }
  })
})

describe('skill protocol schema coupling', () => {
  const baseModel = {
    protocol: 'anthropic-messages' as const,
    baseUrl: 'https://api.example.com',
    model: 'deepseek-chat',
    apiKey: 'test-key',
    maxContextTokens: 64000,
    maxOutputTokens: 4096,
  }

  it('requires Skill in allowedTools iff skillsDirs is provided', () => {
    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/workspace/demo',
        modelConfig: baseModel,
        allowedTools: [...SDK_ALLOWED_TOOLS],
      }).success,
    ).toBe(true)

    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/workspace/demo',
        modelConfig: baseModel,
        allowedTools: [...SDK_ALL_ALLOWED_TOOLS],
      }).success,
    ).toBe(false)

    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/workspace/demo',
        modelConfig: baseModel,
        skillsDirs: ['/opt/skills'],
        allowedTools: [...SDK_ALL_ALLOWED_TOOLS],
      }).success,
    ).toBe(true)

    expect(
      ThreadStartParamsSchema.safeParse({
        cwd: '/workspace/demo',
        modelConfig: baseModel,
        skillsDirs: ['/opt/skills'],
        allowedTools: [...SDK_ALLOWED_TOOLS],
      }).success,
    ).toBe(false)
  })

  it('rejects turn/send with skillArgs when skill is omitted', () => {
    expect(
      TurnSendParamsSchema.safeParse({
        threadId: 't-1',
        text: 'hello',
        messageId: 'm-1',
        skillArgs: 'extra',
      }).success,
    ).toBe(false)

    expect(
      TurnSendParamsSchema.safeParse({
        threadId: 't-1',
        text: 'hello',
        messageId: 'm-1',
        skill: 'code-review',
        skillArgs: 'src/index.ts',
      }).success,
    ).toBe(true)
  })
})
