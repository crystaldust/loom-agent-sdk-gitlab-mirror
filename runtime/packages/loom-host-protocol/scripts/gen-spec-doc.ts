/**
 * 从 schemas/webview-host.json 自动生成 docs/spec/webview-host-protocol.md。
 *
 * 设计：
 * - 按域分组（chat / permission / auth / ...）打印消息表
 * - 每条消息一个表格：字段名 / 类型 / 必填 / 描述
 * - 域级 union（XxxFromWebviewSchema / XxxFromExtensionSchema）作为索引
 * - 顶部 hand-written 段：协议总览 + 时序图占位（v1 留 TODO）
 *
 * 用法：bun run scripts/gen-spec-doc.ts
 * 输出：docs/spec/webview-host-protocol.md（仓库根 docs/）
 */

import { readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { HOST_PROTOCOL_VERSION } from "../src/version.js"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

interface JsonSchemaProp {
  type?: string | string[]
  enum?: unknown[]
  $ref?: string
  items?: JsonSchemaProp
  properties?: Record<string, JsonSchemaProp>
  required?: string[]
  oneOf?: JsonSchemaProp[]
  anyOf?: JsonSchemaProp[]
  description?: string
  additionalProperties?: boolean | JsonSchemaProp
}

interface JsonSchemaDef {
  $ref?: string
  definitions?: Record<string, JsonSchemaProp>
}

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCHEMA_PATH = join(__dirname, "..", "schemas", "webview-host.json")
const OUTPUT_PATH = join(__dirname, "..", "..", "..", "docs", "spec", "webview-host-protocol.md")

const file = JSON.parse(readFileSync(SCHEMA_PATH, "utf-8")) as {
  definitions: Record<string, JsonSchemaDef>
}

// ===== 域分类 =====
// 用 schema 名字前缀启发式归类。bidirectional 缺省 true；token/hook/subagent
// 仅 host → webview 单向，FromWebviewSchema 是 z.never() 不该出现在文档里。
type Domain = {
  key: string
  title: string
  description: string
  prefixes: string[]
  bidirectional?: boolean
}

const DOMAINS: Domain[] = [
  { key: "chat", title: "Chat（对话）", description: "用户消息、助手回复、工具卡片、思考过程、变更摘要。", prefixes: ["Chat", "SendMessage", "Cancel", "ChatMessage", "Loading", "ClearChat", "ErrorMessage", "ToolCard", "Thinking", "ThinkingDelta", "ChangeSummary", "FileChange", "ChatHistoryInit", "ChatHistoryPush", "InjectToInput", "Ready", "Retry", "ImageBlock", "TaskItem"] },
  { key: "permission", title: "Permission（权限）", description: "工具调用权限审批、权限模式切换。", prefixes: ["Permission", "SetPermissionMode", "ClearPermissionQueue", "InterruptPending"] },
  { key: "capabilities", title: "Capabilities（能力）", description: "ADE 模型能力快照（仅单向：host → webview）。", prefixes: ["AdeCapabilities", "Capabilities"], bidirectional: false },
  { key: "modelRouting", title: "Model Routing（ADE 模型路由）", description: "ADE 全局 Auto / 固定模型选择、应用进度与运行时重载状态。", prefixes: ["AutoRouting", "CliModelRouting", "ModelRouting", "RequestModelRouting", "UpdateAdeModelRouting"] },
  { key: "auth", title: "Auth（认证 / ADE）", description: "登录、登出、ADE 实例选择。", prefixes: ["Auth", "Ade", "Login", "Logout", "SelectAde", "RefreshAdeList", "TabAdeState", "DeleteLoginHistory", "ClearLoginHistory"] },
  { key: "files", title: "Files（文件）", description: "文件打开、diff、列表查询、工作区切换。", prefixes: ["Files", "OpenFile", "OpenTempFile", "OpenExternal", "ListFiles", "FileList", "Cwd", "WorkspaceFolders", "SelectWorkspace"] },
  { key: "slashCommands", title: "Slash Commands（斜杠命令）", description: "命令列表加载与刷新。", prefixes: ["SlashCommand", "ReloadCommands"] },
  { key: "skills", title: "Skills（技能）", description: "自定义技能列表加载、删除、同步。", prefixes: ["Skills", "Skill", "CustomSkill", "RemoteSkillItem", "LoadCustomSkills", "OpenCustomSkill", "DeleteCustomSkill", "SyncSkill", "SyncConfirm", "SyncConflict", "SyncResult"] },
  { key: "plugin", title: "Plugin（插件 / Marketplace）", description: "插件 / marketplace 增删启停。所有操作走 pluginMgr:op 嵌套 union。", prefixes: ["Plugin", "PluginMgr", "Marketplace", "AvailablePlugin"] },
  { key: "history", title: "History（会话历史）", description: "历史会话列表、恢复、删除、导出。", prefixes: ["History", "NewSession", "LoadHistory", "ResumeSession", "DeleteSession", "ExportSession", "RenameSession", "OpenLogForSession", "ForkSession", "OpenForkOrigin", "OpenForkChild", "SessionFork", "ScrollToMessage"] },
  { key: "outputStyle", title: "Output Style（输出样式）", description: "切换 AI 输出风格（Explanatory / Learning / 自定义）。", prefixes: ["OutputStyle", "OutputStyles", "SetOutputStyle"] },
  { key: "mcp", title: "MCP（Model Context Protocol）", description: "MCP server 配置、连接状态、工具列表。", prefixes: ["Mcp"] },
  { key: "memory", title: "Memory（记忆）", description: "用户偏好 / 项目偏好的写入与撤销；撤销由最近记忆侧栏触发（# 内联记忆入口已于 2026-07-10 移除，write 通道保留）。", prefixes: ["Memory"] },
  { key: "token", title: "Token（用量）", description: "上下文窗口使用情况推送（仅单向：host → webview）。", prefixes: ["Token", "ApiUsage"], bidirectional: false },
  { key: "hook", title: "Hook（钩子事件）", description: "PreToolUse / PostToolUse 等 27 个 hook 事件透传（仅单向）。", prefixes: ["Hook"], bidirectional: false },
  { key: "subagent", title: "Subagent（子代理时间线）", description: "Task 工具派发的 subagent 输出聚合（仅单向）。", prefixes: ["Subagent", "ToolStats"], bidirectional: false },
  { key: "settings", title: "Settings（设置）", description: "设置读取 / 更新 / 多来源（user / workspace / policy）合并与元数据。", prefixes: ["Settings", "SettingMeta"] },
  { key: "update", title: "Update（扩展自更新）", description: "更新检查、下载进度、触发安装、窗口重载。", prefixes: ["Update", "CheckUpdate", "SkipUpdate", "TriggerUpdate", "ReloadWindow"] },
  { key: "logQuery", title: "Log Query（会话日志）", description: "SessionLogger 数据面：日志查询 / 搜索 / 导出 / 导入 / 维护。", prefixes: ["LogQuery", "LogSearch", "LogExport", "LogImport", "LogDiagnostics", "LogList", "LogMaintenance", "LogOverview"] },
  { key: "timing", title: "Timing（交互耗时）", description: "每轮交互 TurnRecord / 模型与工具调用耗时推送（仅单向）。", prefixes: ["Timing", "Turn", "ModelCall", "ToolCall", "ToolStatus"], bidirectional: false },
  { key: "expertMode", title: "Expert Mode（专家模式）", description: "专家模式开关与状态同步。", prefixes: ["ExpertMode", "SetExpertMode"] },
  { key: "generationStatus", title: "Generation Status（生成状态）", description: "生成状态事件推送（仅单向：host → webview）。", prefixes: ["GenerationStatus"], bidirectional: false },
  { key: "notice", title: "Notice（错误通知）", description: "内核 error_notice typed 事件的宿主分派（仅单向）。", prefixes: ["Notice", "ErrorNotice"], bidirectional: false },
  { key: "sessionChanges", title: "Session Changes（会话净差异）", description: "输入框上方会话 diff 汇总：绑定下发、快照推送、手动刷新与原生 diff 打开（spec 2026-09-07-composer-diff-summary）。", prefixes: ["SessionChanges", "SessionFileDiff", "RefreshSessionChanges", "OpenSessionFileDiff"] },
]

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const fromWvName = (key: string) => `${capitalize(key)}FromWebviewSchema`
const fromExtName = (key: string) => `${capitalize(key)}FromExtensionSchema`

// 跳过顶层 union（FromExtensionSchema / FromWebviewSchema）——它们是所有域 .options 展开，不需要单独渲染
const SKIP_NAMES = new Set(["FromExtensionSchema", "FromWebviewSchema"])

function classifySchema(name: string): string | null {
  if (SKIP_NAMES.has(name)) return null
  // 去掉 Schema 后缀
  const base = name.replace(/Schema$/, "")
  for (const dom of DOMAINS) {
    for (const prefix of dom.prefixes) {
      if (base === prefix || base.startsWith(prefix)) return dom.key
    }
  }
  return "uncategorized"
}

// ===== 字段表渲染 =====

function refToName(ref: string): string {
  return ref.replace("#/definitions/", "")
}

function formatType(prop: JsonSchemaProp): string {
  if (prop.$ref) return `[\`${refToName(prop.$ref)}\`](#${refToName(prop.$ref).toLowerCase()})`
  if (prop.enum) return prop.enum.map(v => `\`${JSON.stringify(v)}\``).join(" \\| ")
  if (prop.oneOf || prop.anyOf) return "union（多个变体，见 schema）"
  if (Array.isArray(prop.type)) return prop.type.map(t => `\`${t}\``).join(" \\| ")
  if (prop.type === "array") {
    const items = prop.items ? formatType(prop.items) : "any"
    return `array of ${items}`
  }
  if (prop.type === "object") return "object"
  if (prop.type) return `\`${prop.type}\``
  return "any"
}

function renderObjectTable(name: string, def: JsonSchemaDef): string {
  // 处理 $ref + definitions 间接引用
  const inner = def.definitions ? def.definitions[name] : (def as JsonSchemaProp)
  if (!inner || !inner.properties) {
    return `_(no properties; raw schema: see schemas/webview-host.json)_\n`
  }
  const required = new Set(inner.required ?? [])
  const rows = Object.entries(inner.properties).map(([key, prop]) => {
    const optionalMark = required.has(key) ? "✓" : ""
    return `| \`${key}\` | ${formatType(prop)} | ${optionalMark} | ${prop.description ?? ""} |`
  })
  return `| 字段 | 类型 | 必填 | 描述 |\n|---|---|---|---|\n${rows.join("\n")}\n`
}

// ===== 主渲染 =====

const grouped: Record<string, Array<{ name: string; def: JsonSchemaDef }>> = {}
for (const dom of DOMAINS) grouped[dom.key] = []
grouped["uncategorized"] = []

for (const [name, def] of Object.entries(file.definitions)) {
  const dom = classifySchema(name)
  if (dom === null) continue // 顶层 union 跳过
  grouped[dom].push({ name, def })
}

let md = `# Webview ↔ Host Protocol Spec

**版本**：HOST_PROTOCOL_VERSION ${HOST_PROTOCOL_VERSION}（详见 \`packages/loom-host-protocol/src/version.ts\`）
**自动生成**：本文档由 \`packages/loom-host-protocol/scripts/gen-spec-doc.ts\` 从
\`schemas/webview-host.json\` 生成。**禁止手改**——改 zod schema → 跑
\`npm run gen:protocol-schema && npm run gen:protocol-doc\` 重新生成。

## 协议总览

Webview ↔ Host 是 Loom 跨平台架构 Layer 1 ↔ Layer 2 的契约层：

\`\`\`
┌──────────────────────┐
│  webview-ui (React)  │  Layer 1
└─────────┬────────────┘
          │ FromWebview / FromExtension（本协议）
┌─────────▼────────────┐
│  Host adapter        │  Layer 2
│  (VSCode / VS / ...) │
└─────────┬────────────┘
          │ stream-json（icode-protocol，独立协议）
┌─────────▼────────────┐
│  icode binary        │  Layer 3
└──────────────────────┘
\`\`\`

任何 IDE 实现 Layer 2 host adapter，都需要遵守本协议契约。Host 只做协议转发 + IDE 能力适配（openFile / openDiff / 文件列表等），不修改协议本身。

## 总体设计原则

1. **discriminated union**：所有消息以 \`type\` 字段判别，可静态推导分支
2. **timestamp = 毫秒数字**：跨平台稳定，不接受 Date / ISO string
3. **safeParse 不抛**：运行时校验失败返回 null + log，不阻塞业务
4. **passthrough 字段**：未来兼容性新增字段不破老 host
5. **strict 模式可选**：\`LOOM_PROTOCOL_STRICT=1\` 启用 webview 端运行时校验

## ${DOMAINS.filter(d => (grouped[d.key] ?? []).length > 0).length} 个消息域

`

// 索引表
md += `| 域 | 描述 | FromWebview union | FromExtension union |\n|---|---|---|---|\n`
for (const dom of DOMAINS) {
  if ((grouped[dom.key] ?? []).length === 0) continue
  const wv = dom.bidirectional === false ? "—" : `\`${fromWvName(dom.key)}\``
  md += `| ${dom.title} | ${dom.description} | ${wv} | \`${fromExtName(dom.key)}\` |\n`
}
md += "\n"

// 端到端典型时序图（手写）
md += `## 端到端时序图

### 场景 1：用户发消息 + 收回复（chat 域）

\`\`\`
webview                  host                     icode binary
   │                       │                        │
   │ sendMessage           │                        │
   ├──────────────────────▶│                        │
   │                       │ {type:"user",...}      │
   │                       ├───────────────────────▶│
   │                       │                        │
   │ loading: true         │ chatMessage (stream)   │
   │◀──────────────────────┤◀───────────────────────┤
   │                       │                        │
   │ chatMessage (delta)   │                        │
   │◀──────────────────────┤                        │
   │                       │                        │
   │ loading: false        │                        │
   │◀──────────────────────┤                        │
\`\`\`

### 场景 2：工具调用权限审批（permission 域）

\`\`\`
webview                  host                     icode binary
   │                       │                        │
   │                       │ tool_use(Bash, "ls")   │
   │                       │◀───────────────────────┤
   │ permissionRequest     │                        │
   │◀──────────────────────┤                        │
   │ (用户点 allow)        │                        │
   │ permissionResponse    │                        │
   ├──────────────────────▶│                        │
   │                       │ permission ok          │
   │                       ├───────────────────────▶│
   │                       │ tool_result            │
   │                       │◀───────────────────────┤
   │ toolCard (completed)  │                        │
   │◀──────────────────────┤                        │
\`\`\`

### 场景 3：MCP server 连接 + 状态变更（mcp 域）

\`\`\`
webview                  host                  mcp server
   │                       │                       │
   │ mcp:ready             │                       │
   ├──────────────────────▶│                       │
   │ mcp:snapshot (init)   │                       │
   │◀──────────────────────┤                       │
   │                       │                       │
   │ mcp:reconnectServer   │                       │
   ├──────────────────────▶│                       │
   │                       │ connect               │
   │                       ├──────────────────────▶│
   │ mcp:snapshot (status= │                       │
   │   connecting)         │                       │
   │◀──────────────────────┤                       │
   │                       │ ready                 │
   │                       │◀──────────────────────┤
   │ mcp:snapshot (status= │                       │
   │   connected, tools)   │                       │
   │◀──────────────────────┤                       │
\`\`\`

### 场景 4：strict 模式 dev 端校验（运行时）

\`\`\`
扩展层启动                  webview
   │                          │
   │ LOOM_PROTOCOL_STRICT=1   │
   │ 检测到，发配置帧         │
   │ protocol:configure       │
   ├─────────────────────────▶│
   │                          │ ipcBridge.onMessage 内部
   │                          │ strictModeEnabled = true
   │                          │
   │ 任何消息（如 toolCard）  │
   ├─────────────────────────▶│ parseFromExtension 校验
   │                          │  ├ pass → handler 正常分派
   │                          │  └ fail → console.warn +
   │                          │       counter++（不阻塞）
\`\`\`

## 消息域详细字段

`

for (const dom of DOMAINS) {
  const items = grouped[dom.key] ?? []
  if (items.length === 0) continue
  md += `### ${dom.title}\n\n${dom.description}\n\n`
  // 排序：先列 *FromWebviewSchema / *FromExtensionSchema 作索引，再列其他 schema
  items.sort((a, b) => a.name.localeCompare(b.name))
  for (const { name, def } of items) {
    md += `#### ${name}\n\n`
    md += renderObjectTable(name, def)
    md += "\n"
  }
}

if ((grouped["uncategorized"] ?? []).length > 0) {
  md += `## 未分类\n\n以下 schema 未匹配任何域分类规则——更新 \`scripts/gen-spec-doc.ts\` 的 \`DOMAINS\` 表 prefixes。\n\n`
  for (const { name } of grouped["uncategorized"]!) {
    md += `- \`${name}\`\n`
  }
}

md += `

## 协议演进规则

- **兼容性变更**（加可选字段、加新消息类型 / 新枚举值）→ minor 升级
- **破坏性变更**（改字段语义、删字段、改必填）→ major 升级 + 文档迁移指南
- **新增域** → 在 zod 各域文件加 schema → \`webview/index.ts\` 顶层 union 展开
  \`.options\` → 跑 \`gen:protocol-schema\` → 跑 \`gen:protocol-doc\` → 提交

## 参考

- 总设计：\`docs/cross-platform/01-scope-and-roadmap.md\`
- Phase 2 详细计划：\`docs/cross-platform/02-webview-host-protocol-plan.md\`
- 实现：\`packages/loom-host-protocol/\`
- 单测：\`packages/loom-host-protocol/tests/unit/\`
- 漂移检查：\`npm run check:protocol\`
`

mkdirSync(dirname(OUTPUT_PATH), { recursive: true })
writeFileSync(OUTPUT_PATH, md)
console.log(`OK ${OUTPUT_PATH}`)
console.log(`  共 ${Object.values(grouped).reduce((sum, items) => sum + items.length, 0)} schema，分布在 ${DOMAINS.length} 个域`)

const uncategorized = grouped["uncategorized"] ?? []
if (uncategorized.length > 0) {
  // hard-fail：未分类 schema 会落进 docs 末尾的"未分类"段，外部消费者看不懂。
  // 强制开发者更新 DOMAINS 表 prefixes 后重跑。
  console.error(`  ✗ ${uncategorized.length} schema 未分类：${uncategorized.map(s => s.name).join(", ")}`)
  console.error("  修：更新 scripts/gen-spec-doc.ts DOMAINS 表的 prefixes 数组")
  process.exit(1)
}
