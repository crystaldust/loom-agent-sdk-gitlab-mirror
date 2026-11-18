import { z } from "zod"

export const ModelRoutingSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z.object({ mode: z.literal("manual"), modelId: z.number().int().positive() }).strict(),
])
export type ModelRoutingSelection = z.infer<typeof ModelRoutingSelectionSchema>

// LBS 响应可增加字段；只保留客户端依赖的字段，不能把扩展字段转发到公共协议。
export const ModelRoutingConfigSnapshotSchema = z.object({
  adeInstanceId: z.number().int().positive(),
  autoModelRouter: z.boolean().nullable().optional(),
  aiModelId: z.number().int().positive().nullable().optional(),
}).strip()
export type ModelRoutingConfigSnapshot = z.infer<typeof ModelRoutingConfigSnapshotSchema>

export function modelRoutingSelectionFromConfig(
  config: ModelRoutingConfigSnapshot,
): ModelRoutingSelection | null {
  if (config.autoModelRouter === true) return { mode: "auto" }
  return typeof config.aiModelId === "number"
    ? { mode: "manual", modelId: config.aiModelId }
    : null
}

export function modelRoutingSelectionFromAde(
  ade: {
    autoModelRouter?: boolean
    models?: Array<{ modelType?: string; modelId?: number }>
  },
): ModelRoutingSelection | null {
  if (ade.autoModelRouter === true) return { mode: "auto" }
  const basic = ade.models?.find((model) =>
    typeof model.modelType === "string" && model.modelType.trim().toLowerCase() === "basic",
  )
  const modelId = basic?.modelId
  return typeof modelId === "number" && Number.isInteger(modelId) && modelId > 0
    ? { mode: "manual", modelId }
    : null
}

export const ModelRoutingOptionSchema = z.object({
  modelId: z.number().int().positive(),
  name: z.string(),
  aliasName: z.string().optional(),
  provider: z.string().optional(),
  labels: z.array(z.string()),
}).strict()
export type ModelRoutingOption = z.infer<typeof ModelRoutingOptionSchema>

export const AutoRoutingAvailabilitySchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(true) }).strict(),
  z.object({
    available: z.literal(false),
    reason: z.enum(["pool_missing", "pool_empty", "runtime_unsupported"]),
  }).strict(),
])
export type AutoRoutingAvailability = z.infer<typeof AutoRoutingAvailabilitySchema>

export const ModelRoutingRuntimeApplicabilitySchema = z.discriminatedUnion(
  "appliesToCurrentSession",
  [
    z.object({ appliesToCurrentSession: z.literal(true) }).strict(),
    z.object({
      appliesToCurrentSession: z.literal(false),
      reason: z.literal("external_acp_v2"),
    }).strict(),
  ],
)
export type ModelRoutingRuntimeApplicability = z.infer<
  typeof ModelRoutingRuntimeApplicabilitySchema
>

export const ModelRoutingWorkerInstanceStateSchema = z.object({
  workerInstanceId: z.string().min(1),
  status: z.enum(["pending", "applied", "failed", "worker_offline"]),
  workerAppliedSnapshotRevision: z.string().optional(),
  workerAppliedRoutingRevision: z.string().optional(),
  appliedAt: z.string().optional(),
}).strict()
export type ModelRoutingWorkerInstanceState = z.infer<
  typeof ModelRoutingWorkerInstanceStateSchema
>

export const MODEL_ROUTING_ERROR_CODES = [
  "not_authenticated",
  "ade_unavailable",
  "busy",
  "model_unavailable",
  "auto_pool_missing",
  "runtime_unsupported",
  "server_unsupported",
  "backend_rejected",
  "idempotency_conflict",
  "worker_apply_timeout",
  "runtime_reload_failed",
  "remote_context_reset_required",
  "routing_status_unavailable",
  "routing_revision_stale",
  "routing_revision_not_applied",
  "routing_revision_invalid",
  "routing_guard_unavailable",
  "client_upgrade_required",
  "superseded",
  "unknown_outcome",
] as const

export const ModelRoutingErrorSchema = z.object({
  code: z.enum(MODEL_ROUTING_ERROR_CODES),
  message: z.string(),
  retryable: z.boolean(),
}).strict()
export type ModelRoutingError = z.infer<typeof ModelRoutingErrorSchema>

export const MODEL_ROUTING_UPDATE_PHASES = [
  "saving",
  "saved",
  "waiting_worker",
  "reloading_sessions",
  "awaiting_context_decision",
  "superseded",
  "succeeded",
  "failed",
  "unknown_outcome",
] as const
export const ModelRoutingUpdatePhaseSchema = z.enum(MODEL_ROUTING_UPDATE_PHASES)
export type ModelRoutingUpdatePhase = z.infer<typeof ModelRoutingUpdatePhaseSchema>

export const CLI_MODEL_ROUTING_PHASES = [
  "saved",
  "applied",
  "superseded",
  "worker_pending",
  "unknown_outcome",
  "failed",
] as const
export const CliModelRoutingPhaseSchema = z.enum(CLI_MODEL_ROUTING_PHASES)
export type CliModelRoutingPhase = z.infer<typeof CliModelRoutingPhaseSchema>

export const ModelRoutingCapabilitySchema = z.object({
  version: z.literal(1),
  atomicWrite: z.boolean(),
  idempotentMutation: z.boolean(),
  appliedStatus: z.boolean(),
  routingRevisionGuard: z.boolean(),
  directAcpReload: z.boolean().optional(),
}).strict()
export type ModelRoutingCapability = z.infer<typeof ModelRoutingCapabilitySchema>

export function supportsModelRoutingWrites(
  capability: ModelRoutingCapability | undefined,
): capability is ModelRoutingCapability {
  return capability?.version === 1 &&
    capability.atomicWrite &&
    capability.idempotentMutation &&
    capability.appliedStatus &&
    capability.routingRevisionGuard
}

const ModelRoutingRevisionStateShape = {
  desiredSnapshotRevision: z.string().optional(),
  workerAppliedSnapshotRevision: z.string().optional(),
  routingRevision: z.string().optional(),
  workerAppliedRoutingRevision: z.string().optional(),
  workerInstances: z.array(ModelRoutingWorkerInstanceStateSchema).optional(),
} as const

export const ModelRoutingOptionsDataSchema = z.object({
  current: ModelRoutingSelectionSchema.nullable(),
  auto: AutoRoutingAvailabilitySchema,
  runtime: ModelRoutingRuntimeApplicabilitySchema,
  models: z.array(ModelRoutingOptionSchema),
  ...ModelRoutingRevisionStateShape,
}).strict()
export type ModelRoutingOptionsData = z.infer<typeof ModelRoutingOptionsDataSchema>

export const ModelRoutingUpdateStateDataSchema = z.object({
  clientMutationId: z.string().uuid().optional(),
  phase: ModelRoutingUpdatePhaseSchema,
  selection: ModelRoutingSelectionSchema.nullable().optional(),
  ...ModelRoutingRevisionStateShape,
  targetSessionIds: z.array(z.string()).optional(),
  error: ModelRoutingErrorSchema.optional(),
}).strict()
export type ModelRoutingUpdateStateData = z.infer<typeof ModelRoutingUpdateStateDataSchema>

export const CliModelRoutingResultSchema = z.object({
  adeId: z.number().int().positive(),
  clientMutationId: z.string().uuid().optional(),
  selection: ModelRoutingSelectionSchema,
  phase: CliModelRoutingPhaseSchema,
  ...ModelRoutingRevisionStateShape,
  runtimeAction: z.literal("restart_existing_repl_if_any"),
  retryWrite: z.literal(false),
  error: ModelRoutingErrorSchema.optional(),
}).strict()
export type CliModelRoutingResult = z.infer<typeof CliModelRoutingResultSchema>
