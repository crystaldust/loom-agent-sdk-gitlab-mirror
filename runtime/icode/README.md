# Loom Runtime 内核

本目录存放 Loom Agent SDK 使用的 Runtime 源码，来自 Loom Agent Client 的 iCode 内核。SDK 在 Electron / Node.js 主进程持有会话并启动本机 Runtime，通过 stdin 和 stdout 上的 NDJSON 控制 app-server。直连模式使用宿主提供的模型地址、模型名和 API Key，通过 Anthropic Messages HTTP / SSE 协议请求模型。宿主 API、事件处理和接入示例见[SDK 对接文档](../../docs/integration.md)。

## 入口与扩展点

| 目录或入口 | 用途 |
| --- | --- |
| [src/bootstrap-entry.ts](src/bootstrap-entry.ts) | Runtime 构建入口，仅允许 `@loom/agent-sdk` direct-provider app-server 模式，禁止独立 CLI / 终端 UI 启动 |
| [src/cli/](src/cli/) | app-server 生命周期、turn 执行、模型直连、行业资料与事件归一化 |
| [src/services/api/](src/services/api/) 和 [src/tools/](src/tools/) | 模型传输、流处理和工具实现 |
| [shims/](shims/) 和 [vendor/](vendor/) | Bun 构建兼容层、原生适配与随 Runtime 构建复制的静态 ripgrep |
| [smoke/](smoke/) | 内核工具和子系统的开发冒烟测试与本地 Mock fixture |

当前 SDK 的公开接入入口是 `@loom/agent-sdk`。原独立 CLI 入口与交互式终端界面（`cli.tsx`、`main.tsx` 等）已移除并在 `bootstrap-entry.ts` 硬性禁止；直接运行 `loom-runtime`（含 `--version`、`--help` 等任意 CLI 参数）会立即报错退出。

## 源码构建与验证

交付构建使用 Bun 1.3.11 验证。先从仓库根目录运行 `npm install` 安装 Node.js 开发依赖，再在本目录执行以下命令。共享配置包使用自己的锁文件安装运行依赖，软链接指向本仓库的共享源码和 Runner 复用的进程树实现。

```bash
bun install
npm ci --omit=dev --prefix ../packages/loom-config
mkdir -p node_modules/@loom/icode-sdk/dist ../packages/node_modules
for package in acp-codec binary-env config host-protocol; do
  link="node_modules/@loom/$package"
  test -e "$link" || ln -s "../../../packages/loom-$package" "$link"
done
link=../packages/node_modules/@loom
test -e "$link" || ln -s ../../icode/node_modules/@loom "$link"
link=node_modules/@loom/icode-sdk/dist/processTree.ts
test -e "$link" || ln -s ../../../../../../src/processTree.ts "$link"
```

从仓库根目录构建当前宿主 Runtime 和 Linux x64 交付包，再运行 SDK 测试。

```bash
npm run build:runtime:host
npm run pack:delivery
npm test
```

本机构建输出位于 `dist/runtime/<platform>-<arch>/`。交付包内的 `loom-runtime` 与 `rg` 需要保持同级并具有执行权限。支持的构建目标和实际编译参数由[构建脚本](../../scripts/build-runtime.mjs)维护。

在本目录可用 `bun test src/<path>.test.ts` 运行聚焦的内核测试。SDK 集成以仓库根目录的 `npm test` 和[设计验收清单](../../docs/specs/2026-11-17-agent-sdk-extraction-design.md#12-首版验收清单)为准。
