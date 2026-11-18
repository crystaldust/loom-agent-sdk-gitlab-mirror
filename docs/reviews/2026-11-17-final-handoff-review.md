# Agent SDK 交接前最终复核

日期：2026-11-17。范围限于当前 SDK 仓库，不修改 loom-agent-client、loomx、凭证或 .env。当前目录没有 .git，本次仅完成本地修复、构建与文档交付。

本轮先完成 Runtime 到 SDK 的最小可信桥接，再冻结对接文档；不以文档或界面示例替代后端行为。公开 API 保持 createAgentSession、AgentSession、AgentEvent、InteractionResponse、RunResult 等现有契约。

## 发现与处理

1. 私有 Runtime 控制入口未完整收窄。

   appServerDaemon 原先仍分派完整 CLI 方法；握手版本、thread/start 的非模型字段和线程操作也未统一校验。正常 SDK 会发送安全参数，但私有入口本身未执行首版边界。旧 Runtime 上四项反例失败。

   修复位置：src/protocol/v1.ts，runtime/icode/src/cli/directProviderRpc.ts:29，appServerDaemon.ts:243，appServerDaemonIO.ts:57。只允许六个 SDK 方法，严格校验请求、v1 握手与线程身份，共用 SDK schema；固定默认权限、免持久化和八工具。非法 JSON/envelope 关闭 direct 通道；验证后才交给原执行器，没有新建一套线程状态或通用 RPC 框架。

   同时将成功/失败 ACK 统一放到 busy 释放之后。最终六项回归验证非法字段/方法/线程、失败后重试、停止后替换，以及真实连续两轮 SSE 任务；均通过。此问题按私有契约边界不完整报告，不冒充已证实的公开 SDK 远程权限绕过。

2. 公开问答类型与内核答案格式不一致。

   SDK 接受问题 ID 和 string[]，原实现却直接发送给只接受“问题正文 → 字符串”的内核；重复 header 也可能产生重复 ID。修前两项问答回归失败。

   修复位置：src/sessionOwner.ts:84、110、408。生成交互内唯一问题 ID，将 ID 和多选数组转换为内核格式，保留原有正文键兼容，并拒绝不属于当前问题的答案键。examples/electron/renderer.js 改用问题 ID。真实 Runtime 测试确认多选答案完整进入后续工具结果，没有由工具报错掩盖回填成功。

3. SDK 对握手能力和明确错误码的消费不完整。

   原实现只校验协议版本，缺少 thread-api 能力仍可创建会话；部分明确 SDK 错误码及后端 invalid_params 被错误归为 runtime_crashed，诊断文本还可能覆盖明确错误类型。修前能力回归一项、错误码回归两项失败。

   修复位置：src/appServerClient.ts:164、src/errors.ts:3、54。要求确认 thread-api，并优先保留类型化错误码，将私有校验/协议错误映射到公开错误码，最后才按旧诊断文本归类。

4. 对接资料改为一个维护来源。

   新增 docs/integration.md，覆盖实际安装、目录、模型、事件、交互、结果、IPC、生命周期和排错。pack-delivery 从该文件复制 INTEGRATION.md；tgz 同时包含 docs/integration.md，保证包内 README 链接可用。更新 README 和设计中的状态描述，避免将 baseline 交叉构建写成客户 CPU/glibc 或固定容器验收通过。

## 验证结果

| 检查 | 结果 |
|---|---|
| 独立后端桥接回归 | 最终重建后 6/6，无跳过，含连续两轮正常请求/响应 |
| SDK 问答、能力和错误码聚焦检查 | 修前失败证据已保存；修后均通过 |
| npm run pack:delivery | 类型检查、SDK、Linux baseline Runtime、包检查及文档同步退出 0 |
| npm test | 12 个文件，72/72，无跳过 |
| 文档代码与格式 | 7 段 TypeScript 编译零诊断，JSON 示例可解析，Markdown 链接可用 |
| Electron 无头 | ready、completed、deltaCount=2，退出 0 |
| 真实进程清理 | dispose，以及执行命令时收到非法私有控制帧后，记录的 Runtime/Python/sleep PID 全部消失 |
| 完整包检查 | 12 个文件、零生产依赖、无源码目录/map/构建机路径；两个 Linux ELF64 x86-64 均 0755 |
| 最终文档同步 | 源文件、包内文件和交付目录文件内容一致；最后文字调整后补跑交付回归 |

主代理证据位于 /tmp/loom-sdk-final-review-20261117/，关键日志为 questions-before.log、capability-before.log、errors-before.log、test-final.log、pack-handoff.log、electron-smoke.log、malformed-cleanup-smoke.log 和 delivery-handoff-test.log。独立桥接证据位于 /tmp/loom-sdk-final-bridge/，以 before.log、after-final.log 为准。

对接文档：docs/integration.md，交付副本 dist/delivery/INTEGRATION.md，包内副本 docs/integration.md。

当前 tgz：dist/delivery/loom-agent-sdk-0.1.0.tgz。

SHA-256：8ea079d845dea28434cd746cc4379c572ea715be8a67f3c552fa40c52d8f3144。

以上执行证据来自 macOS arm64、Node 22.21.1、Bun 1.3.11 与本地可控模型服务。客户 Linux 的 CPU/glibc/ELF 策略、electron-builder 实包和真实 DeepSeek 部署仍未验收；对接文档对此保留明确边界。本轮没有发布公共 registry 或进行生产推广。
