import { z } from 'zod'
import { AuthStoreCommandSchema, AuthStoreErrorSchema, PrivateAuthStoreResponseSchema, PublicAuthSnapshotSchema } from './index.js'

// These frames belong exclusively to the trusted private authentication pipe.
// Public host events must use AuthStoreEventFrameSchema, never the output union.
export const AuthStoreRequestFrameSchema = z.object({
  type: z.literal('request'),
  id: z.string().uuid(),
  command: AuthStoreCommandSchema,
}).strict()
export type AuthStoreRequestFrame = z.infer<typeof AuthStoreRequestFrameSchema>

export const AuthStoreResponseFrameSchema = z.object({
  type: z.literal('response'),
  id: z.string().uuid(),
  response: PrivateAuthStoreResponseSchema,
}).strict()
export type AuthStoreResponseFrame = z.infer<typeof AuthStoreResponseFrameSchema>

export const AuthStoreEventFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('changed'), snapshot: PublicAuthSnapshotSchema }).strict(),
  z.object({ type: z.literal('storeError'), error: AuthStoreErrorSchema }).strict(),
])
export type AuthStoreEventFrame = z.infer<typeof AuthStoreEventFrameSchema>
export const AuthStoreOutputFrameSchema = z.union([AuthStoreResponseFrameSchema, AuthStoreEventFrameSchema])
export type AuthStoreOutputFrame = z.infer<typeof AuthStoreOutputFrameSchema>
