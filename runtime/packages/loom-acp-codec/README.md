# @loom/acp-codec

ACP v2 ↔ typed v1 ServerEvent 双向 codec（叶子包）。

> 用词：本包做的是 **ACP v2 与内部 typed v1 事件之间的编解码**。
> 「方言 / dialect」在本仓专指**服务端说的是哪种 ACP 变体**——载体是 `@loom/icode-sdk`
> `AcpSessionOptions.dialect`（`"v2" | "ade"`）。那是 SDK 层的概念，本包**不感知**：
> `InboundTranslator` 的构造入参只有 `{ now }`，入站按 v2 基线解析，不认识的
> `session/update` 变体一律计 `unknownDropped` 丢弃。
> 此前标题写作「方言 codec」，同一个词在同一个包里指了两件事，已改掉。

- 设计 spec：[docs/specs/2026-07-02-acp-dialect-codec-design.md](../../docs/specs/2026-07-02-acp-dialect-codec-design.md)
- 协议快照：`vendor/acp-v2/`（升级流程见 [SNAPSHOT.md](vendor/acp-v2/SNAPSHOT.md)，漂移检查 `npm run check:acp-drift`）
- 消费方：`@loom/icode-sdk` 的 `AcpSession`（宿主 adapter 以下零感知）

## 结构

```
src/
├── wire/        # JSON-RPC 帧层 + v2 载荷宽进 Zod schema（未知变体降级不 throw）
├── inbound/     # 聚合器（消息/工具/plan）+ sessionUpdate → v1 事件映射 + 生命周期/错误表
├── outbound/    # SessionLike 调用 → ACP 方法帧构造 + 权限决策映射
├── modeMapping.ts  # 权限模式 ↔ valueId 双向 SSOT（CONTRACT-PENDING）
└── version.ts   # ACP_PROTOCOL_VERSION = 2（fail-closed）
```

## 红线

- 只依赖 zod（运行时）+ @loom/host-protocol（仅 import type）；禁止依赖 @loom/icode-sdk（循环）
- 宽进严出：入站容错降级；出站帧由 `src/__tests__/outbound-schema.test.ts` 按 vendor schema 钉死
- golden fixtures（`test/fixtures/`）：帧序列 → v1 事件序列逐步比对，改映射必须过
