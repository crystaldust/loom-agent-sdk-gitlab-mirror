# @loom/config

`@loom/config` 是 **loom-cli + 主项目扩展** 共享的配置层 —— `~/.loom` 路径约定、credentials 读写、ADE URL/model 解析、atomic write 工具。**Single source of truth**，禁止任何一方私下重新实现同语义函数。

## 四组导出

### 1. paths — `~/.loom/` 目录约定

```ts
import { loomHomeDir, credentialsPath, loomProjectsDir } from "@loom/config"

loomHomeDir()        // ~/.loom
credentialsPath()    // ~/.loom/credentials.json
loomProjectsDir()    // ~/.loom/projects
```

跨宿主统一走 `~/.loom`（不能落到 `~/.claude`），插件 / 历史会话 / skills 都按这个目录组织。

### 2. credentials — 登录态读写

```ts
import {
  readCredentials,
  writeCredentials,
  clearCredentials,
  type Credentials,
  type AdeData,
  type AdeModel,
} from "@loom/config"

const creds = await readCredentials()  // null 表示未登录或文件损坏
if (!creds) { /* 引导登录 */ }

await writeCredentials({
  version: 1,
  serverUrl: "https://playground.aicoda.tech",
  token: "...",
  userInfo: { userId: 42, username: "alice", ... },
  selectedAdeId: 7,
  adeList: [...],
  updatedAt: new Date().toISOString(),
  updatedBy: "vscode" | "cli",
})

await clearCredentials()  // logout
```

不变式：
- `version: 1` 不识别就当未登录（不抛，stderr warn）
- 文件 JSON 损坏不抛，stderr warn 后当未登录
- `writeCredentials` 自动 `mkdir -p ~/.loom (0700)` + atomic write 0600
- **该文件被 vscode 扩展和 loom-cli 同时读写**，任何一方加字段必须保持向前兼容
- `updatedBy` 字段用来定位"是哪边写的"，方便排查（vscode 写完 cli 读 vs. cli 写完 vscode 读）

### 3. adeUrl — ADE 服务地址 + 模型解析

```ts
import {
  buildAdeOpenAIUrl,
  getSelectedAdeModel,
  resolveAdeApiConfig,
} from "@loom/config"

// 拼 OpenAI 兼容入口
buildAdeOpenAIUrl(serverUrl, resourceId)
  // → `${serverUrl}/loom/ade/${resourceId}/worker/api/cline/openai_compatible`

// 选当前 ADE 启用的模型（status 归一匹配 "enable"，大小写/空白不敏感；全无 status 时回落首个）
const model = getSelectedAdeModel(adeList, selectedAdeId)

// 一站式：根据 credentials 解出 spawn binary 时需要的 baseURL / apiKey / model
const cfg = resolveAdeApiConfig(serverUrl, token, adeList, selectedAdeId)
// → { baseURL, apiKey: token, model: model?.name, adeId } | null
```

`resourceId ?? ade.id` 兜底很重要：早期 ADE 数据没 `resourceId` 字段，用 `id` 兜底保持向后兼容。

### 4. atomicWriteFile — 安全落盘

```ts
import { atomicWriteFile } from "@loom/config"

await atomicWriteFile("/path/to/file", content, {
  mode: 0o600,           // 必须显式传，否则会被 umask 默认 0o644 降权
  encoding: "utf8",      // 可选
})
```

实现：写到同目录 `.tmp.<random>` → fsync → rename。Windows 下 `EBUSY/EPERM/EACCES` 自动重试 3 次（10/50/200ms）。

**敏感数据务必显式传 `mode: 0o600`** —— rename 替换会按 umask 落盘，原本 0o600 的文件被覆盖会变成世界可读。

## Windows 权限说明

POSIX 0600 在 Windows 不生效，token 安全性靠 user profile 目录的 NTFS ACL（默认仅当前用户可访问）。如需更强保护，手动用 `icacls` 限制 `%USERPROFILE%\.loom\credentials.json`。

## 谁在用

- `packages/loom-cli/src/{cli,repl,preflight,commands/*}.ts` — 全套读写
- `src/auth/*`（扩展层登录持久化）
- `resources/icode/src/commands/ade/credentials.ts` — icode binary 内部也读（构建产物时这里被打进 binary）
- `packages/loom-binary-env/src/buildIcodeEnv.ts` — **只 inline 复制 `loomHomeDir()` 一行实现，不 import 本包**（叶子包零依赖原则）

drift 自检：`test/integration/binary-env-config-parity.test.ts`。

## 不变式

1. **`writeCredentials` 必须走 `atomicWriteFile`** — 直接 `fs.writeFile` 在 vscode + cli 同时写时可能产生半截文件
2. **credentials schema 是双向契约** — 加字段保持可选 + 兼容老数据；改字段语义必须 bump version 字段（目前 v1）+ 同时改 cli 和扩展两边的解析
3. **`paths` 模块永远只算路径，不做 I/O** — 任何 `existsSync` / `mkdirSync` 都属于调用方的事
4. **ADE 一定走 `resourceId ?? id` 兜底** — 老数据没 resourceId

## 测试

```bash
npm run test --prefix packages/loom-config
```

跨宿主端的契约测试（C# 客户端读这个文件）在 `test/visual-studio-contract/`。
