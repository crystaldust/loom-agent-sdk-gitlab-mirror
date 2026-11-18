/**
 * adeworker 会话类型（`session_type`）的取值与归类口径 —— 面向 adeworker 的建会话帧共用一处。
 *
 * 服务端契约：`worker/api/agent/session_api_model.py` `session_type: Optional[int] = 0`
 *（枚举注释登记的是 0=普通对话 / 1=定时任务 / 2=A2A），ACP 与 REST 两个入口都是
 * `params.get("session_type") or 0`（`acp_api.py` / `session_api.py`）—— 字段是裸 int、
 * 不校验取值也没有任何过滤查询消费它，所以客户端发未登记的值不会被拒。
 *
 * 归类口径（2026-07-24 决策）：
 *   - 主 agent 的用户对话（LLM 隧道 session/new、宿主主会话 ade session/new）→ MAIN(3)
 *   - agent 自建的子会话（AdeSubsessionTool 的 ACP 路与 REST 路，含知识库工具复用同链）→ A2A(2)
 *
 * ⚠️ MAIN=3 是**与后端已达成协议、但服务端改动尚未提交**的取值：本仓可见的 adeworker 分支
 *（dev / main / feat/acp_lqs @2026-07-23）枚举仍只登记 0/1/2。客户端可以先发——字段是裸 int、
 * 两个入口 `or 0` 都不校验取值，未登记期只是落库成 3 而无人解读，不会被拒；等服务端提交后语义生效。
 *
 * 宿主侧（TS 扩展）的等价常量在 `packages/loom-acp-codec/src/outbound/requests.ts`
 *（内核 Bun 不 import packages/*，两份必须同值；`test/shared/sessionTypeParity.contract.test.ts` 守护）。
 */

/** 主 agent 会话：用户与主 agent 的对话（隧道会话同此类）。 */
export const LOOM_SESSION_TYPE_MAIN = 3

/** A2A：agent 自建的子会话（不是用户直接发起的对话）。 */
export const LOOM_SESSION_TYPE_A2A = 2
