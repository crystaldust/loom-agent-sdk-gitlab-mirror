import { adeWorkerApiBase } from "./adeUrl"
import { WORKSPACE_KEY_GENERATION } from "./projectKeys"
import type { RemoteDirectoryIdentity } from "@loom/host-protocol/data"

type RemoteWorkspacePrincipal =
  | Omit<Extract<RemoteDirectoryIdentity, { platform: "win32" }>, "remoteCwd">
  | Omit<Exclude<RemoteDirectoryIdentity, { platform: "win32" }>, "remoteCwd">

/**
 * ADE 物理工作区注册的纯逻辑层：URL / 报文 / 响应解包 / 字段裁剪。
 * 放包里供 TS 宿主复用（spec §9「TS 宿主直接复用 loom-config 的 projectKeys 与请求构造」）；
 * 宿主侧只负责 fetch 执行、缓存与持久化接线。
 */

// 字面量单点（spec §5.2）；服务端定稿字段名若改（client vs client_type），只改这里
const ENV_TYPE_BUILTIN = "builtin"
const CLIENT_TYPE_APP = "app"

export interface AdeWorkspaceCreateCtx {
  userId: number | string
  adeId: number
  /** 客户端真实当前目录；与顶层作为幂等兼容字段的 workspace_path 区分 */
  cwd: string
  /** 客户端真实当前目录展示名（basename(cwd)）；缺省也作为服务端工作区 title */
  cwdBasename: string
  /**
   * 顶层工作区 title 的兼容覆盖。缺省沿用 cwdBasename；仅当宿主为多个临时 cwd 复用
   * 同一注册工作区时传入，避免新增客户端元数据改变既有顶层字段。
   */
  workspaceTitle?: string
  /** 本地项目唯一 key（getOrCreateProjectKey），服务端幂等键 */
  projectKey: string
  /** ADE 绑定项目 id（LBS projectId）；未绑项目 / 老 LBS 缺省 → 空串照发（服务端可选字段，
   *  spec 2026-07-10-subsession-project-id §D3：与子会话 create 同侧，避免「会话有项目、工作区无项目」） */
  projectId?: number
  /** SSH identity is verified by the host before registering a remote directory. */
  remoteWorkspace?: { hostKeyFingerprint: string } & RemoteWorkspacePrincipal
}

export function buildWorkspaceCreateUrl(serverUrl: string, resourceId: number): string {
  return `${adeWorkerApiBase(serverUrl, resourceId)}/workspace/create`
}

export function buildWorkspaceStatusUrl(serverUrl: string, resourceId: number): string {
  return `${adeWorkerApiBase(serverUrl, resourceId)}/workspace/get_status`
}

export function buildWorkspaceStatusPayload(
  userId: number | string,
  workspaceId: string,
): Record<string, string> {
  return {
    user_id: String(userId),
    workspace_id: workspaceId,
  }
}

export type AdeWorkspaceReadiness = "ready" | "pending" | "failed"

/**
 * workspace/create 可能命中 app 客户端的历史记录并返回其保存状态。只有 ready 可注入会话；
 * creating / initializing 借鉴 loomweb 轮询，其余终态、缺失或未知值均 fail-closed。
 */
export function classifyWorkspaceReadiness(status: string | undefined): AdeWorkspaceReadiness {
  if (status === "ready") return "ready"
  if (status === "creating" || status === "initializing") return "pending"
  return "failed"
}

export function buildWorkspaceCreatePayload(ctx: AdeWorkspaceCreateCtx): Record<string, unknown> {
  return {
    user_id: String(ctx.userId),
    project_id: ctx.projectId !== undefined ? String(ctx.projectId) : "",
    ade_id: String(ctx.adeId),
    title: ctx.workspaceTitle ?? ctx.cwdBasename,
    env_type: ENV_TYPE_BUILTIN,
    env_id: 0,
    workspace_path: ctx.projectKey,
    git_provider: "",
    git_repository: "",
    git_branch: "",
    client_type: CLIENT_TYPE_APP,
    // app 客户端幂等键（adeworker feat/acp_lqs workspace_api.py：仅 client_type=app 且
    // client_project_id 非空才走已存在 workspace 复用分支；workspace_path 保留兼容但不再参与去重）。
    // 不发会导致每次注册重复建 workspace。
    client_project_id: ctx.projectKey,
    // 物理工作区以 builtin 驱动服务端生命周期；嵌套元数据必须携带真实 cwd 和 generation 2。
    client_meta_info: {
      env_type: ENV_TYPE_BUILTIN,
      workspace_path: ctx.cwd,
      title: ctx.cwdBasename,
      workspace_key_generation: WORKSPACE_KEY_GENERATION,
      ...(ctx.remoteWorkspace ? {
        workspace_source: "ssh-runner",
        ...(ctx.remoteWorkspace.platform === "win32"
          ? { remote_platform: "win32", remote_sid: ctx.remoteWorkspace.sid }
          : { remote_uid: ctx.remoteWorkspace.uid }),
        remote_host_key_fingerprint: ctx.remoteWorkspace.hostKeyFingerprint,
      } : {}),
    },
  }
}

/**
 * 响应解包：loomweb clients.ts 拦截器同款规则 + adeworker 实际语义修正。
 * adeworker 业务失败也返回 code:200，真实结果在 success 字段（workspace_api.py:65-68），
 * 所以 code 通过后还必须尊重显式 success:false，否则失败会被当成功缓存。
 */
export function unwrapWorkerResponse(
  body: unknown,
): { ok: true; data: unknown } | { ok: false; message: string } {
  if (body !== null && typeof body === "object") {
    const rec = body as Record<string, unknown>
    const failMessage = () => String(rec.msg ?? rec.message ?? "Request failed")
    if (rec.code !== undefined) {
      if (rec.code !== 200 && rec.code !== "Success") {
        return { ok: false, message: `${failMessage()} (code=${String(rec.code)})` }
      }
      if (typeof rec.success === "boolean" && !rec.success) {
        return { ok: false, message: failMessage() }
      }
      return { ok: true, data: rec.data }
    }
    if (typeof rec.success === "boolean") {
      if (!rec.success) return { ok: false, message: failMessage() }
      return { ok: true, data: "data" in rec && rec.data !== undefined ? rec.data : rec }
    }
  }
  return { ok: true, data: body }
}

/** 服务端契约字段（loomweb CreateWorkspaceData），持久化只保留这三个 */
export interface AdeWorkspaceInfo {
  workspace_id?: string
  workspace_path?: string
  status?: string
}

/**
 * 只裁剪保留契约字段：持久化默认低敏，不落任意服务端字段（大小 / 敏感信息不可控）。
 * 非对象 data（null / 缺失）归一为空对象，不视为失败。
 */
export function pickWorkspaceInfo(data: unknown): AdeWorkspaceInfo {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return {}
  const rec = data as Record<string, unknown>
  const out: AdeWorkspaceInfo = {}
  if (typeof rec.workspace_id === "string") out.workspace_id = rec.workspace_id
  if (typeof rec.workspace_path === "string") out.workspace_path = rec.workspace_path
  if (typeof rec.status === "string") out.status = rec.status
  return out
}
