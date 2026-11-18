import type { AdeData, AdeModel } from "./credentials"

/** ADE worker API 的统一 base（/loom/ade/{resourceId}/worker/api）。所有 worker 端点从这里拼，防前缀漂移。 */
export function adeWorkerApiBase(serverUrl: string, resourceId: number): string {
  const base = serverUrl.replace(/\/+$/, "")
  return `${base}/loom/ade/${resourceId}/worker/api`
}

export function buildAdeOpenAIUrl(
  serverUrl: string,
  resourceId: number,
): string {
  return `${adeWorkerApiBase(serverUrl, resourceId)}/cline/openai_compatible`
}

/**
 * 子会话 ACP 端点派生（spec 2026-07-05-subagent-session-acp §5.3）。
 * http(s)→ws(s) + worker acp 路径。/acp/connect 尾段已对齐 adeworker worker/api/acp/acp_api.py
 * （APIRouter prefix "/api/acp" + @websocket("/connect")，经网关 /loom/ade/{id}/worker 前缀，
 * 2026-07-08 核对）；宿主侧 loom.acpSubsessionEndpoint 配置可整体覆盖。
 */
export function buildAcpSubsessionEndpoint(serverUrl: string, resourceId: number): string {
  const base = serverUrl
    .replace(/\/+$/, "")
    .replace(/^http:/, "ws:")
    .replace(/^https:/, "wss:")
  return `${base}/loom/ade/${resourceId}/worker/api/acp/connect`
}

/** URL 路径段用 resourceId 而非 adeId；缺省回落 id。供手上没有已定位 ade 的调用方（如 buildEnsureCtx）使用。 */
export function resolveAdeResourceId(
  adeList: Array<{ id: number; resourceId?: number }>,
  adeId: number | undefined,
): number | undefined {
  if (adeId === undefined) return undefined
  const ade = adeList.find((a) => a.id === adeId)
  return ade ? (ade.resourceId ?? ade.id) : undefined
}

export function getSelectedAdeModel(
  adeList: AdeData[],
  adeId: number,
): AdeModel | undefined {
  const ade = adeList.find((a) => a.id === adeId)
  const models = ade?.models
  if (!models || models.length === 0) return undefined
  // status 归一匹配：后端可能下发 "ENABLE" / " enable " 等大小写/空白变体，字面 === "enable"
  // 会漏判 → model 名缺失 → CLI 回落 firstParty 默认名（claude-sonnet-4-6 等）→ 私有化自定义
  // 模型部署 404（issue #857 同类）。
  // typeof 守卫：loom-cli 的 adeList 是 refreshAdeList `as AdeData[]` 裸断言（无 zod parse），
  // status 若被后端下发成数字/布尔（schema 违约），`?.` 只挡 null/undefined，`.trim` 直接
  // TypeError——本函数在 prepareSpawn（loom chat 启动主链路）无 try/catch 包裹，抛错即拒启。
  // 违约值按「无 status」处理，与 host-protocol data/auth.ts:getSelectedAdeModel 同步。
  const statusOf = (m: AdeModel): string | undefined =>
    typeof m.status === "string" ? m.status : undefined
  const enabled = models.find((m) => statusOf(m)?.trim().toLowerCase() === "enable")
  if (enabled) return enabled
  // 无 enable 命中时：仅当所有模型都未下发 status 字段（老/精简后端）才回落首个，避免 model 名
  // 缺失致 404；若存在显式 status（如 "disable"），尊重后端禁用信号不回落。
  // 注：本份与 src/auth/adeConfig.ts:getSelectedAdeModel 是两份独立实现（操作类型不同），改动需同步。
  const noneHasStatus = models.every((m) => !statusOf(m) || statusOf(m)?.trim() === "")
  return noneHasStatus ? models[0] : undefined
}

export function resolveAdeApiConfig(
  serverUrl: string,
  token: string,
  adeList: AdeData[],
  selectedAdeId: number,
): {
  baseURL: string
  apiKey: string
  model: string | undefined
  adeId: number
} | null {
  const ade = adeList.find((a) => a.id === selectedAdeId)
  if (!ade) return null
  const resourceId = ade.resourceId ?? ade.id
  const model = getSelectedAdeModel(adeList, selectedAdeId)
  return {
    baseURL: buildAdeOpenAIUrl(serverUrl, resourceId),
    apiKey: token,
    model: model?.name,
    adeId: selectedAdeId,
  }
}
