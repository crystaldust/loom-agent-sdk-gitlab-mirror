import { describe, it, expect } from "bun:test"
import { APIError } from "@anthropic-ai/sdk"
import {
  buildLlmTunnelInternalErrorDetail,
  LLM_TUNNEL_INTERNAL_ERROR_MESSAGE,
} from "../llmTunnel/internalError.js"
import { buildErrorNotice, errorNoticeFrame, formatBlacklistRules, shellBlacklistBlockedNotice, yieldErrorNotice } from "./errorNotice"
import { buildRoutingGuardErrorDetail } from "../llmTunnel/routingGuardError.js"

const DIAGNOSTIC_ID = "5bb7f8be2bde4f099028dd6244d7fe41"

describe("buildErrorNotice", () => {
  it("401 → auth_expired critical", () => {
    expect(buildErrorNotice(401)).toEqual({
      error_code: "auth_expired",
      severity: "critical",
      message: "登录已失效（鉴权返回 401），请重新登录。",
      suggested_action: "relogin",
    })
  })
  it("403（已认证无权限）不产 auth_expired", () => {
    expect(buildErrorNotice(403)).toBeNull()
  })
  it("非鉴权 status 返回 null", () => {
    expect(buildErrorNotice(500)).toBeNull()
    expect(buildErrorNotice(undefined)).toBeNull()
  })
})

describe("errorNoticeFrame", () => {
  it("401 → 完整 stdout 帧", () => {
    expect(errorNoticeFrame(401)).toEqual({
      type: "system",
      subtype: "error_notice",
      error_code: "auth_expired",
      severity: "critical",
      message: "登录已失效（鉴权返回 401），请重新登录。",
      suggested_action: "relogin",
    })
  })
  it("非鉴权 → null", () => {
    expect(errorNoticeFrame(500)).toBeNull()
  })
})

describe("yieldErrorNotice", () => {
  it("APIError-shaped object with status 401 yields frame", () => {
    const frames = Array.from(yieldErrorNotice({ status: 401 }))
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ type: "system", subtype: "error_notice", error_code: "auth_expired" })
  })
  it("plain Error (no .status) yields nothing", () => {
    expect(Array.from(yieldErrorNotice(new Error("off")))).toHaveLength(0)
  })
  it("status 403 yields nothing", () => {
    expect(Array.from(yieldErrorNotice({ status: 403 }))).toHaveLength(0)
  })
  it("LLM Tunnel -32603 的 502 结构化错误只产一帧终态通知", () => {
    const error = new APIError(
      502,
      { type: "error", error: buildLlmTunnelInternalErrorDetail(DIAGNOSTIC_ID) },
      undefined,
      new Headers(),
    )
    expect(Array.from(yieldErrorNotice(error))).toEqual([{
      type: "system",
      subtype: "error_notice",
      error_code: "llm_tunnel_internal_error",
      severity: "critical",
      message: `${LLM_TUNNEL_INTERNAL_ERROR_MESSAGE.slice(0, -1)}；可重试，持续出现时请提供诊断 ID。`,
      suggested_action: "retry",
      terminal: true,
      diagnostic_id: DIAGNOSTIC_ID,
    }])
  })
  it("普通 502 不冒充 LLM Tunnel 内部错误", () => {
    const error = new APIError(502, { type: "error", error: { type: "api_error" } }, undefined, new Headers())
    expect(Array.from(yieldErrorNotice(error))).toHaveLength(0)
  })
  it("模型路由 guard 错误产出 typed terminal notice", () => {
    const error = new APIError(
      409,
      { type: "error", error: buildRoutingGuardErrorDetail("model_routing_stale", "route stale") },
      undefined,
      new Headers(),
    )
    expect(Array.from(yieldErrorNotice(error))).toEqual([{
      type: "system",
      subtype: "error_notice",
      error_code: "model_routing_stale",
      severity: "warning",
      message: "route stale",
      suggested_action: "reload_model_route",
      terminal: true,
      retryable: true,
    }])
  })
})

describe("shellBlacklistBlockedNotice", () => {
  it("形状与文案（spec 2026-08-04 §5.5）", () => {
    expect(shellBlacklistBlockedNotice(["rm -rf", "curl"])).toEqual({
      type: "system",
      subtype: "error_notice",
      error_code: "shell_blacklist_blocked",
      severity: "warning",
      message: "命中企业命令黑名单（规则：rm -rf、curl），本轮已停止。可调整指令后继续。",
    })
  })
  it("规则去重", () => {
    expect(shellBlacklistBlockedNotice(["rm", "rm"]).message).toBe(
      "命中企业命令黑名单（规则：rm），本轮已停止。可调整指令后继续。",
    )
  })
})

describe("formatBlacklistRules", () => {
  it("去重 + 顿号连接", () => {
    expect(formatBlacklistRules(["rm -rf", "curl", "rm -rf"])).toBe("rm -rf、curl")
  })
  // 服务端对缺字段兜底产空串（CR §3.2）：直接内插会渲染出「规则：」空洞
  it("空串条目丢弃，全空回落「未知规则」", () => {
    expect(formatBlacklistRules(["", "rm"])).toBe("rm")
    expect(formatBlacklistRules([""])).toBe("未知规则")
    expect(formatBlacklistRules([])).toBe("未知规则")
  })
})
