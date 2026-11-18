import { z } from "zod"

/** Legacy SSH command paths retain their existing POSIX-only contract. */
export const RemotePosixPathSchema = z.string().min(1).max(4096).refine(
  value => value.startsWith("/") && !value.includes("\0") && !value.includes("\\"),
  "Expected an absolute remote POSIX path",
)
const nativePosixPath = z.string().min(1).max(4096).refine(
  value => value.startsWith("/") && !value.includes("\0"),
  "Expected an absolute remote POSIX path without NUL characters",
)
export const RemoteWindowsPathSchema = z.string().min(3).max(4096).refine(
  value => /^[A-Za-z]:[/\\]/.test(value) && !value.includes("\0"),
  "Expected an absolute Windows drive path without NUL characters",
)
export const RemoteAbsolutePathSchema = z.union([nativePosixPath, RemoteWindowsPathSchema])
export const WindowsSidSchema = z.string().max(184).regex(/^S-1-\d+(?:-\d+){1,15}$/, "Expected a Windows SID")

export const LinuxRemoteDirectoryIdentitySchema = z.object({
  platform: z.literal("linux").optional(),
  uid: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  remoteCwd: nativePosixPath,
}).strict()
export const WindowsRemoteDirectoryIdentitySchema = z.object({
  platform: z.literal("win32"), sid: WindowsSidSchema, remoteCwd: RemoteWindowsPathSchema,
}).strict()
export const RemoteDirectoryIdentitySchema = z.union([
  LinuxRemoteDirectoryIdentitySchema, WindowsRemoteDirectoryIdentitySchema,
])
export type RemoteDirectoryIdentity = z.infer<typeof RemoteDirectoryIdentitySchema>
