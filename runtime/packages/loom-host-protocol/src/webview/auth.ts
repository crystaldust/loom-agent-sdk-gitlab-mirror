import { z } from "zod"
import {
  AuthStateDataSchema,
  LoginHistoryDataSchema,
  AdeModelCapabilitySchema,
  AdeInstanceDataSchema,
  getSelectedAdeModel,
  AuthMigrationStateDataSchema,
  SessionAccountStateDataSchema,
} from "../data/auth.js"
export type { AuthStateData, LoginHistoryData, AdeModelCapability, AdeInstanceData, AdeModel, SharedAuthStatusData, AuthMigrationStateData, SessionAccountStateData } from "../data/auth.js"
export { AuthStateDataSchema, LoginHistoryDataSchema, AdeModelCapabilitySchema, AdeInstanceDataSchema, getSelectedAdeModel }

// ===== Webview → Host =====
export const LoginSchema = z.object({
  type: z.literal("login"),
  serverUrl: z.string(),
  username: z.string(),
  password: z.string(),
})
export type Login = z.infer<typeof LoginSchema>

export const LogoutSchema = z.object({ type: z.literal("logout") })
export type Logout = z.infer<typeof LogoutSchema>

export const PrepareAuthMigrationSchema = z.object({ type: z.literal("prepareAuthMigration") })
export const RecoverSharedAuthSchema = z.object({ type: z.literal('auth.recover') })
export const SelectAuthMigrationCandidateSchema = z.object({ type: z.literal("selectAuthMigrationCandidate"), candidateId: z.string().uuid() })
export const UseSharedAuthSchema = z.object({ type: z.literal("useSharedAuth") })
export const RetryAuthMigrationCleanupSchema = z.object({ type: z.literal("retryAuthMigrationCleanup") })
export const ApplyAuthServiceSchema = z.object({ type: z.literal("applyAuthService"), serverUrl: z.string() })
export const StartCurrentAccountSessionSchema = z.object({ type: z.literal("startCurrentAccountSession") })
export const AuthMigrationStateSchema = z.object({ type: z.literal("authMigrationState"), data: AuthMigrationStateDataSchema })
export const SessionAccountStateSchema = z.object({ type: z.literal("sessionAccountState"), data: SessionAccountStateDataSchema })

export const DeleteLoginHistoryServerUrlSchema = z.object({
  type: z.literal("deleteLoginHistoryServerUrl"),
  serverUrl: z.string(),
})
export type DeleteLoginHistoryServerUrl = z.infer<typeof DeleteLoginHistoryServerUrlSchema>

export const DeleteLoginHistoryUsernameSchema = z.object({
  type: z.literal("deleteLoginHistoryUsername"),
  username: z.string(),
})
export type DeleteLoginHistoryUsername = z.infer<typeof DeleteLoginHistoryUsernameSchema>

export const ClearLoginHistoryServerUrlsSchema = z.object({
  type: z.literal("clearLoginHistoryServerUrls"),
})
export type ClearLoginHistoryServerUrls = z.infer<typeof ClearLoginHistoryServerUrlsSchema>

export const ClearLoginHistoryUsernamesSchema = z.object({
  type: z.literal("clearLoginHistoryUsernames"),
})
export type ClearLoginHistoryUsernames = z.infer<typeof ClearLoginHistoryUsernamesSchema>

export const SelectAdeSchema = z.object({
  type: z.literal("selectAde"),
  adeId: z.number(),
})
export type SelectAde = z.infer<typeof SelectAdeSchema>

export const RefreshAdeListSchema = z.object({ type: z.literal("refreshAdeList") })
export type RefreshAdeList = z.infer<typeof RefreshAdeListSchema>

// ===== Host → Webview =====
export const AuthStateSchema = z.object({
  type: z.literal("authState"),
  data: AuthStateDataSchema,
})
export type AuthState = z.infer<typeof AuthStateSchema>

export const LoginHistorySchema = z.object({
  type: z.literal("loginHistory"),
  data: LoginHistoryDataSchema,
})
export type LoginHistory = z.infer<typeof LoginHistorySchema>

export const AdeListSchema = z.object({
  type: z.literal("adeList"),
  data: z.array(AdeInstanceDataSchema),
})
export type AdeList = z.infer<typeof AdeListSchema>

export const TabAdeStateSchema = z.object({
  type: z.literal("tabAdeState"),
  adeId: z.number(),
  adeName: z.string(),
  spawnedContextLimit: z.number().int().positive().optional(),
})
export type TabAdeState = z.infer<typeof TabAdeStateSchema>

// ===== 域级 union =====
export const AuthFromWebviewSchema = z.discriminatedUnion("type", [
  LoginSchema,
  LogoutSchema,
  PrepareAuthMigrationSchema,
  RecoverSharedAuthSchema,
  SelectAuthMigrationCandidateSchema,
  UseSharedAuthSchema,
  RetryAuthMigrationCleanupSchema,
  ApplyAuthServiceSchema,
  StartCurrentAccountSessionSchema,
  DeleteLoginHistoryServerUrlSchema,
  DeleteLoginHistoryUsernameSchema,
  ClearLoginHistoryServerUrlsSchema,
  ClearLoginHistoryUsernamesSchema,
  SelectAdeSchema,
  RefreshAdeListSchema,
])
export type AuthFromWebview = z.infer<typeof AuthFromWebviewSchema>

export const AuthFromExtensionSchema = z.discriminatedUnion("type", [
  AuthStateSchema,
  AuthMigrationStateSchema,
  SessionAccountStateSchema,
  LoginHistorySchema,
  AdeListSchema,
  TabAdeStateSchema,
])
export type AuthFromExtension = z.infer<typeof AuthFromExtensionSchema>
