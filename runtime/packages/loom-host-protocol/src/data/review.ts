import { z } from "zod"
import { SessionChangesBudget } from "./sessionChanges.js"

const nonEmptyString = z.string().min(1)
const nonNegativeFiniteInteger = z.number().finite().int().nonnegative()

export const REVIEW_CAPABILITIES = [
  "read",
  "detail",
  "comment",
  "stage",
  "unstage",
  "revert",
  "restore",
  "publish",
] as const
export const REVIEW_FILES_PAGE_LIMIT = 200
export const ReviewCapabilitySchema = z.enum(REVIEW_CAPABILITIES)
export type ReviewCapability = z.infer<typeof ReviewCapabilitySchema>

const REVIEW_FILE_WRITE_CAPABILITIES = ["stage", "unstage", "revert", "restore", "publish"] as const

export const ReviewOwnerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), sessionId: nonEmptyString }).strict(),
  z.object({ kind: z.literal("project"), projectId: nonEmptyString }).strict(),
])
export type ReviewOwner = z.infer<typeof ReviewOwnerSchema>

const SessionReviewOwnerSchema = z.object({
  kind: z.literal("session"),
  sessionId: nonEmptyString,
}).strict()

export const ReviewScopeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("turn"),
    owner: SessionReviewOwnerSchema,
    turnId: nonEmptyString,
  }).strict(),
  z.object({
    kind: z.literal("unstaged"),
    owner: ReviewOwnerSchema,
    repoId: nonEmptyString,
  }).strict(),
  z.object({
    kind: z.literal("staged"),
    owner: ReviewOwnerSchema,
    repoId: nonEmptyString,
  }).strict(),
  z.object({
    kind: z.literal("branch"),
    owner: ReviewOwnerSchema,
    repoId: nonEmptyString,
    baseRef: nonEmptyString,
  }).strict(),
  z.object({
    kind: z.literal("commit"),
    owner: ReviewOwnerSchema,
    repoId: nonEmptyString,
    commitRef: nonEmptyString,
  }).strict(),
])
export type ReviewScope = z.infer<typeof ReviewScopeSchema>

export const ReviewRefSchema = z.object({
  scopeKey: nonEmptyString,
  snapshotId: nonEmptyString,
  revision: nonNegativeFiniteInteger,
}).strict()
export type ReviewRef = z.infer<typeof ReviewRefSchema>

export const ReviewContentSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("absent") }).strict(),
  z.object({
    state: z.literal("available"),
    contentId: nonEmptyString,
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    bytes: nonNegativeFiniteInteger,
  }).strict(),
  z.object({
    state: z.literal("unavailable"),
    reason: nonEmptyString,
  }).strict(),
])
export type ReviewContent = z.infer<typeof ReviewContentSchema>

export const ReviewFailureSchema = z.object({
  code: z.enum(["UNSUPPORTED", "STALE", "BUSY", "DENIED", "EXPIRED", "CONFLICT", "BUDGET", "IO"]),
  message: nonEmptyString,
}).strict()
export type ReviewFailure = z.infer<typeof ReviewFailureSchema>

const RequiredUnknownSchema = z.unknown().refine((value) => value !== undefined, {
  message: "value is required",
})

export function createReviewEnvelopeSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.object({
    owner: ReviewOwnerSchema,
    bindingId: nonEmptyString,
    requestId: nonEmptyString,
    value: valueSchema,
  }).strict()
}

export const ReviewEnvelopeSchema = createReviewEnvelopeSchema(RequiredUnknownSchema)
export type ReviewEnvelope<T> = {
  owner: ReviewOwner
  bindingId: string
  requestId: string
  value: T
}

export function createReviewResultSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), value: valueSchema }).strict(),
    z.object({ ok: z.literal(false), error: ReviewFailureSchema }).strict(),
  ])
}

export const ReviewResultSchema = createReviewResultSchema(RequiredUnknownSchema)
export type ReviewResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: ReviewFailure }

export const ReviewTextStatsSchema = z.object({
  additions: nonNegativeFiniteInteger,
  deletions: nonNegativeFiniteInteger,
}).strict()
export type ReviewTextStats = z.infer<typeof ReviewTextStatsSchema>

export const ReviewCapabilitiesSchema = z.object({
  read: z.boolean(),
  detail: z.boolean(),
  comment: z.boolean(),
  stage: z.boolean(),
  unstage: z.boolean(),
  revert: z.boolean(),
  restore: z.boolean(),
  publish: z.boolean(),
}).strict()
export type ReviewCapabilities = z.infer<typeof ReviewCapabilitiesSchema>

export function requireReviewCapability(
  capabilities: ReviewCapabilities,
  capability: ReviewCapability,
): ReviewResult<ReviewCapability> {
  return capabilities[capability]
    ? { ok: true, value: capability }
    : {
        ok: false,
        error: {
          code: "DENIED",
          message: `Review capability ${capability} is not available`,
        },
      }
}

/** Storage-domain identity, not proof of a physical machine. */
export const ReviewProducerIdentitySchema = z.object({
  version: z.literal(1), environmentId: z.string().uuid(), storeId: z.string().uuid(),
}).strict()
export type ReviewProducerIdentity = z.infer<typeof ReviewProducerIdentitySchema>
export const ReviewCapturedIdentitySchema = z.object({
  producer: ReviewProducerIdentitySchema,
  kind: z.literal("file"), canonicalPath: nonEmptyString,
  parentIdentity: nonEmptyString, fileType: z.enum(["regular", "symlink", "unknown"]),
}).strict()
export type ReviewCapturedIdentity = z.infer<typeof ReviewCapturedIdentitySchema>
export const ReviewNegotiationSchema = z.object({
  capability: z.literal("turn-review-v1"), producer: ReviewProducerIdentitySchema.optional(),
}).strip()

export const ReviewFileSchema = z.object({
  fileId: nonEmptyString,
  rootId: nonEmptyString,
  path: nonEmptyString,
  oldPath: nonEmptyString.optional(),
  capturedIdentity: ReviewCapturedIdentitySchema.optional(),
  git: z.object({
    kind: z.enum(['regular', 'symlink', 'submodule', 'unknown']),
    content: z.enum(['text', 'binary', 'unavailable']),
    conflicted: z.boolean(),
    modeOnly: z.boolean(),
    beforeMode: nonNegativeFiniteInteger.optional(),
    afterMode: nonNegativeFiniteInteger.optional(),
  }).strict().optional(),
  changeKind: z.enum(["added", "modified", "deleted", "renamed"]),
  verification: z.enum(["confirmed", "unknown"]),
  textStats: ReviewTextStatsSchema.optional(),
  capabilities: ReviewCapabilitiesSchema,
}).strict().superRefine((file, ctx) => {
  if (file.changeKind === "renamed" && file.oldPath === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["oldPath"],
      message: "renamed review files require oldPath",
    })
  }
  if (file.changeKind !== "renamed" && file.oldPath !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["oldPath"],
      message: "oldPath is only valid for renamed review files",
    })
  }
  if (file.verification === "unknown") {
    if (file.textStats !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["textStats"],
        message: "unverified review files cannot claim text statistics",
      })
    }
    for (const capability of REVIEW_FILE_WRITE_CAPABILITIES) {
      if (file.capabilities[capability]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["capabilities", capability],
          message: "unverified review files cannot advertise write capabilities",
        })
      }
    }
  }
})
export type ReviewFile = z.infer<typeof ReviewFileSchema>

export const ReviewSnapshotSchema = z.object({
  ref: ReviewRefSchema,
  resolvedBase: nonEmptyString,
  resolvedHead: nonEmptyString,
  status: z.enum(["updating", "ready", "error"]),
  trackingCoverage: z.enum(["complete", "partial"]),
  statsCoverage: z.enum(["complete", "partial", "none"]),
  confirmedFileCount: nonNegativeFiniteInteger,
  pendingFileCount: nonNegativeFiniteInteger,
  omittedFileCount: nonNegativeFiniteInteger,
  totals: ReviewTextStatsSchema.optional(),
  reasons: z.array(nonEmptyString).default([]),
}).strict().superRefine((snapshot, ctx) => {
  if (snapshot.confirmedFileCount + snapshot.pendingFileCount > SessionChangesBudget.MAX_TRACKED_FILES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["confirmedFileCount"],
      message: "review snapshot exceeds the shared tracked-file budget",
    })
  }
  if ((snapshot.status === "error" || snapshot.trackingCoverage === "partial") && snapshot.reasons.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["reasons"],
      message: "error and partial review snapshots require a reason",
    })
  }
  if (snapshot.pendingFileCount > 0 && snapshot.trackingCoverage !== "partial") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["pendingFileCount"],
      message: "pending review files require partial tracking coverage",
    })
  }
  const hasCompleteTotals = snapshot.trackingCoverage === "complete" && snapshot.statsCoverage === "complete"
  if (hasCompleteTotals && snapshot.totals === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["totals"],
      message: "complete tracking and statistics require totals",
    })
  }
  if (!hasCompleteTotals && snapshot.totals !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["totals"],
      message: "totals are only valid when tracking and statistics are complete",
    })
  }
})
export type ReviewSnapshot = z.infer<typeof ReviewSnapshotSchema>

export const ReviewFilesCursorSchema = z.object({
  ref: ReviewRefSchema,
  cursorId: nonEmptyString,
}).strict()
export type ReviewFilesCursor = z.infer<typeof ReviewFilesCursorSchema>

function sameReviewRef(left: ReviewRef, right: ReviewRef): boolean {
  return left.scopeKey === right.scopeKey &&
    left.snapshotId === right.snapshotId &&
    left.revision === right.revision
}

export const ReviewFilesRequestSchema = z.object({
  ref: ReviewRefSchema,
  cursor: ReviewFilesCursorSchema.optional(),
  limit: z.number().finite().int().positive().max(REVIEW_FILES_PAGE_LIMIT).optional(),
}).strict().superRefine((request, ctx) => {
  if (request.cursor !== undefined && !sameReviewRef(request.ref, request.cursor.ref)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["cursor", "ref"],
      message: "review cursor belongs to a different snapshot",
    })
  }
})
export type ReviewFilesRequest = z.infer<typeof ReviewFilesRequestSchema>

export const ReviewFilesPageSchema = z.object({
  ref: ReviewRefSchema,
  files: z.array(ReviewFileSchema).max(REVIEW_FILES_PAGE_LIMIT),
  nextCursor: ReviewFilesCursorSchema.optional(),
  omittedFileCount: nonNegativeFiniteInteger,
}).strict().superRefine((page, ctx) => {
  if (page.nextCursor !== undefined && !sameReviewRef(page.ref, page.nextCursor.ref)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["nextCursor", "ref"],
      message: "next review cursor belongs to a different snapshot",
    })
  }
})
export type ReviewFilesPage = z.infer<typeof ReviewFilesPageSchema>

export const ReviewFileDetailSchema = z.object({
  ref: ReviewRefSchema,
  fileId: nonEmptyString,
  rootId: nonEmptyString,
  path: nonEmptyString,
  oldPath: nonEmptyString.optional(),
  capturedIdentity: ReviewCapturedIdentitySchema.optional(),
  before: ReviewContentSchema,
  after: ReviewContentSchema,
  beforeMode: nonNegativeFiniteInteger.optional(),
  afterMode: nonNegativeFiniteInteger.optional(),
  leaseId: nonEmptyString,
}).strict().superRefine((detail, ctx) => {
  for (const side of ["before", "after"] as const) {
    const mode = detail[`${side}Mode`]
    if (detail[side].state === "absent" && mode !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [`${side}Mode`], message: "absent content has no file mode" })
  }
})
export type ReviewFileDetail = z.infer<typeof ReviewFileDetailSchema>

export const TurnReviewUpdatedSchema = z.object({
  type: z.literal("turn_review_updated"), sessionId: nonEmptyString, bindingId: nonEmptyString,
  turnId: nonEmptyString, revision: nonNegativeFiniteInteger, ref: ReviewRefSchema,
}).strict().refine(value => value.revision === value.ref.revision, "revision must match ref")
export const ReviewWriterStateSchema = z.object({
  type: z.literal("review_writer_state"), sessionId: nonEmptyString, bindingId: nonEmptyString,
  turnId: nonEmptyString, revision: nonNegativeFiniteInteger, ref: ReviewRefSchema,
  pendingExecutions: nonNegativeFiniteInteger, active: z.boolean(),
}).strict().refine(value => value.revision === value.ref.revision, "revision must match ref")
export type TurnReviewUpdated = z.infer<typeof TurnReviewUpdatedSchema>
export type ReviewWriterState = z.infer<typeof ReviewWriterStateSchema>

export const ReviewContentChunkSchema = z.object({
  contentId: nonEmptyString, offset: nonNegativeFiniteInteger, base64: z.string(),
  totalBytes: nonNegativeFiniteInteger, nextOffset: nonNegativeFiniteInteger.nullable(),
}).strict()
export type ReviewContentChunk = z.infer<typeof ReviewContentChunkSchema>
