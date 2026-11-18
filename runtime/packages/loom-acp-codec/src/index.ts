/**
 * @loom/acp-codec —— ACP v2 ↔ typed v1 ServerEvent 双向 codec（不感知 ade/v2 方言，见 README）。
 *
 * 设计 spec：docs/specs/2026-07-02-acp-dialect-codec-design.md
 * 协议快照：vendor/acp-v2（commit 7a6b842，升级流程见 SNAPSHOT.md）
 *
 * 依赖方向（红线）：只依赖 zod（运行时）+ @loom/host-protocol（仅 import type，devDep）。
 * 禁止依赖 @loom/icode-sdk —— AcpSession 在 SDK 侧消费本包，反向引用即循环。
 */

export * from "./version"
export * from "./modeMapping"
export * from "./wire/jsonrpc"
export * from "./wire/schemas"
export * from "./wire/integrationCapabilities"
export * from "./wire/subagentCapabilities"
export * from "./wire/integrationSubsessionCapabilities"
export * from "./inbound/aggregator"
export * from "./inbound/translate"
export * from "./inbound/lifecycle"
export * from "./inbound/errors"
export * from "./outbound/requests"
export * from "./outbound/permission"
