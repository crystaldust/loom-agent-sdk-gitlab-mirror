import { redactUrlCredentials, sanitizeLogMeta, scrubSecrets } from "./log-redact.js"
import rules from "./log-redact-rules.json"

// 落盘秘密文本字段的 SSOT + 集中兜底脱敏（防御纵深）。
//
// 背景：LogEvent 的自由文本字段（bodyPreview / errorDetail / *Preview 等）携带 prompt、
// 模型响应、错误 body，是凭证泄漏面最大的一层。这些字段历来靠各 callsite 自觉调
// scrubSecrets，logger 的 redactEvent 只擦结构化标识符（toolName/urlPath/...）不兜底。
// 新增字段或新宿主端口忘了 callsite scrub = 明文落盘、无任何机器拦截（红队 2026-06-26 #1）。
//
// 解法两件套：
//   1) scrubSecretTextFields —— 落盘前对下列路径再过一遍 scrubSecrets（幂等，不破坏
//      callsite 既有 scrub），由宿主 SessionLogger.redactEvent 统一调用，作为最终安全网。
//   2) log-secret-fields.coverage.test.ts —— 遍历 LogEventSchema 的全部自由 string 字段，
//      断言每个都被分类进 SECRET_TEXT_FIELD_PATHS（兜底擦）或 NON_SECRET_STRING_FIELD_PATHS
//      （显式豁免）。新增未分类 string 字段即红，逼作者表态（进 verify via test:host-protocol）。

/**
 * 携带秘密的自由文本字段路径（落盘前 scrubSecretTextFields 兜底擦除）。dot-path 含嵌套。
 * SSOT = log-redact-rules.json 的 secretTextFieldPaths —— 五端（TS / 内核 / IntelliJ / VS /
 * loom-cli）共用同一份，原生宿主的 scrubSecretTextFields 也读它（改一处全宿主生效）。
 */
export const SECRET_TEXT_FIELD_PATHS: readonly string[] = (rules as { secretTextFieldPaths?: string[] })
  .secretTextFieldPaths ?? []

/**
 * 非秘密自由 string 字段的显式豁免清单。这里只放「确认不会承载凭证/用户敏感正文」的
 * 结构化字段（id、版本号、host、已脱敏路径、枚举外的标识符等）。新增 string 字段若属
 * 此类，加到这里；若可能承载秘密，加到 SECRET_TEXT_FIELD_PATHS。二者都不加 → gate 红。
 * 注：z.enum 字段已被 gate 自动豁免（取值受限，不在此列）。
 */
export const NON_SECRET_STRING_FIELD_PATHS: readonly string[] = [
  "sessionId",
  // session_begin
  "tabId",
  "adeId",
  "modelName",
  "cliVersion",
  "loomVersion",
  "userId",
  "os",
  "nodeVersion",
  "cwd",
  "title",
  "linkedChatSessionId",
  // turn_*
  "turnId",
  // model_call
  "callId",
  "parentToolUseId",
  // tool_call / subagent
  "useId",
  "toolName",
  "agentType",
  // permission
  "toolUseId",
  "mode", // 权限模式（default/acceptEdits/bypassPermissions/plan），z.string() 仅为前向兼容
  // trace_request / trace_link / network_detail
  "traceId",
  "method",
  "urlHost",
  "urlPath",
  // cli_event
  "message",
  // cli_lifecycle
  "signal",
  // user_action.meta（command 另由 redactEvent 的 redactSlashCommand 处理；mode 为权限模式枚举值）
  "meta.command",
  "meta.mode",
  // network_detail request/response
  "request.method",
  "request.urlHost",
  "request.urlPath",
  "request.bodySha256",
  "request.contentType",
  "response.bodySha256",
  "response.contentType",
]

function getAtPath(obj: Record<string, unknown>, path: string): unknown {
  const segs = path.split(".")
  let cur: unknown = obj
  for (const s of segs) {
    if (cur == null || typeof cur !== "object") return undefined
    cur = (cur as Record<string, unknown>)[s]
  }
  return cur
}

/**
 * 对 SECRET_TEXT_FIELD_PATHS 的每个路径就地兜底 scrubSecrets（幂等）。返回浅克隆（嵌套
 * request/response 命中时同步克隆，避免改到 caller 的对象）。落盘前最终安全网，不替代
 * callsite scrub（callsite 仍负责截断 / size / sha 等语义）。
 */
export function scrubSecretTextFields<T extends Record<string, unknown>>(event: T): T {
  let out: Record<string, unknown> | null = null
  for (const path of SECRET_TEXT_FIELD_PATHS) {
    const value = getAtPath(out ?? event, path)
    if (typeof value !== "string" || value.length === 0) continue
    const scrubbed = scrubSecrets(redactUrlCredentials(value))
    if (scrubbed === value) continue
    if (!out) out = { ...event }
    const segs = path.split(".")
    if (segs.length === 1) {
      out[segs[0]] = scrubbed
    } else {
      // 仅支持一层嵌套（request.x / response.x），与 schema 形状一致
      const [parent, child] = segs
      const parentObj = out[parent]
      if (parentObj && typeof parentObj === "object") {
        out[parent] = { ...(parentObj as Record<string, unknown>), [child]: scrubbed }
      }
    }
  }

  // 兜底擦除 cli_event.message 中的秘密与 URL query 凭证
  const current = out ?? event
  if (typeof current.message === "string" && current.message.length > 0) {
    const scrubbedMsg = scrubSecrets(redactUrlCredentials(current.message))
    if (scrubbedMsg !== current.message) {
      if (!out) out = { ...event }
      out.message = scrubbedMsg
    }
  }

  // 兜底递归脱敏 meta（如 cli_event.meta 任意字典；对 user_action.meta 同样幂等安全）
  if (current.meta && typeof current.meta === "object") {
    const sanitizedMeta = sanitizeLogMeta(current.meta)
    if (!out) out = { ...event }
    out.meta = sanitizedMeta
  }

  return (out as T) ?? event
}
