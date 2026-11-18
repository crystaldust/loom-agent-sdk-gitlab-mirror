import { z } from "zod"
import {
  ModelRoutingOptionsDataSchema,
  ModelRoutingSelectionSchema,
  ModelRoutingUpdateStateDataSchema,
} from "../data/modelRouting.js"
export type {
  AutoRoutingAvailability,
  CliModelRoutingPhase,
  CliModelRoutingResult,
  ModelRoutingCapability,
  ModelRoutingError,
  ModelRoutingOption,
  ModelRoutingOptionsData,
  ModelRoutingRuntimeApplicability,
  ModelRoutingSelection,
  ModelRoutingUpdatePhase,
  ModelRoutingUpdateStateData,
  ModelRoutingWorkerInstanceState,
} from "../data/modelRouting.js"
export * from "../data/modelRouting.js"

export const RequestModelRoutingOptionsSchema = z.object({
  type: z.literal("requestModelRoutingOptions"),
  requestId: z.string().min(1),
  adeId: z.number().int().positive(),
}).strict()
export type RequestModelRoutingOptions = z.infer<typeof RequestModelRoutingOptionsSchema>

export const UpdateAdeModelRoutingSchema = z.object({
  type: z.literal("updateAdeModelRouting"),
  requestId: z.string().min(1),
  adeId: z.number().int().positive(),
  selection: ModelRoutingSelectionSchema,
}).strict()
export type UpdateAdeModelRouting = z.infer<typeof UpdateAdeModelRoutingSchema>

export const ModelRoutingOptionsSchema = ModelRoutingOptionsDataSchema.extend({
  type: z.literal("modelRoutingOptions"),
  requestId: z.string().min(1),
  adeId: z.number().int().positive(),
}).strict()
export type ModelRoutingOptions = z.infer<typeof ModelRoutingOptionsSchema>

export const ModelRoutingUpdateStateSchema = ModelRoutingUpdateStateDataSchema.extend({
  type: z.literal("modelRoutingUpdateState"),
  requestId: z.string().min(1),
  adeId: z.number().int().positive(),
}).strict()
export type ModelRoutingUpdateState = z.infer<typeof ModelRoutingUpdateStateSchema>

export const ModelRoutingFromWebviewSchema = z.discriminatedUnion("type", [
  RequestModelRoutingOptionsSchema,
  UpdateAdeModelRoutingSchema,
])
export type ModelRoutingFromWebview = z.infer<typeof ModelRoutingFromWebviewSchema>

export const ModelRoutingFromExtensionSchema = z.discriminatedUnion("type", [
  ModelRoutingOptionsSchema,
  ModelRoutingUpdateStateSchema,
])
export type ModelRoutingFromExtension = z.infer<typeof ModelRoutingFromExtensionSchema>
