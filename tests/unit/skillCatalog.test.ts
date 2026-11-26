import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { scanSkillCatalog } from '../../src/skillCatalog.js'
import { listLocalSkills } from '../../src/skillsStore.js'

afterEach(() => vi.unstubAllGlobals())

it('can cancel an isolated catalog request while the worker is waiting', async () => {
  vi.stubGlobal('__LOOM_SKILL_CATALOG_WORKER_SOURCE__', 'setInterval(() => {}, 10_000)')
  const controller = new AbortController()
  const pending = scanSkillCatalog({ skillsDirs: [process.cwd()], signal: controller.signal })
  await Promise.resolve()
  controller.abort()
  await expect(pending).rejects.toMatchObject({ code: 'skills_unavailable', message: 'Skill catalog scan cancelled' })
})

it('captures the caller cwd and keeps original directory spellings and order', async () => {
  vi.stubGlobal('__LOOM_SKILL_CATALOG_WORKER_SOURCE__', `
    const { workerData, parentPort } = require('node:worker_threads');
    const { resolve } = require('node:path');
    parentPort.postMessage({ status: {
      raw: workerData.skillsDirs,
      directories: workerData.absoluteDirectories ?? workerData.skillsDirs.map(dir => resolve(dir)),
    } });
  `)
  const original = process.cwd()
  const next = mkdtempSync(join(tmpdir(), 'loom-catalog-cwd-'))
  const dirs = ['second/skills', 'first/skills']
  try {
    const scan = scanSkillCatalog({ skillsDirs: dirs })
    process.chdir(next)
    await expect(scan).resolves.toMatchObject({ raw: dirs, directories: dirs.map(dir => resolve(original, dir)) })
  } finally {
    process.chdir(original)
    rmSync(next, { recursive: true, force: true })
  }
})

it('uses the absolute snapshots for validation and retains first-directory priority', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'loom-catalog-priority-')))
  try {
    const directories = ['first', 'second'].map(name => join(root, name))
    for (const directory of directories) {
      mkdirSync(join(directory, 'repeated'), { recursive: true })
      writeFileSync(join(directory, 'repeated', 'SKILL.md'), '---\nname: repeated\ndescription: Test duplicate\n---\nRead.')
    }
    const status = await listLocalSkills({ skillsDirs: ['unresolved-first', 'unresolved-second'] }, root, directories)
    expect(status.directories).toEqual(directories)
    expect(status.skills.map(skill => skill.sourceDir)).toEqual([directories[0]])
    expect(status.warnings).toContainEqual(expect.objectContaining({ code: 'duplicate_skill' }))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform !== 'win32')('keeps the original Windows namespace diagnostics with an absolute snapshot', async () => {
  await expect(listLocalSkills({ skillsDirs: [String.raw`  \\fixture-host\share`] }, undefined, [process.cwd()]))
    .rejects.toMatchObject({
      code: 'skills_unavailable',
      message: expect.stringContaining('Windows network and device namespace paths are unavailable'),
    })
})
