import type { SubsessionEnv } from './types.js'
import { logForDebugging } from '../../utils/debug.js'

/**
 * 从 \n 分隔的 LOOM_API_CUSTOM_HEADERS 里取 Authorization 的 Bearer token。
 *
 * 必须按行拆 + 严格比对 header 名。旧的无锚正则 /Authorization:\s*Bearer\s+(\S+)/i 会先在
 * `Proxy-Authorization: Bearer <网关 token>` / `X-Authorization: ...` 上命中子串：TS transport
 * 合并 host 自定义头时只剔除 name 恰为 Authorization 的行（subprocess.ts stripAuthorizationLines），
 * 其余 *-Authorization 头原样保留、且拼在 loom 那行之前 → 子会话 REST/WS 拿到网关 token → KB 401。
 * 主链路（client.ts getCustomHeaders 本就按行解析）却一切正常，故障面极难定位。
 *
 * 多条 Authorization 时取最后一条，与 getCustomHeaders 写 map 的 last-wins 同口径 ——
 * 子会话用的 bearer 必须与主链路实际发出的那个一致。
 */
export function parseBearer(raw: string | undefined): string {
  if (!raw) return ''
  let token = ''
  for (const line of raw.split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    if (line.slice(0, colon).trim().toLowerCase() !== 'authorization') continue
    const m = /^Bearer\s+(\S+)/i.exec(line.slice(colon + 1).trim())
    if (m) token = m[1]
  }
  return token
}

/**
 * endpoint scheme 不合法的统一文案。
 *
 * 提成常量的理由与 TUNNEL_DISABLED_REASON 那两条同款：兜底开关的豁免判定要靠它判别，字面量
 * 散在消费点时新增豁免必漏 —— 本条此前就漏在 tunnelFetch 的两处枚举之外，后果是「endpoint
 * 非空但 scheme 不合法」叠加「用户关掉 SSE 兜底」时每条消息硬失败、客户端不可用。
 *
 * 定义在本文件而非 tunnelEnv：本文件是叶子（只依赖 types 与 debug），tunnelEnv 反向依赖它。
 */
export const ENDPOINT_SCHEME_REASON = 'endpoint scheme not allowed (need wss://, or same-origin ws:// on http deployment)'

/**
 * http 私有化部署的同源放行（spec 2026-08-12-acp-tunnel-http-deployment-design §5）。
 *
 * 客户服务端无证书、只能以 http 提供服务时，宿主按 serverUrl 派生出的 endpoint 必然是 ws://，
 * 撞上强制 wss 门禁后隧道与子会话链路整条静默不生效，此前只能逐个客户远程指导设
 * LOOM_ALLOW_INSECURE_ACP=1。判据放在这里而不是宿主注入层：LOOM_SERVER_URL 已是四个 spawner
 * 恒注入的键，内核拿得到判定所需的全部信息，一处改动覆盖五个客户端形态（VSCode / IntelliJ /
 * Visual Studio / loom-cli / loomx），不引入跨语言平行实现。
 *
 * 安全论证：serverUrl 是 http 意味着凭证与模型输出本来就明文经过同一条网络路径，同一 host 上
 * 把 wss 降为 ws 不引入新的暴露面。同源约束（host 含端口逐字相等）保证放宽范围不越过「客户
 * 已经在明文使用的那台主机」—— 跨 host 的 ws override 仍要显式逃生口。
 *
 * 三处 fail-closed：serverUrl 非 http 前缀、任一端 URL 解析失败、serverUrl 缺失，一律不放行。
 */
function isInsecureSameOriginEndpoint(endpoint: string): boolean {
  const serverUrl = (process.env.LOOM_SERVER_URL ?? '').trim()
  if (!serverUrl.toLowerCase().startsWith('http://')) return false
  try {
    // 比 host 而非 hostname：http 私有化部署常带非标准端口，端口不同即不同源。
    // WHATWG URL 对 ws/http 同样按 80、wss/https 按 443 剥默认端口，两端口径一致。
    return new URL(endpoint).host === new URL(serverUrl).host
  } catch {
    return false
  }
}

/** ws:// 只在受控开发环境（NODE_ENV=test / 显式 LOOM_ALLOW_INSECURE_ACP=1）或 http 私有化部署的
 *  同源端点上放行；否则强制 wss://。 */
export function isEndpointAllowed(endpoint: string): boolean {
  if (endpoint.startsWith('wss://')) return true
  if (endpoint.startsWith('ws://')) {
    return (
      process.env.NODE_ENV === 'test' ||
      process.env.LOOM_ALLOW_INSECURE_ACP === '1' ||
      isInsecureSameOriginEndpoint(endpoint)
    )
  }
  return false
}

/**
 * 工具可见性门控 SSOT：endpoint 非空 **且** scheme 被允许。
 *
 * 两个 isEnabled() 原先只看非空，与 readSubsessionEnv 的允许规则不是同一把尺：私有化 http 部署下
 * buildAcpSubsessionEndpoint 会派生出 ws://…，工具因此对模型可见，但每次调用恒返回
 * ENDPOINT_SCHEME_REASON —— 正是 AskKnowledgeBaseTool 注释里说「不暴露一调用就 unavailable
 * 的死工具」要防的情形。scheme 是静态条件（永远不会自行变可用），与 workspace_id 缺失那种
 * 「窗口极小、注册几乎恒成功」的瞬态不同，后者按 spec 保持可见。
 */
export function isSubsessionEndpointUsable(): boolean {
  const endpoint = (process.env.LOOM_ACP_SUBSESSION_ENDPOINT ?? '').trim()
  return endpoint.length > 0 && isEndpointAllowed(endpoint)
}

/** ACP 建会话身份五字段（workspace_id 必填校验在各调用方，其余 best-effort）：
 *  readSubsessionEnv 与 readLlmTunnelEnv 共用同一份读取——隧道 session/new 与子会话建会话
 *  带的身份必须同源，identity 契约加字段只改这一处。 */
export function readAcpIdentity(workspace_id: string): SubsessionEnv['identity'] {
  return {
    user_id: (process.env.ICODE_USER_ID ?? '').trim(),
    ade_id: (process.env.ICODE_ADE_ID ?? '').trim(),
    workspace_id,
    ade_role: (process.env.LOOM_ADE_ROLE ?? '').trim(),
    project_id: (process.env.LOOM_PROJECT_ID ?? '').trim(),
  }
}

export function readSubsessionEnv(): { ok: true; env: SubsessionEnv } | { ok: false; message: string } {
  const endpoint = (process.env.LOOM_ACP_SUBSESSION_ENDPOINT ?? '').trim()
  if (!endpoint) return { ok: false, message: 'LOOM_ACP_SUBSESSION_ENDPOINT missing' }
  if (!isEndpointAllowed(endpoint)) return { ok: false, message: ENDPOINT_SCHEME_REASON }
  const workspace_id = (process.env.LOOM_WORKSPACE_ID ?? '').trim()
  if (!workspace_id) return { ok: false, message: 'LOOM_WORKSPACE_ID missing' }
  const rawMode = (process.env.LOOM_SUBSESSION_CREATE_MODE ?? '').trim()
  if (rawMode && rawMode !== 'acp' && rawMode !== 'http') logForDebugging(`[ade_subsession] unknown LOOM_SUBSESSION_CREATE_MODE=${rawMode}, falling back to acp`)
  const createMode = normalizeSubsessionCreateMode(rawMode)
  return {
    ok: true,
    env: {
      endpoint,
      createMode,
      serverUrl: (process.env.LOOM_SERVER_URL ?? '').trim(),
      adeResourceId: (process.env.LOOM_ADE_RESOURCE_ID ?? '').trim(),
      bearer: parseBearer(process.env.LOOM_API_CUSTOM_HEADERS),
      identity: readAcpIdentity(workspace_id),
    },
  }
}

/** iCode 默认语义：只有显式 http 走 REST 预建；缺失、空白、非法值统一走 ACP session/new。 */
export function normalizeSubsessionCreateMode(rawMode: string | undefined): 'http' | 'acp' {
  return (rawMode ?? '').trim() === 'http' ? 'http' : 'acp'
}
