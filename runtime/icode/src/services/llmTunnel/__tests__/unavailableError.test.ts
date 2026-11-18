import { describe, expect, test } from "bun:test";
import { buildLlmTunnelUnavailableDetail } from "../unavailableError.js";

const DIAGNOSTIC_ID = "5bb7f8be2bde4f099028dd6244d7fe41";

describe("buildLlmTunnelUnavailableDetail", () => {
  test.each([
    ["disabled", "endpoint_invalid", "restart_session"],
    ["endpoint missing", "endpoint_invalid", "restart_session"],
    ["capability unavailable", "capability_unavailable", "retry"],
    ["unavailable mid-flight", "unavailable_mid_flight", "retry"],
    ["bearer missing (wss auth required)", "auth_missing", "relogin"],
    [
      "LOOM_WORKSPACE_ID missing (session/new required)",
      "workspace_missing",
      "restart_session",
    ],
    [
      "endpoint scheme not allowed (need wss://, or same-origin ws:// on http deployment)",
      "endpoint_invalid",
      "open_settings",
    ],
  ] as const)("%s", (rawReason, reason, action) => {
    expect(
      buildLlmTunnelUnavailableDetail(rawReason, DIAGNOSTIC_ID),
    ).toMatchObject({
      type: "invalid_request_error",
      code: "llm_tunnel_unavailable",
      reason,
      suggested_action: action,
      diagnostic_id: DIAGNOSTIC_ID,
    });
  });

  test("未知原因不提供主动作", () => {
    const detail = buildLlmTunnelUnavailableDetail(
      "socket state changed",
      DIAGNOSTIC_ID,
    );
    expect(detail.reason).toBe("unknown");
    expect(detail).not.toHaveProperty("suggested_action");
  });

  test.each(["__proto__", "constructor", "toString"])(
    "Object.prototype 键 %s 仍按未知原因处理",
    (rawReason) => {
      const detail = buildLlmTunnelUnavailableDetail(rawReason, DIAGNOSTIC_ID);
      expect(detail.reason).toBe("unknown");
      expect(detail).not.toHaveProperty("suggested_action");
    },
  );
});
