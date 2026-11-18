import { z } from 'zod/v3'

export const SealedAuthPayloadSchema = z.object({
  service: z.string().min(1),
  userId: z.string().min(1),
  credentialId: z.string().uuid(),
  token: z.string().min(1),
}).strict()
export type SealedAuthPayload = z.infer<typeof SealedAuthPayloadSchema>

export interface AuthStorePlatform {
  // Optional lock-free preparation must enforce the same native directory
  // ownership and ACL policy as withExclusiveLock. Without it, use the lock.
  ensurePrivateDirectory?(path: string): Promise<void>
  // Implement with the platform OS lock on this stable independent file.
  // Create/validate its final parent directory with the current user's private
  // permissions before opening the lock. The store prepares ancestors only.
  // Never delete/replace it or use elapsed time to steal a live process's lock.
  withExclusiveLock<T>(lockPath: string, action: () => Promise<T>): Promise<T>
  commitAtomically(path: string, serialized: Buffer, create: boolean): Promise<void>
  seal(payload: SealedAuthPayload): Promise<string>
  unseal(sealedCredential: string): Promise<unknown>
}
