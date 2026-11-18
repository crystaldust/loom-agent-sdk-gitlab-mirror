/**
 * Webview ↔ Host 协议版本号。
 *
 * 与 SDK_PROTOCOL_VERSION 不同：那个管 Layer 2 ↔ Layer 3（host ↔ icode binary）。
 * 这个管 Layer 1 ↔ Layer 2（webview-ui ↔ host adapter）。
 *
 * 升级规则：
 * - 兼容性变更（加可选字段、加新消息类型）：minor 自增
 * - 破坏性变更（改字段语义、删字段、改必填）：major 自增 + 文档迁移指南
 *
 * 0.3.0（2026-07-10）：删除 memory:open-dialog 消息。按字面属"删消息"，但该消息
 * 自诞生起从未接线（无任何宿主版本发送过、webview 从未有处理器），行为上无破坏面，
 * 故按 minor 演进、不出迁移指南。
 *
 * 0.4.0（2026-08-03）：openFile 新增可选 sessionPathHint（webview 用会话内路径为
 * 简写引用算出的候选完整路径）。纯增量可选字段：不认它的旧宿主忽略即可，回落到
 * 原有的字面路径解析，无破坏面。
 *
 * 0.5.0（2026-08-21）：changeSummary 新增可选 toolUseId / timestamp，用于三宿主在
 * 实时与历史重放路径恢复同一变更分组语义；旧宿主缺字段时保守降级为不跨工具卡分组。
 *
 * 0.6.0（2026-09-07）：新增 sessionChanges 域（spec 2026-09-07-composer-diff-summary）：
 * Ready 增加可选 capabilities、新 webview 消息 sessionChanges / sessionChangesBinding /
 * refreshSessionChanges / openSessionFileDiff / sessionFileDiffResult。纯增量：旧 webview
 * 不带 capabilities 照常解析，旧宿主不发送新消息即无影响。
 */
export const HOST_PROTOCOL_VERSION = "0.6.0"
