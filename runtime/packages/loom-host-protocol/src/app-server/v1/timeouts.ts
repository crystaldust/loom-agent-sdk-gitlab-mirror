// 北极星 Phase 6 收尾：app-server 控制面 RPC 超时常量 SSOT。
//
// 塌缩后 daemon 是唯一会话来源，daemon「活着但 wedge（不回 ack 也不退出）」时不带超时的控制面 RPC 会永挂——
// cancel/dispose/idle 看门狗全部被致盲。三宿主 client（TS SDK / IntelliJ Kotlin / VS C#）必须对同一类操作用
// 同一超时值，否则 review/排查现场行为偏离。
//
// 本文件是 SSOT，由 scripts/gen-app-server-timeouts.ts 生成三端常量产物：
//   - packages/icode-sdk/src/generated/appServerTimeouts.ts（SDK 内部 import）
//   - intellij/src/main/kotlin/com/coda/loom/intellij/agent/cli/generated/LoomAppServerTimeouts.kt
//   - visual-studio/Agent/Cli/Generated/LoomAppServerTimeouts.cs
//
// 改动协议：直接编辑本文件 → 跑 `npm run gen:app-server-timeouts` 重生三端 → `check:app-server-timeouts`
// 守一致。三端产物 banner 标 generated（禁止手改）。

export interface AppServerTimeoutEntry {
  /** 常量数值（ms）。 */
  readonly valueMs: number
  /** Kotlin/C# 常量名（PascalCase）。Kotlin 加 `_MS` 后缀的传统命名走 TS_NAME。 */
  readonly pascalName: string
  /** TS 常量名（SCREAMING_SNAKE_CASE）。 */
  readonly tsName: string
  /** 文档注释（多行）。 */
  readonly doc: string
}

/**
 * 控制面 RPC 超时常量集合（按 TS 名字字典序）。新增条目须同时给 valueMs / pascalName / tsName / doc。
 */
export const APP_SERVER_TIMEOUTS = {
  CONTROL_RPC_TIMEOUT_MS: {
    valueMs: 5_000,
    pascalName: "ControlRpcMs",
    tsName: "CONTROL_RPC_TIMEOUT_MS",
    doc: [
      "短控制面 RPC 超时（ms）：interrupt / setPermissionMode / mcpStatus /",
      "permission/respond——低延迟操作，daemon 健康时亚秒级回包。超时即视为 wedge，",
      "调用方摘除 pending + 抛 TimeoutException 让看门狗 / cancel / dispose 不被致盲。",
    ].join("\n"),
  },
  CONTROL_RPC_TIMEOUT_LONG_MS: {
    valueMs: 10_000,
    pascalName: "ControlRpcLongMs",
    tsName: "CONTROL_RPC_TIMEOUT_LONG_MS",
    doc: [
      "长控制面 RPC 超时（ms）：reloadCommands / mcpReconnect / thread/stop——",
      "拉取/重连类，加载稍慢但仍须有界防 wedge。turn/send 不在此列（ack 在 turn 终态才回，不限）。",
    ].join("\n"),
  },
  DEFAULT_INITIALIZE_TIMEOUT_MS: {
    valueMs: 30_000,
    pascalName: "InitializeMs",
    tsName: "DEFAULT_INITIALIZE_TIMEOUT_MS",
    doc: [
      "initialize 握手超时（ms）：daemon spawn 成功但永不回 initialize 响应",
      "（典型：老 binary 无 daemon 入口、忽略 LOOM_APP_SERVER 停在交互模式读 stdin）——",
      "无超时则启动永挂。健康 daemon 亚秒级回包；但冷启动的大 binary 首次 exec（macOS 首启",
      "扫描 + 冷盘读入）叠加启动风暴榨干宿主事件循环时，握手/响应处理会拖到十几秒——",
      "2026-07-08 实测 15s 在 Java 项目启动风暴下超时（exthost 多扩展激活耗 15~45s），故放宽到 30s。",
      "配合 SDK 的 start 有界重试（MAX_DAEMON_START_RETRIES）覆盖更长风暴。",
    ].join("\n"),
  },
  DEFAULT_THREAD_START_TIMEOUT_MS: {
    valueMs: 30_000,
    pascalName: "ThreadStartMs",
    tsName: "DEFAULT_THREAD_START_TIMEOUT_MS",
    doc: [
      "thread/start 超时（ms）：会话建立 RPC（建 per-thread State + 灌历史 + 设权限模式），",
      "可能灌大历史但仍须有界。daemon initialize 成功后若活着不回 thread/start，",
      "openThread / 宿主 cliStarting 会无限卡住——超时即抛 TimeoutException，",
      "调用方必须 stopProcess 杀坏 daemon 防 late thread 泄漏。",
      "与 initialize 同放宽到 30s：同一启动风暴下事件循环 starvation 同样会拖慢首个 thread/start。",
    ].join("\n"),
  },
} as const satisfies Record<string, AppServerTimeoutEntry>

export type AppServerTimeoutKey = keyof typeof APP_SERVER_TIMEOUTS

/**
 * 顺序列表（生成时迭代用）。把常量按声明顺序导出，跨端产物的顺序与本文件一致。
 */
export const APP_SERVER_TIMEOUT_ENTRIES: readonly AppServerTimeoutEntry[] = [
  APP_SERVER_TIMEOUTS.CONTROL_RPC_TIMEOUT_MS,
  APP_SERVER_TIMEOUTS.CONTROL_RPC_TIMEOUT_LONG_MS,
  APP_SERVER_TIMEOUTS.DEFAULT_INITIALIZE_TIMEOUT_MS,
  APP_SERVER_TIMEOUTS.DEFAULT_THREAD_START_TIMEOUT_MS,
]

// 便利常量（TS 消费方直接 import）：与 gen 产物字段名一致。
export const CONTROL_RPC_TIMEOUT_MS = APP_SERVER_TIMEOUTS.CONTROL_RPC_TIMEOUT_MS.valueMs
export const CONTROL_RPC_TIMEOUT_LONG_MS = APP_SERVER_TIMEOUTS.CONTROL_RPC_TIMEOUT_LONG_MS.valueMs
export const DEFAULT_INITIALIZE_TIMEOUT_MS = APP_SERVER_TIMEOUTS.DEFAULT_INITIALIZE_TIMEOUT_MS.valueMs
export const DEFAULT_THREAD_START_TIMEOUT_MS = APP_SERVER_TIMEOUTS.DEFAULT_THREAD_START_TIMEOUT_MS.valueMs
