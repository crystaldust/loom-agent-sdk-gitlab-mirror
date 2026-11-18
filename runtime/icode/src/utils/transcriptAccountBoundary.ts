import { AuthBindingSchema, AuthIdentitySchema, AuthServiceSchema } from '@loom/host-protocol/auth-store/v1'

// Older transcript metadata remains readable. Local history is shared across
// logins; only live requests use the revocable runtime binding.
const accountBindingSchema = AuthIdentitySchema.pick({ userId: true }).extend({ service: AuthServiceSchema }).strict()
export type TranscriptAccountBinding = typeof accountBindingSchema._type

export function currentTranscriptAccountBinding(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): TranscriptAccountBinding | undefined {
  if (platform !== 'darwin' && platform !== 'win32' || !env.LOOM_INTERNAL_AUTH_BINDING) return undefined
  AuthBindingSchema.parse(JSON.parse(env.LOOM_INTERNAL_AUTH_BINDING))
  return accountBindingSchema.parse({ service: env.LOOM_SERVER_URL, userId: env.ICODE_USER_ID })
}
