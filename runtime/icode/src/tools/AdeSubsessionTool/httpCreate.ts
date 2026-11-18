import { LOOM_SESSION_TYPE_A2A } from '../../services/loomSessionType.js'
import type { SubsessionEnv } from './types.js'

/** worker 响应解包：SSOT = docs/specs/2026-07-05-ade-virtual-workspace-registration-design.md §3
 *  （code:200 + success:false = 业务失败）。内核 Bun 不能 import loom-config，此为等价小副本。 */
export function unwrapWorkerResponse(body: unknown): { ok: true; data: unknown } | { ok: false; message: string } {
  if (body !== null && typeof body === 'object') {
    const rec = body as Record<string, unknown>
    const failMsg = () => String(rec.msg ?? rec.message ?? 'Request failed')
    if (rec.code !== undefined) {
      if (rec.code !== 200 && rec.code !== 'Success') return { ok: false, message: `${failMsg()} (code=${String(rec.code)})` }
      if (typeof rec.success === 'boolean' && !rec.success) return { ok: false, message: failMsg() }
      return { ok: true, data: rec.data }
    }
    if (typeof rec.success === 'boolean') {
      if (!rec.success) return { ok: false, message: failMsg() }
      return { ok: true, data: 'data' in rec && rec.data !== undefined ? rec.data : rec }
    }
  }
  return { ok: true, data: body }
}

interface HttpCreateOpts {
  env: SubsessionEnv
  title?: string
  processMode: string
  signal: AbortSignal
  /** 子会话端到端 trace id（orchestrate 生成）：显式设进 X-Trace-Id，REST 预建与
   *  后续 ACP 帧 _meta.traceId 同链可查。不传则由全局补丁 fetch 自动注入独立 id
   *  （覆盖策略：已设非空值时补丁 fetch 保留不另生成，spec 规则 3）。 */
  traceId?: string
  fetchImpl?: typeof globalThis.fetch
}

export async function httpCreateSession(
  opts: HttpCreateOpts,
): Promise<{ ok: true; user_session_id: string } | { ok: false; message: string }> {
  const { env, title, processMode, signal, traceId } = opts
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  if (!env.bearer) return { ok: false, message: 'bearer missing' }
  if (!env.serverUrl || !env.adeResourceId) return { ok: false, message: 'serverUrl/resourceId missing' }
  const base = env.serverUrl.replace(/\/+$/, '')
  const url = `${base}/loom/ade/${env.adeResourceId}/worker/api/session/create`
  const body = {
    workspace_id: env.identity.workspace_id,
    // 空则整键省略（2026-07-27 与三条 ACP 路统一）：服务端现按 workspace_metadata.user_id 归属、
    // 不读本键，改造同步进行中；届时按「取到即用」实现的话，空串会顶掉服务端自己的兜底。
    ...(env.identity.user_id ? { user_id: env.identity.user_id } : {}),
    ade_id: env.identity.ade_id,
    ade_role: env.identity.ade_role,
    // 当前 ADE 绑定项目；空串照发（服务端可选字段，缺省同现状），见 identity 类型注释
    project_id: env.identity.project_id,
    process_mode: processMode,
    title: title ?? '',
    // 与宿主 workspace 注册同侧（loom-config CLIENT_TYPE_APP 的等价小副本，内核 Bun 不能 import）：
    // 缺省会落 "web"，按 client_type 过滤的会话列表出现归属错乱（adeworker feat/acp_lqs 实测）。
    // LLM 隧道会话不走本 HTTP 路径（tunnelClient 同连接 session/new 自带 client_type=app）。
    client_type: 'app',
    // session_type=A2A(2)（2026-07-24 决策，取代此前「暂不发、服务端兜 0」）：子会话是 agent
    // 自建会话，与主 agent 的用户对话（CHAT=0）分开归类；ACP 路 acpClient session/new 同口径。
    session_type: LOOM_SESSION_TYPE_A2A,
  }
  let json: unknown
  try {
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.bearer}`,
        ...(traceId ? { 'X-Trace-Id': traceId } : {}),
      },
      body: JSON.stringify(body),
      signal,
    })
    if (!resp.ok) return { ok: false, message: `HTTP ${resp.status}` }
    json = await resp.json()
  } catch (err) {
    return { ok: false, message: (err instanceof Error ? err.message : String(err)).slice(0, 200) }
  }
  const unwrapped = unwrapWorkerResponse(json)
  if (!unwrapped.ok) return { ok: false, message: unwrapped.message }
  const data = unwrapped.data
  const id = data && typeof data === 'object' ? (data as Record<string, unknown>).user_session_id : undefined
  if (typeof id !== 'string' || !id) return { ok: false, message: 'user_session_id missing in response' }
  return { ok: true, user_session_id: id }
}
