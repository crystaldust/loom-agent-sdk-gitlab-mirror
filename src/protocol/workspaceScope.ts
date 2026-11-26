import { z } from 'zod'

export const WorkspaceHistoryBindingSchema = z.object({
  containerWorkspaceRoot: z.string().refine(
    (path) => path.startsWith('/') && !path.startsWith('//') && !/[\x00-\x1f\x7f]/.test(path),
    'Expected a POSIX absolute path without control characters',
  ),
  hostWorkspaceSourceHash: z.string().regex(/^[0-9a-f]{64}$/),
  workspaceId: z.string().min(1).optional(),
}).strict()
export type WorkspaceHistoryBinding = z.infer<typeof WorkspaceHistoryBindingSchema>

export const WorkspaceBindingInputSchema = WorkspaceHistoryBindingSchema.extend({
  allowWorkspaceRebind: z.boolean().optional(),
})
export type WorkspaceBindingInput = z.infer<typeof WorkspaceBindingInputSchema>
