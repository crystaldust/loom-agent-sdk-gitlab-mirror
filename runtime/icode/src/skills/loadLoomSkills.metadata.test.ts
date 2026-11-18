import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { homedir, tmpdir } from 'os'
import { join } from 'path'

const isolatedHome = process.env.LOOM_TEST_SKILL_METADATA_HOME

if (isolatedHome) {
  registerMetadataTests(isolatedHome)
} else {
  it('checks real skill loading in a process with an isolated user home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'loom-skill-metadata-home-'))
    const home = join(root, 'home')
    await mkdir(home)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      LOOM_CONFIG_DIR: join(home, '.loom'),
      LOOM_TEST_SKILL_METADATA_HOME: home,
    }
    delete env.LOOM_EXTRA_SKILL_DIRS
    try {
      // Bun caches os.homedir() at startup, so setting HOME inside a test is insufficient.
      const result = spawnSync(process.execPath, ['test', import.meta.path], {
        env,
        encoding: 'utf8',
        timeout: 30_000,
      })
      if (result.status !== 0) {
        throw new Error(
          `Isolated metadata tests failed: ${result.error ?? result.status}\n${result.stdout}\n${result.stderr}`,
        )
      }
      expect(result.status).toBe(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 40_000)
}

function registerMetadataTests(userDir: string): void {
  let fixtureRoot: string
  let projectDir: string
  let loader: typeof import('./loadLoomSkills.js')
  let buildHeadlessCommandPool: typeof import('../cli/print.js').buildHeadlessCommandPool

  beforeEach(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), 'loom-skill-metadata-'))
    projectDir = join(fixtureRoot, 'project')
    await mkdir(projectDir, { recursive: true })
    expect(homedir()).toBe(userDir)
    await rm(join(userDir, '.loom', 'skills'), { recursive: true, force: true })
    loader = await import('./loadLoomSkills.js')
    buildHeadlessCommandPool = (await import('../cli/print.js')).buildHeadlessCommandPool
  })

  afterEach(async () => {
    await rm(fixtureRoot, { recursive: true, force: true })
  })

  async function writeSkill(
    root: string,
    directory: string,
    metadata: string,
  ): Promise<string> {
    const skillDir = join(root, '.loom', 'skills', directory)
    await mkdir(skillDir, { recursive: true })
    const file = join(skillDir, 'SKILL.md')
    await writeFile(file, `---\n${metadata}\n---\nFixture body from ${directory}.\n`)
    return file
  }

  describe('Skill metadata boundary', () => {
    it('loads legacy numeric metadata into the headless command pool as strings', async () => {
      await writeSkill(projectDir, 'legacy', 'name: 2\ndescription: 2')

      const commands = await loader.getLoomSkillCommands(projectDir)
      const pool = buildHeadlessCommandPool(commands, [])

      expect(pool).toHaveLength(1)
      expect(pool[0]?.name).toBe('2')
      expect(pool[0]?.description).toBe('2')
      expect(loader.getLastLoomSkillLoadErrors()).toEqual([])
    })

    it.each([
      ['plain string', 'name: hello', 'hello'],
      ['quoted number', 'name: "2"', '2'],
      ['quoted boolean', 'name: "false"', 'false'],
      ['whitespace string', 'name: "  hello  "', '  hello  '],
      ['integer', 'name: 2', '2'],
      ['fraction', 'name: -2.5', '-2.5'],
      ['zero', 'name: 0', '0'],
      ['true', 'name: true', 'true'],
      ['false', 'name: false', 'false'],
      ['missing', '', 'fallback'],
      ['null', 'name: null', 'fallback'],
      ['empty YAML value', 'name:', 'fallback'],
      ['empty string', 'name: ""', 'fallback'],
    ])('normalizes %s names before exposing commands and extras', async (_case, metadata, expected) => {
      await writeSkill(projectDir, 'fallback', metadata)

      const commands = await loader.getLoomSkillCommands(projectDir)

      expect(commands).toHaveLength(1)
      expect(commands[0]?.name).toBe(expected)
      expect(loader.getLoomSkillScope(expected)).toBe('project')
      expect(Object.keys(loader.getAllLoomSkillExtras())).toEqual([expected])
      expect(loader.getLastLoomSkillLoadErrors()).toEqual([])
    })

    it.each([
      ['array', '[one, two]'],
      ['object', '{nested: value}'],
      ['positive infinity', '.inf'],
      ['negative infinity', '-.inf'],
      ['NaN', '.nan'],
    ])('isolates a skill with a %s name and reports its file and field', async (_case, value) => {
      const file = await writeSkill(projectDir, 'invalid', `name: ${value}`)
      await writeSkill(projectDir, 'healthy', 'name: healthy')

      const commands = await loader.getLoomSkillCommands(projectDir)

      expect(commands.map(command => command.name)).toEqual(['healthy'])
      expect(Object.keys(loader.getAllLoomSkillExtras())).toEqual(['healthy'])
      expect(loader.getLastLoomSkillLoadErrors()).toEqual([
        expect.objectContaining({
          skillName: 'invalid',
          source: 'loom',
          file,
          message: expect.stringContaining('name'),
        }),
      ])
    })

    it.each([
      ['missing', '', ''],
      ['null', 'description: null', ''],
      ['empty string', 'description: ""', ''],
      ['trimmed string', 'description: "  hello  "', 'hello'],
      ['whitespace string', 'description: "   "', ''],
      ['quoted number', 'description: "2"', '2'],
      ['integer', 'description: 2', '2'],
      ['fraction', 'description: -2.5', '-2.5'],
      ['zero', 'description: 0', '0'],
      ['true', 'description: true', 'true'],
      ['false', 'description: false', 'false'],
    ])('normalizes %s descriptions using the shared string semantics', async (_case, metadata, expected) => {
      await writeSkill(projectDir, 'sample', `name: sample\n${metadata}`)

      const commands = await loader.getLoomSkillCommands(projectDir)

      expect(commands).toHaveLength(1)
      expect(commands[0]?.description).toBe(expected)
      expect(loader.getLastLoomSkillLoadErrors()).toEqual([])
    })

    it.each([
      ['array', '[one, two]'],
      ['object', '{nested: value}'],
      ['positive infinity', '.inf'],
      ['negative infinity', '-.inf'],
      ['NaN', '.nan'],
    ])('keeps a skill with a %s description and reports the omitted field', async (_case, value) => {
      const file = await writeSkill(projectDir, 'sample', `name: sample\ndescription: ${value}`)

      const commands = await loader.getLoomSkillCommands(projectDir)

      expect(commands).toHaveLength(1)
      expect(commands[0]?.name).toBe('sample')
      expect(commands[0]?.description).toBe('')
      expect(loader.getLastLoomSkillLoadErrors()).toEqual([
        expect.objectContaining({
          skillName: 'sample',
          source: 'loom',
          file,
          message: expect.stringContaining('description'),
        }),
      ])
    })

    it('lets a project numeric name override the same user string name and extras', async () => {
      await writeSkill(projectDir, 'project-numeric', 'name: 2\ndescription: project')
      await writeSkill(userDir, 'user-string', 'name: "2"\ndescription: user')

      const commands = await loader.getLoomSkillCommands(projectDir)

      expect(commands).toHaveLength(1)
      expect(commands[0]?.name).toBe('2')
      expect(commands[0]?.description).toBe('project')
      expect(loader.getLoomSkillExtras('2')?.scope).toBe('project')
      expect(Object.keys(loader.getAllLoomSkillExtras())).toEqual(['2'])
      expect(loader.getLastLoomSkillLoadErrors()).toEqual([])
    })
  })
}
