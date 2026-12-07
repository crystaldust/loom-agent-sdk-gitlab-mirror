import { z } from 'zod'

const envelope = {
  schemaVersion: z.literal(1),
  title: z.string().optional(),
  summary: z.string().optional(),
}

const createProject = z.strictObject({
  ...envelope,
  kind: z.literal('host-action.create-project'),
  payload: z.strictObject({
    name: z.string().trim(),
    description: z.string().trim().optional(),
    type: z.enum(['local', 'collaborative']).optional(),
    owner: z.string().trim().optional(),
    appName: z.string().trim().optional(),
  }),
})

const identifier = z.string().trim().min(1)
export const projectLocatorSchema = z.strictObject({
  projectId: identifier.optional(),
  projectName: identifier.optional(),
}).refine(locator => Boolean(locator.projectId || locator.projectName), 'Provide a project ID or name')

const enterProject = z.strictObject({
  ...envelope,
  kind: z.literal('host-action.enter-project'),
  payload: projectLocatorSchema,
})

const deleteProject = z.strictObject({
  ...envelope,
  kind: z.literal('host-action.delete-project'),
  payload: projectLocatorSchema,
})

export const platformProjectActionKinds: ReadonlySet<string> = new Set([
  createProject.shape.kind.value, enterProject.shape.kind.value, deleteProject.shape.kind.value,
])

const moduleFields = { moduleId: identifier.optional(), moduleName: identifier.optional() }
const skillFields = { skillId: identifier.optional(), skillTitle: identifier.optional() }
const hasModule = (value: { moduleId?: string; moduleName?: string }) => Boolean(value.moduleId || value.moduleName)
const hasSkill = (value: { skillId?: string; skillTitle?: string }) => Boolean(value.skillId || value.skillTitle)
const moduleLocator = z.strictObject(moduleFields).refine(hasModule, 'Provide a module ID or name')
// Models may carry moduleName into edit-skill from nearby actions. Keep the v1 edit locator.
const editSkillLocator = z.strictObject({ ...skillFields, moduleName: identifier.optional() })
  .refine(hasSkill, 'Provide a skill ID or title')
  .transform(({ moduleName: _moduleName, ...locator }) => locator)

const dialogActions = [
  deleteProject,
  z.strictObject({ ...envelope, kind: z.literal('host-action.import-module'), payload: z.strictObject({
    hint: z.string().optional(), preferredProductId: identifier.optional(),
  }) }),
  z.strictObject({ ...envelope, kind: z.literal('host-action.delete-module'), payload: moduleLocator }),
  z.strictObject({ ...envelope, kind: z.literal('host-action.import-skill'), payload: z.strictObject({
    ...moduleFields, hint: z.string().optional(),
  }).refine(hasModule, 'Provide a module ID or name') }),
  z.strictObject({ ...envelope, kind: z.literal('host-action.delete-skill'), payload: z.strictObject({
    ...skillFields, moduleName: identifier.optional(),
  }).refine(hasSkill, 'Provide a skill ID or title') }),
  z.strictObject({ ...envelope, kind: z.literal('host-action.create-skill'), payload: z.strictObject({
    title: identifier, description: z.string().optional(), device: identifier,
  }) }),
  z.strictObject({ ...envelope, kind: z.literal('host-action.edit-skill'), payload: editSkillLocator }),
] as const

export const dialogActionSchema = z.discriminatedUnion('kind', dialogActions)
const singleActions = [createProject, enterProject, ...dialogActions] as const
const hostAction = z.discriminatedUnion('kind', singleActions)
export const hostActionKinds = singleActions.map(action => action.shape.kind.value)

export const hostActionResultSchema = z.discriminatedUnion('kind', [...singleActions, z.strictObject({
  ...envelope,
  kind: z.literal('host-action.batch'),
  actions: z.array(hostAction).min(1).max(5),
})])

export type ProjectLocator = z.infer<typeof projectLocatorSchema>
export type DialogAction = z.infer<typeof dialogActionSchema>
export type HostActionInput = z.input<typeof hostActionResultSchema>
export type HostActionResult = z.infer<typeof hostActionResultSchema>

export function readHostActionResult(data: unknown, allowedHostActions: ReadonlySet<string>): HostActionResult | undefined {
  const parsed = hostActionResultSchema.safeParse(data)
  if (!parsed.success) return undefined
  const result = parsed.data
  const actions = result.kind === 'host-action.batch' ? result.actions : [result]
  return actions.every(action => allowedHostActions.has(action.kind)) ? result : undefined
}
