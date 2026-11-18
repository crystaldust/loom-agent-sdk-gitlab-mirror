import { z } from "zod"

export const AUTH_STORE_PROTOCOL_VERSION = 1
// Storage and read shape remain v1. Writer v2 requires store-bound logout.
export const AUTH_STORE_WRITER_VERSION = 2

const UuidSchema = z.string().uuid()
export const AuthRevisionSchema = z.string().regex(/^(0|[1-9][0-9]*)$/, "Expected a canonical unsigned decimal revision")
export const AuthVersionSchema = z.object({ storeId: UuidSchema, revision: AuthRevisionSchema }).strict()
export type AuthVersion = z.infer<typeof AuthVersionSchema>
export const AuthBindingSchema = z.object({ storeId: UuidSchema, authEpoch: UuidSchema, credentialId: UuidSchema }).strict()
export type AuthBinding = z.infer<typeof AuthBindingSchema>

// URL identity preserves deployment path case and explicit ports. Normalize at entry,
// then require the canonical representation in records and private contexts.
export function normalizeAuthService(input: string): string {
  const url = new URL(input)
  const authority = input.match(/^[A-Za-z]+:\/\/([^/?#]+)/)?.[1]
  if (!/^(http:|https:)$/.test(url.protocol) || !authority || authority.includes("@") || input.includes("?") || input.includes("#")) {
    throw new Error("Auth service requires HTTP(S) without user information, query or fragment")
  }
  const explicitPort = authority.match(/:([0-9]+)$/)?.[1]
  const port = explicitPort === undefined ? "" : `:${Number(explicitPort)}`
  return `${url.protocol}//${url.hostname}${port}${url.pathname}`.replace(/\/+$/, "")
}

export const AuthServiceSchema = z.string().min(1).refine((input) => {
  try { return normalizeAuthService(input) === input } catch { return false }
}, "Expected a normalized HTTP(S) service address")

export const AuthIdentitySchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().optional(),
  username: z.string().optional(),
}).strict()
export type AuthIdentity = z.infer<typeof AuthIdentitySchema>
export const AuthSourceClientSchema = z.enum(["loom-cli", "loomx", "vscode", "intellij", "visual-studio"])
export const AuthChangeReasonSchema = z.enum(["initialize", "login", "migration", "logout", "switchService", "credentialInvalidated"])
export const AuthChangeSchema = z.object({
  reason: AuthChangeReasonSchema,
  sourceClient: AuthSourceClientSchema,
  operationId: UuidSchema,
  changedAt: z.string().datetime({ offset: true }),
}).strict()
export type AuthChange = z.infer<typeof AuthChangeSchema>

export const AuthStoreVersionHeaderSchema = z.object({
  schemaVersion: z.number().int().positive().safe(),
  minimumReaderVersion: z.number().int().positive().safe(),
  minimumWriterVersion: z.number().int().positive().safe(),
}).passthrough()

export function getAuthStoreCompatibility(header: z.infer<typeof AuthStoreVersionHeaderSchema>) {
  const readable = header.schemaVersion === AUTH_STORE_PROTOCOL_VERSION && header.minimumReaderVersion <= AUTH_STORE_PROTOCOL_VERSION
  return { readable, writable: readable && header.minimumWriterVersion <= AUTH_STORE_WRITER_VERSION }
}

const common = {
  schemaVersion: z.literal(1),
  minimumReaderVersion: z.number().int().positive().safe(),
  minimumWriterVersion: z.number().int().positive().safe(),
  ...AuthVersionSchema.shape,
  authEpoch: UuidSchema,
  change: AuthChangeSchema,
}
const inactive = {
  service: AuthServiceSchema.optional(),
  identity: z.never().optional(),
  credentialId: z.never().optional(),
  sealedCredential: z.never().optional(),
  token: z.never().optional(),
}
const active = {
  service: AuthServiceSchema,
  identity: AuthIdentitySchema,
  credentialId: UuidSchema,
}

// Preserve additive storage metadata for a compatible writer. The writer must check
// the version header before parsing/mutating and retain this metadata on commits.
export const AuthStoreRecordSchema = z.discriminatedUnion("state", [
  z.object({ ...common, ...inactive, state: z.literal("uninitialized") }).passthrough(),
  z.object({ ...common, ...active, state: z.literal("active"), sealedCredential: z.string().min(1), token: z.never().optional() }).passthrough(),
  z.object({ ...common, ...inactive, state: z.literal("signedOut") }).passthrough(),
  z.object({ ...common, ...inactive, state: z.literal("invalidated") }).passthrough(),
])
export type AuthStoreRecord = z.infer<typeof AuthStoreRecordSchema>

export const PublicAuthSnapshotSchema = z.discriminatedUnion("state", [
  z.object({ ...common, state: z.literal("uninitialized"), service: AuthServiceSchema.optional() }).strict(),
  z.object({ ...common, ...active, state: z.literal("active") }).strict(),
  z.object({ ...common, state: z.literal("signedOut"), service: AuthServiceSchema.optional() }).strict(),
  z.object({ ...common, state: z.literal("invalidated"), service: AuthServiceSchema.optional() }).strict(),
])
export type PublicAuthSnapshot = z.infer<typeof PublicAuthSnapshotSchema>

export function projectPublicAuthSnapshot(record: AuthStoreRecord): PublicAuthSnapshot {
  const projection = {
    schemaVersion: record.schemaVersion,
    minimumReaderVersion: record.minimumReaderVersion,
    minimumWriterVersion: record.minimumWriterVersion,
    storeId: record.storeId,
    revision: record.revision,
    authEpoch: record.authEpoch,
    change: record.change,
    ...(record.service === undefined ? {} : { service: record.service }),
  }
  if (record.state === "active") {
    return PublicAuthSnapshotSchema.parse({ ...projection, state: record.state, service: record.service, identity: record.identity, credentialId: record.credentialId })
  }
  return PublicAuthSnapshotSchema.parse({ ...projection, state: record.state })
}

// Trusted host-only private pipe payload. Never attach to UI events or RPC logs.
export const AuthContextSchema = z.object({
  version: AuthVersionSchema,
  authEpoch: UuidSchema,
  ...active,
  token: z.string().min(1),
}).strict()
export type AuthContext = z.infer<typeof AuthContextSchema>
export const AuthCandidateSchema = z.object({
  service: AuthServiceSchema,
  identity: AuthIdentitySchema,
  token: z.string().min(1),
}).strict()

export const MigrationCandidateSummarySchema = z.object({
  candidateId: UuidSchema,
  service: AuthServiceSchema,
  identity: AuthIdentitySchema.optional(),
  sources: z.array(AuthSourceClientSchema).nonempty(),
  verification: z.enum(["verified", "invalid", "unverified"]),
}).strict()

export const AuthRecoverySchema = z.discriminatedUnion('reason', [
  z.object({ reason: z.literal('store_missing'), fingerprint: z.literal('missing') }).strict(),
  z.object({ reason: z.literal('store_corrupt'), fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
])
export type AuthRecovery = z.infer<typeof AuthRecoverySchema>

export const AUTH_STORE_COMMANDS = ["capabilities", "initializeOrRead", "readSnapshot", "acquireContext", "commitLogin", "logout", "switchService", "invalidate", "subscribe", "queryOperation", "inspectRecovery", "recoverStore"] as const
export const AuthStoreCapabilitiesSchema = z.object({
  protocolVersion: z.literal(1),
  readerVersion: z.literal(1),
  writerVersion: z.literal(AUTH_STORE_WRITER_VERSION),
  commands: z.array(z.enum(AUTH_STORE_COMMANDS)),
}).strict()
export const AuthInvalidationEvidenceSchema = z.object({
  domain: AuthServiceSchema,
  source: z.enum(["identityEndpoint", "verifiedLoomAuthFailure"]),
  reason: z.enum(["unauthenticated", "accountDisabled"]),
}).strict()
// A retry only looks up its receipt. An expired receipt must never turn an old
// login/logout into a new mutation against a later account or service.
const mutation = { operationId: UuidSchema, sourceClient: AuthSourceClientSchema, attempt: z.enum(["initial", "retry"]) }
export const AuthStoreCommandSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("capabilities") }).strict(),
  z.object({ command: z.literal("initializeOrRead") }).strict(),
  z.object({ command: z.literal("readSnapshot") }).strict(),
  z.object({ command: z.literal("acquireContext"), expectedVersion: AuthVersionSchema }).strict(),
  z.object({ command: z.literal("commitLogin"), ...mutation, expectedVersion: AuthVersionSchema, candidate: AuthCandidateSchema }).strict(),
  z.object({ command: z.literal("logout"), ...mutation, expectedStoreId: UuidSchema }).strict(),
  z.object({ command: z.literal("switchService"), ...mutation, expectedVersion: AuthVersionSchema, service: AuthServiceSchema }).strict(),
  z.object({ command: z.literal("invalidate"), ...mutation, expectedBinding: AuthBindingSchema, evidence: AuthInvalidationEvidenceSchema }).strict(),
  z.object({ command: z.literal("subscribe"), afterVersion: AuthVersionSchema.optional() }).strict(),
  z.object({ command: z.literal("queryOperation"), operationId: UuidSchema }).strict(),
  z.object({ command: z.literal('inspectRecovery') }).strict(),
  z.object({ command: z.literal('recoverStore'), ...mutation, expectedRecovery: AuthRecoverySchema }).strict(),
])
export type AuthStoreCommand = z.infer<typeof AuthStoreCommandSchema>

export const AUTH_STORE_ERROR_CODES = [
  "store_missing", "store_corrupt", "unsupported_version", "lock_timeout", "storage_unavailable", "permission_denied",
  "credential_unavailable", "not_authenticated", "version_conflict", "binding_mismatch", "invalid_evidence", "invalid_request",
  "operation_result_unknown", "migration_required", "migration_conflict", "helper_disconnected",
] as const
// Messages are supplied by host UI from these codes, not raw secret-store errors.
export const AuthStoreErrorSchema = z.object({ code: z.enum(AUTH_STORE_ERROR_CODES) }).strict()
export type AuthStoreError = z.infer<typeof AuthStoreErrorSchema>
export const AuthCommitResultSchema = z.object({
  operationId: UuidSchema,
  outcome: z.enum(["committed", "unchanged"]),
  snapshot: PublicAuthSnapshotSchema,
}).strict()
export type AuthCommitResult = z.infer<typeof AuthCommitResultSchema>

export const AuthStoreResponseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("capabilities"), capabilities: AuthStoreCapabilitiesSchema }).strict(),
  z.object({ kind: z.literal("snapshot"), snapshot: PublicAuthSnapshotSchema }).strict(),
  z.object({ kind: z.literal("commit"), result: AuthCommitResultSchema }).strict(),
  z.object({ kind: z.literal("error"), error: AuthStoreErrorSchema }).strict(),
  z.object({ kind: z.literal('recovery'), recovery: AuthRecoverySchema }).strict(),
])
export type AuthStoreResponse = z.infer<typeof AuthStoreResponseSchema>
export const PrivateAuthStoreResponseSchema = z.union([
  AuthStoreResponseSchema,
  z.object({ kind: z.literal("context"), context: AuthContextSchema }).strict(),
])
