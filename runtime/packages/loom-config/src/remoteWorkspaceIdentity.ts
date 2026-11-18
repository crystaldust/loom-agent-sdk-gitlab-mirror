import { createHash } from "node:crypto"
import { win32 } from "node:path"
import { RemoteDirectoryIdentitySchema, type RemoteDirectoryIdentity } from "@loom/host-protocol/data"
import { buildWorkspaceCreatePayload, type AdeWorkspaceCreateCtx } from "./adeWorkspace"

/** The caller supplies the canonical path and fingerprint verified on the SSH connection. */
export type RemoteWorkspaceIdentityInput = {
  accountIdentity: string
  hostKeyFingerprint: string
} & RemoteDirectoryIdentity

function validateRemoteIdentity(input: RemoteWorkspaceIdentityInput): RemoteDirectoryIdentity {
  if (!input.accountIdentity.trim()) throw new Error("Remote account identity is required")
  if (!input.hostKeyFingerprint.trim()) throw new Error("Verified SSH host fingerprint is required")
  return RemoteDirectoryIdentitySchema.parse({
    remoteCwd: input.remoteCwd,
    ...(input.platform === undefined ? {} : { platform: input.platform }),
    ...("uid" in input ? { uid: input.uid } : {}),
    ...("sid" in input ? { sid: input.sid } : {}),
  })
}

export function buildRemoteWorkspaceIdentity(input: RemoteWorkspaceIdentityInput): Pick<AdeWorkspaceCreateCtx, "projectKey" | "cwd" | "cwdBasename"> {
  const directory = validateRemoteIdentity(input)
  const prefix = directory.platform === "win32" ? "ssh-directory-win32-v1" : "ssh-directory-v1"
  const serialized = JSON.stringify([prefix, input.accountIdentity, input.hostKeyFingerprint,
    directory.platform === "win32" ? directory.sid : directory.uid, directory.remoteCwd])
  return {
    projectKey: `${prefix}-${createHash("sha256").update(serialized).digest("hex")}`,
    cwd: directory.remoteCwd,
    cwdBasename: directory.platform === "win32"
      ? win32.basename(directory.remoteCwd) || win32.parse(directory.remoteCwd).root
      : directory.remoteCwd.split("/").filter(Boolean).at(-1) ?? "/",
  }
}

export function buildRemoteWorkspaceCreatePayload(
  input: RemoteWorkspaceIdentityInput & Pick<AdeWorkspaceCreateCtx, "userId" | "adeId" | "projectId">,
): Record<string, unknown> {
  const identity = buildRemoteWorkspaceIdentity(input)
  return buildWorkspaceCreatePayload({
    ...identity, userId: input.userId, adeId: input.adeId, projectId: input.projectId,
    remoteWorkspace: input.platform === "win32"
      ? { hostKeyFingerprint: input.hostKeyFingerprint, platform: "win32", sid: input.sid }
      : { hostKeyFingerprint: input.hostKeyFingerprint, uid: input.uid },
  })
}
