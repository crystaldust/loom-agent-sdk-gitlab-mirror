import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'

export type SkillRestriction = 'unavailable' | 'blocked'
export type DiagramSkillRestrictions = Record<string, SkillRestriction>

const catalogFilename = 'cethik_skills_cascade.json'
const maxCatalogBytes = 1024 * 1024
const skill = z.object({
  id: z.string(),
  availability: z.enum(['available', 'unavailable']),
  composition: z.object({ componentSkillIds: z.array(z.string()).nullable() }).nullish(),
})
const skillsByLevel = z.object({ basic: z.array(skill), composite: z.array(skill), business: z.array(skill) })
const catalog = z.object({
  deviceModels: z.array(z.object({ id: z.string(), skillsByLevel })),
  exampleDevices: z.array(z.object({ id: z.string(), modelId: z.string() })),
  platform: z.object({ skillsByLevel }).optional(),
})
const moduleCatalog = z.object({
  modules: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    skills: z.array(z.object({
      id: z.string().min(1), name: z.string().min(1), requires: z.array(z.string().min(1)),
    })),
  })),
})

function restrictionsForGroup(levels: z.infer<typeof skillsByLevel>): Map<string, SkillRestriction> {
  const restrictions = new Map<string, SkillRestriction>()
  for (const level of ['basic', 'composite', 'business'] as const) {
    const restrictedAtLevel = new Map<string, SkillRestriction>()
    for (const entry of levels[level]) {
      const unavailable = entry.availability === 'unavailable'
      const blocked = entry.composition?.componentSkillIds?.some(id => restrictions.has(id))
      if (unavailable || blocked) {
        restrictedAtLevel.set(entry.id, unavailable ? 'unavailable' : 'blocked')
      }
    }
    for (const [id, status] of restrictedAtLevel) restrictions.set(id, status)
  }
  return restrictions
}

export function readDiagramSkillRestrictions(directory: string): DiagramSkillRestrictions | undefined {
  try {
    // The SDK already resolved the session's directory. Keep this read inside that root.
    const file = realpathSync(join(directory, catalogFilename))
    const rel = relative(directory, file)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error('Catalog is outside domainKnowledgeDir')
    }
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > maxCatalogBytes) throw new Error('Invalid catalog file')
      const buffer = Buffer.alloc(stat.size + 1)
      let length = 0
      while (length < buffer.length) {
        const read = readSync(fd, buffer, length, buffer.length - length, null)
        if (read === 0) break
        length += read
      }
      if (length > stat.size) throw new Error('Catalog changed while reading')
      const data: unknown = JSON.parse(buffer.toString('utf8', 0, length))
      const legacy = catalog.safeParse(data)
      if (!legacy.success) {
        moduleCatalog.parse(data)
        // Module catalogs declare dependencies without device availability.
        return {}
      }
      const { deviceModels, exampleDevices, platform } = legacy.data
      const models = new Map(deviceModels.map(model => [model.id, restrictionsForGroup(model.skillsByLevel)]))
      const restrictions = platform ? restrictionsForGroup(platform.skillsByLevel) : new Map<string, SkillRestriction>()
      for (const model of models.values()) {
        for (const [id, status] of model) restrictions.set(id, status)
      }
      for (const device of exampleDevices) {
        for (const [id, status] of models.get(device.modelId) ?? []) restrictions.set(`${device.id}.${id}`, status)
      }
      return Object.fromEntries(restrictions)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('ELECTRON_DIAGRAM_CATALOG_UNAVAILABLE: cannot read skill availability from the configured domain knowledge directory')
    }
    return undefined
  }
}
