/**
 * 业务实体载荷（Data）层 — 与具体 IPC 通道无关。
 *
 * 这一层定义不带 `type` 字段的纯数据 schema，可被多种 host 复用：
 * - loom-vscode webview：在 src/webview/*.ts 内包消息壳后通过 postMessage 传输
 * - loomx Electron：通过 contextBridge 暴露的具名 RPC 直接消费
 *
 * 设计约束：
 * 1. 只放纯载荷 schema，禁止 discriminated union / type 字面量
 * 2. 不 import 任何 webview/* 内容，作为底层
 * 3. 命名统一以 `*Data` 后缀（兼容现有 *Info / *Entry / *Event 等别名）
 */
export * from "./chat.js"
export * from "./imageContext.js"
export * from "./permission.js"
export * from "./auth.js"
export * from "./mcp.js"
export * from "./history.js"
export * from "./hook.js"
export * from "./skills.js"
export * from "./files.js"
export * from "./memory.js"
export * from "./plugin.js"
export * from "./slashCommands.js"
export * from "./subagent.js"
export * from "./token.js"
export * from "./outputStyle.js"
export * from "./update.js"
export * from "./settings.js"
export * from "./permission-decision.js"
export * from "./thinking.js"
export * from "./toast-tone.js"
export * from "./timing.js"
export * from "./log.js"
export * from "./log-redact.js"
export * from "./log-secret-fields.js"
export * from "./logQuery.js"
export * from "./updateChannel.js"
export * from "./errorNotice.js"
export * from "./capabilities.js"
export * from "./webviewDispatch.js"
export * from "./modelRouting.js"
export * from "./sessionChanges.js"
export * from "./review.js"
export * from "./remoteExecution.js"
export * from "./remoteDirectory.js"
export * from "./conversationFork.js"
