import { z } from "zod"
import {
  AuthStoreRecordSchema,
  AUTH_STORE_WRITER_VERSION,
  getAuthStoreCompatibility,
  type AuthBinding,
  type AuthChange,
  type AuthIdentity,
  type AuthStoreError,
  type AuthStoreRecord,
  type AuthVersion,
  AuthInvalidationEvidenceSchema,
} from "./index.js"

export type AuthMutationMetadata = Omit<AuthChange, "reason"> & { authEpoch: string }
export type PreparedAuthLogin = {
  service: string
  identity: AuthIdentity
  credentialId: string
  sealedCredential: string
}
export type AuthTransitionResult =
  | { kind: "changed"; record: AuthStoreRecord }
  | { kind: "unchanged"; record: AuthStoreRecord }
  | { kind: "error"; error: AuthStoreError }

type MutationInput = { current: AuthStoreRecord; metadata: AuthMutationMetadata }

export function initializeAuthRecord(input: { storeId: string } & AuthMutationMetadata): AuthStoreRecord {
  return AuthStoreRecordSchema.parse({
    schemaVersion: 1,
    minimumReaderVersion: 1,
    minimumWriterVersion: AUTH_STORE_WRITER_VERSION,
    state: "uninitialized",
    storeId: input.storeId,
    revision: "0",
    authEpoch: input.authEpoch,
    change: changeFor(input, "initialize"),
  })
}

export function authVersionsEqual(left: AuthVersion, right: AuthVersion): boolean {
  return left.storeId === right.storeId && left.revision === right.revision
}

export function authBindingMatches(record: AuthStoreRecord, binding: AuthBinding): boolean {
  return record.state === "active" && record.storeId === binding.storeId &&
    record.authEpoch === binding.authEpoch && record.credentialId === binding.credentialId
}

function failure(code: AuthStoreError["code"]): AuthTransitionResult {
  return { kind: "error", error: { code } }
}

function changeFor(metadata: AuthMutationMetadata, reason: AuthChange["reason"]): AuthChange {
  return { reason, sourceClient: metadata.sourceClient, operationId: metadata.operationId, changedAt: metadata.changedAt }
}

function mutationError(input: MutationInput): AuthStoreError["code"] | undefined {
  if (!getAuthStoreCompatibility(input.current).writable) return "unsupported_version"
  if (input.current.authEpoch === input.metadata.authEpoch) return "invalid_request"
  return undefined
}

function nextCommon(input: MutationInput, reason: AuthChange["reason"]) {
  // Preserve future compatible metadata while removing all prior active fields.
  const { identity, credentialId, sealedCredential, token, ...retained } = input.current
  return {
    ...retained,
    minimumWriterVersion: Math.max(input.current.minimumWriterVersion, AUTH_STORE_WRITER_VERSION),
    revision: (BigInt(input.current.revision) + 1n).toString(),
    authEpoch: input.metadata.authEpoch,
    change: changeFor(input.metadata, reason),
  }
}

function changed(record: unknown): AuthTransitionResult {
  const parsed = AuthStoreRecordSchema.safeParse(record)
  return parsed.success ? { kind: "changed", record: parsed.data } : failure("invalid_request")
}

// The store prepares and seals a verified candidate before taking its transaction
// lock. This module handles no token, network call, OS lock, disk write or receipt.
export function commitAuthLogin(input: MutationInput & { expectedVersion: AuthVersion; prepared: PreparedAuthLogin }): AuthTransitionResult {
  if (!getAuthStoreCompatibility(input.current).writable) return failure("unsupported_version")
  if (!authVersionsEqual(input.current, input.expectedVersion)) return failure("version_conflict")
  const code = mutationError(input)
  if (code) return failure(code)
  if (input.current.state === "active" && input.current.credentialId === input.prepared.credentialId) return failure("invalid_request")
  return changed({ ...nextCommon(input, "login"), ...input.prepared, state: "active" })
}

export function logoutAuthRecord(input: MutationInput & { expectedStoreId: string }): AuthTransitionResult {
  if (input.current.storeId !== input.expectedStoreId) return failure("version_conflict")
  const code = mutationError(input)
  if (code) return failure(code)
  return changed({ ...nextCommon(input, "logout"), state: "signedOut" })
}

export function switchAuthService(input: MutationInput & { expectedVersion: AuthVersion; service: string }): AuthTransitionResult {
  if (!getAuthStoreCompatibility(input.current).writable) return failure("unsupported_version")
  if (!authVersionsEqual(input.current, input.expectedVersion)) return failure("version_conflict")
  const code = mutationError(input)
  if (code) return failure(code)
  return changed({ ...nextCommon(input, "switchService"), state: "signedOut", service: input.service })
}

export function invalidateAuthRecord(input: MutationInput & {
  expectedBinding: AuthBinding
  evidence: z.infer<typeof AuthInvalidationEvidenceSchema>
}): AuthTransitionResult {
  if (!getAuthStoreCompatibility(input.current).writable) return failure("unsupported_version")
  if (!authBindingMatches(input.current, input.expectedBinding)) return { kind: "unchanged", record: input.current }
  if (input.evidence.domain !== input.current.service) return failure("invalid_evidence")
  const code = mutationError(input)
  if (code) return failure(code)
  return changed({ ...nextCommon(input, "credentialInvalidated"), state: "invalidated" })
}
