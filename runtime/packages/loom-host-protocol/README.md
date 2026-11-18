# @loom/host-protocol

Webview ↔ Host IPC 协议 —— **zod schema 单一来源** + 派生 TS 类型 + 派生 JSON Schema。loom-vscode、loomx Electron、IntelliJ / Visual Studio 宿主共享同一份契约。

> 与 `@loom/icode-sdk` 的关系：
> - `@loom/icode-sdk` 定义 **host adapter ↔ icode binary** 的 stream-json 协议（Layer 2 ↔ Layer 3）
> - `@loom/host-protocol` 定义 **webview-ui ↔ host adapter** 的 IPC 协议（Layer 1 ↔ Layer 2）
>
> 两者互不依赖。

## 状态

**v0.2.0** —— 15 个域全量上线（chat / permission / auth / files / slashCommands / skills / plugin / history / outputStyle / mcp / memory / update / token / hook / subagent），双产物（ESM + CJS）+ `./data` subpath 导出。

## 两层结构：webview/ vs data/

包内 schema 分两层：

```
src/
├── webview/      ← IPC 消息层（带 `type` discriminator，组成 discriminatedUnion）
├── data/         ← 业务实体载荷层（不带 `type`，纯数据 schema）
└── shared/       ← 跨层共用枚举 / 工具类型
```

| 用什么 | 用在哪 |
|---|---|
| `webview/*` | loom-vscode 扩展 ↔ webview-ui 走 postMessage 时用 |
| `data/*` | Electron / IntelliJ / VS 等 RPC 风格 host：消息壳由 RPC 协议自己定，复用 `data/*` 描述业务载荷 |

**绝大多数 host 应该 import `data/`**，只有走 `type`-discriminated postMessage 通道的 host（loom-vscode webview）才用 `webview/`。

## 用法

### 默认导出（webview 风格，主项目使用）

```ts
import { FromWebviewSchema, type FromWebview } from "@loom/host-protocol"

// safeParse，校验失败返回 null + log，不抛
const result = FromWebviewSchema.safeParse(rawJson)
if (!result.success) {
  logger.warn("invalid webview message", result.error)
  return
}
const msg: FromWebview = result.data
```

### data subpath（RPC 风格 host 使用）

```ts
import { ChatMessageDataSchema, type ChatMessageData } from "@loom/host-protocol/data"
// 或聚合命名空间
import { Data } from "@loom/host-protocol"
const parsed = Data.ChatMessageDataSchema.parse(payload)
```

### 协议版本

```ts
import { HOST_PROTOCOL_VERSION } from "@loom/host-protocol"
// 当前值见 src/version.ts（示例："0.3.0"）
```

## 双产物（ESM + CJS）

`package.json` 的 `exports` 同时挂 ESM 和 CJS：

| 消费方 | 解析到 |
|---|---|
| `import` from webview-ui (Vite ESM) | `dist/index.js` (ESM) |
| `require` from 扩展层 (CJS) | `dist-cjs/index.js` (CJS) |

构建脚本：
```bash
npm run build
# 1. tsc -p tsconfig.json       → dist/         (ESM)
# 2. tsc -p tsconfig.cjs.json   → dist-cjs/     (CJS)
# 3. cp scripts/dist-{esm,cjs}-package.json → dist{,-cjs}/package.json
```

第 3 步是关键：Node 需要 `dist/package.json` 含 `"type": "module"`，`dist-cjs/package.json` 含 `"type": "commonjs"`，否则会按上层 `loom-host-protocol/package.json` 解析（默认 CJS）导致 ESM 产物加载失败。

## 加新消息 / 加新字段的流程

1. **找域**：在 `src/data/<域>.ts` 加（或新建）数据 schema（不带 `type`）
2. **建消息**：如果要走 webview postMessage 通道，在 `src/webview/<域>.ts` 包一层带 `type` 字面量
3. **改 union**：在 `src/webview/index.ts` 把新域的 `.options` 加进 `FromWebviewSchema` / `FromExtensionSchema` 顶层 discriminated union
4. **`./data` 导出**：在 `src/data/index.ts` 加 `export * from "./<域>"`
5. **build + check**：
   ```bash
   npm run build --prefix packages/loom-host-protocol
   # 仓根：
   npm run check:protocol            # 漂移自检
   npm run gen:schema --prefix packages/loom-host-protocol  # 重新生成 schemas/webview-host.json
   ```
6. **版本**：
   - 加可选字段 / 加新消息 → `src/version.ts` minor 自增（如 0.2.0 → 0.3.0）
   - 改字段语义 / 删字段 / 改必填 → major 自增 + 写迁移文档

## 设计原则

1. **单一来源** — TS 类型由 `z.infer<typeof XxxSchema>` 反推，**禁止手写 interface**
2. **discriminated union** — 用 `z.discriminatedUnion("type", [...])`，运行时报错带明确字段提示
3. **timestamp = 毫秒数字** — 跨平台稳定，**不接受 Date / ISO string**
4. **不阻塞业务** — `safeParse` 而不是 `parse`，校验失败 log + 返回 null
5. **passthrough 用于上游不稳定字段** — plugin 域的 marketplace 数据走 `.passthrough()`，避免上游加字段就报错
6. **`./data` 不 import `./webview`** — 严格的层次依赖，data 是底层，webview 是消息壳

## 自检 / 漂移

- `npm run check:drift`（包内）= 比对 `schemas/webview-host.json` 是否和当前 zod 一致
- `npm run check:protocol`（仓根）= 跨包检查 webview-ui/src/types 是否仍能拿到正确的 TS 类型

CI 上跑 `npm run verify:ci` 会按 fresh build 顺序构建并跑这两个 check。

## 关键文件

```
src/
├── version.ts                ← HOST_PROTOCOL_VERSION（当前值见文件）
├── data/index.ts             ← `./data` subpath barrel
├── webview/index.ts          ← 默认入口的 discriminatedUnion 顶层 union
├── shared/                   ← memoryTarget / tokenEvent / pluginManagerMessages
schemas/webview-host.json     ← 由 zod 生成的 JSON Schema，CI 校验 drift
scripts/
├── gen-json-schema.ts        ← npm run gen:schema 生成 JSON Schema
├── gen-spec-doc.ts           ← npm run gen:doc 生成人类可读 spec
├── check-drift.ts            ← npm run check:drift 检查 JSON Schema 是否与 zod 同步
└── dist-{esm,cjs}-package.json ← 复制到 dist/ 让 Node 正确解析模块类型
```

## 测试

```bash
npm run test --prefix packages/loom-host-protocol
```

## 谁在用

- `webview-ui/src/**` — 通过 `@loom/host-protocol` 解析来自扩展的消息
- `src/webview/tabProvider.ts` — postMessage 的发出方，应当 `import type` 后构造消息
- `src/types/*.ts` — 部分镜像类型，**正在收敛到本包**，未来会 re-export 而非手写
- IntelliJ / Visual Studio 宿主 — 消费 `schemas/webview-host.json` 生成各自语言的类型
