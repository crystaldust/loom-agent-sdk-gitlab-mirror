# 全仓品牌去残留与环境变量替换规划

日期：2026-11-17。状态：已完成（P1–P5 全部落地，并通过源码与二进制门禁测试）。基线排查依据：[claude-env-vars-and-traces.md](file:///Users/zongfei/code/aicoda/loom-agent-sdk/docs/reference/claude-env-vars-and-traces.md)。

## 1. 现状规模与替换边界

经对仓库非测试源码全量统计，当前项目内待清理或替换的 Claude / Anthropic 痕迹分布如下：

| 类别 | 源码命中数 | 涉及文件数 | 说明 |
|---|---|---|---|
| CLAUDE_CODE_ 前缀变量 | 881 处 | 245 个 | SDK 设置端 17 个，Runtime 源码含休眠分支，二进制含 183 个去重名 |
| 其他 CLAUDE_ 前缀变量 | 341 处 | 94 个 | 含 CLAUDE_CONFIG_DIR、CLAUDE_STREAM_ 系列、模型配置常量等 |
| ANTHROPIC_ 前缀变量 | 321 处 | 59 个 | SDK 设置端 8 个（直连改由内存传参后 env 可彻底转为内部品牌名） |
| .claude 路径与锁文件 | 347 处 | 121 个 | 含 ~/.claude/、.claude/settings.json、.claude.json.lock 等 |
| Claude 品牌与遗留服务字面量 | 226 处 | 121 个 | 含 Claude Code、claudeai-proxy、claude-in-chrome、claude.ai URL |
| claude- 开头模型名硬编码 | 221 处 | 33 个 | 主要位于 runtime/icode/src/utils/model/ 的默认回退表与常量 |

### 1.1 必须保留的外部协议边界（不可更改）

为保证与 DeepSeek / Anthropic Messages 兼容端点的网络互通，以下协议规范与第三方库边界必须保留：

1. **SDK 公开协议标识**：`ModelConfig.protocol = "anthropic-messages"`。
2. **HTTP 请求规范**：请求路径 `/v1/messages`、标准消息结构（`message_start`、`content_block_*`、`message_delta`、`message_stop`）、鉴权头 `X-Api-Key` / `Authorization: Bearer` 及 `@anthropic-ai/sdk` 依赖所需的基础协议头（如 `anthropic-version`）。
3. **第三方依赖包自身字符串**：`node_modules/@anthropic-ai/sdk/client.mjs` 内部自身读取的 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`ANTHROPIC_BASE_URL`、`ANTHROPIC_LOG` 属于上游 npm 包字节，会在编译时打入二进制，不建议修改第三方 `node_modules`。
4. **宿主环境清扫黑名单**：[env.ts](file:///Users/zongfei/code/aicoda/loom-agent-sdk/src/env.ts) 启动子进程时，仍须保留按 `ANTHROPIC_`、`CLAUDE_` 前缀过滤宿主机环境变量的清扫防御，防止开发机个人设置干扰子进程；但清洗完之后，子进程仅传递新品牌前缀变量，不再写入任何 `CLAUDE_*` 或 `ANTHROPIC_*`。

## 2. 品牌命名规范（暂定 LOOM_，实施前确认）

暂按本项目已有品牌约定（`LOOM_PRODUCT_NAME = "Loom"`、包名 `@loom/agent-sdk`、已有前缀 `LOOM_*`）定义映射规则；若对接方有指定独立品牌名（如 `<BRAND>`），按同样映射表批量生成即可：

| 原始模式 | 目标模式（以 LOOM 为例） | 说明 |
|---|---|---|
| CLAUDE_CODE_xxx | LOOM_xxx | 去除 _CODE_ 层级或统一合并至 LOOM_ 命名空间 |
| CLAUDE_CONFIG_DIR | LOOM_CONFIG_DIR | 运行期配置目录环境变量 |
| CLAUDE_STREAM_xxx / CLAUDE_ENABLE_xxx | LOOM_STREAM_xxx / LOOM_ENABLE_xxx | 流式超时、重试与看门狗环境变量 |
| ANTHROPIC_BASE_URL / MODEL / SMALL_FAST_MODEL 等 | LOOM_BASE_URL / LOOM_MODEL / LOOM_SMALL_FAST_MODEL 等 | 直连模式下内部显式传参给 Anthropic 客户端，不再依赖 ANTHROPIC_ env |
| ~/.claude / .claude / .claude.json | ~/.loom / .loom / .loom.json | 统一运行目录与锁文件前缀 |
| CLAUDE_AI_BASE_URL (claude.ai) | 移除或替换为配置化 / 禁用空实现 | 去除硬编码外部站点 URL |
| claude-3 / claude-opus / claude-sonnet 等默认回退 | 移除或仅保留显式模型配置校验 | Direct-Provider 模式始终使用 ModelConfig.model |

## 3. 分阶段实施计划（P1–P5）

### P1：SDK 与 Runtime 活跃直连链路变量替换（优先闭环）

- **范围**：`src/env.ts`、`src/errors.ts`、`tests/unit/env.test.ts` 及 Runtime 活跃直连链路（`envUtils.ts`、`client.ts`、`claude.ts`、`context.ts`、`thinking.ts`、`betas.ts`、`streamGuards.ts`、`BashTool.tsx`、`model.ts`、`QueryEngine.ts`、`query.ts`、`appServerTurnRunner.ts`、`appServerDaemon.ts`）。
- **核心改造**：
  1. `src/env.ts` 保持剥离宿主 `ANTHROPIC_`、`CLAUDE_`、`LOOM_`、`ICODE_` 前缀，随后只注入 `LOOM_*` 变量（包括 `LOOM_CONFIG_DIR`、`LOOM_BASE_URL`、`LOOM_MODEL`、`LOOM_SMALL_FAST_MODEL`、`LOOM_DISABLE_THINKING`、`LOOM_DISABLE_BACKGROUND_TASKS`、`LOOM_DISABLE_AUTO_MEMORY`、`LOOM_DISABLE_CONTEXT_MDS`、`LOOM_MAX_CONTEXT_TOKENS`、`LOOM_MAX_OUTPUT_TOKENS`、`LOOM_STREAM_IDLE_TIMEOUT_MS` 等）。
  2. `runtime/icode/src/utils/envUtils.ts`（`getClaudeConfigHomeDir` 重命名为 `getLoomConfigHomeDir`）及活跃模块全部改为读取 `LOOM_*` 变量，彻底断绝活跃链路对 `CLAUDE_*` / `ANTHROPIC_*` 环境变量的依赖。
  3. 确保 `client.ts` 直连分支显式传入 `baseURL`、`apiKey`、`authToken`，不让 `@anthropic-ai/sdk` 回退读取环境变量。
- **阶段验收**：`npm run typecheck && npm run build && npm run build:runtime:host && npm test` 及 Electron 冒烟测试全部通过。

### P2：配置路径、硬编码 URL 与用户可见品牌文案清理

- **范围**：`runtime/icode/src/constants/product.ts`、路径解析模块（`utils/config.ts`、`memdir/paths.ts`、`skills/loadSkillsDir.ts`、`keybindings/*`）、`runtime/packages/loom-config/src/` 及工具提示词。
- **核心改造**：
  1. 移除 `product.ts` 中的 `https://claude.ai`、`claude-ai.staging.ant.dev`、`getClaudeAiBaseUrl`。
  2. 将 `.claude/`、`~/.claude/`、`.claude.json`、`.claude.json.lock`、`.claude/settings.json`、`CLAUDE.md` 全量替换为 `.loom/`、`.loom.json`、`.loom.json.lock`、`.loom/settings.json`、`LOOM.md`。
  3. 清理工具描述与错误提示中残留的 `Claude Code`、`Claude` 品牌字面量，统一引用 `LOOM_PRODUCT_NAME`。
- **阶段验收**：非测试代码中 `.claude/` 与 `claude.ai` 命中归零；`npm test` 通过。

### P3：Runtime 全仓剩余休眠环境变量与模型常数重命名

- **范围**：`runtime/icode/src/` 全仓剩余 240+ 个文件与 `runtime/packages/loom-host-protocol` / `loom-binary-env` 中的全部 `CLAUDE_CODE_*`、`CLAUDE_*`、`ANTHROPIC_*` 环境变量与常量（如 `CLAUDE_3_5_HAIKU_CONFIG` 等历史模型表）。
- **核心改造**：
  1. 编写确定性映射脚本对非活跃分支（OAuth、Bridge、Plugins、Tmux、REPL、云厂商适配、遥测开关等）统一重命名为 `LOOM_*` 命名空间。
  2. 清理或抽象 `utils/model/configs.ts`、`constants/modelCost.ts` 中的 `claude-*` 默认模型常量名（防止非预期回退和二进制字符串泄漏）。
  3. 同步更新 `runtime/packages/loom-host-protocol/src/app-server/v1/index.ts` 中的同步环境变量白名单。
- **阶段验收**：`runtime/` 与 `src/` 非测试源码中 `CLAUDE_` 与 `ANTHROPIC_` 环境变量名（除 `src/env.ts` 宿主剥离前缀常量外）全部替换为目标品牌前缀。

### P4：HTTP 扩展头与遗留生态枚举清理

- **范围**：`client.ts`（`x-claude-remote-*`）、`networkDetailWriter.ts`、`emitKernelTrace.ts`、`cli/handlers/mcp.tsx`、`coreSchemas.ts`。
- **核心改造**：
  1. 移除直连无关的 `x-claude-remote-container-id`、`x-claude-remote-session-id` 请求头发送逻辑。
  2. 清理 `claudeai-proxy`、`claude-in-chrome` 等未使用枚举或重命名为中性标识（同时保留必须兼容外部响应日志脱敏用的过滤键名清单注释）。
- **阶段验收**：出站 HTTP 请求中不出现任何 `x-claude-*` 请求头。

### P5：二进制与源码自动化门禁固化

- **范围**：新增 `tests/unit/brandCleanliness.test.ts` 与编译后二进制检测脚本。
- **门禁规则**：
  1. **源码门禁**：扫描 `src/`、`examples/`、`scripts/`、`runtime/icode/src/`、`runtime/packages/` 非测试源码，禁止出现新的 `CLAUDE_*`、`ANTHROPIC_*` 环境变量读取/写入（`src/env.ts` 的宿主前缀隔离常量白名单除外）与 `claude.ai` URL。
  2. **产物门禁**：对编译后的 `dist/runtime/<target>/loom-runtime` 执行 `strings` 扫描，验证我方源码引入的 `CLAUDE_CODE_*`、`CLAUDE_*`、`ANTHROPIC_*`（排除 `@anthropic-ai/sdk` 第三方包内置 4 项及标准 HTTP 协议头常量）全部清零。
  3. 同步更新 [claude-env-vars-and-traces.md](file:///Users/zongfei/code/aicoda/loom-agent-sdk/docs/reference/claude-env-vars-and-traces.md) 记录迁移前后对比结果。

## 4. 风险与回滚控制

1. **第三方 SDK 内部环境变量回退失效风险**：`@anthropic-ai/sdk` 若在未传参数时回落读取 `process.env.ANTHROPIC_*`，而我们仍保留宿主前缀剥离，则必须保证 `client.ts` 与 `sideQuery.ts` 等所有构造客户端的地方均已显式传参，P1 完成后立即用真实 Runtime E2E 验证。
2. **批量重命名误伤测试或 JSON Schema 字段**：重命名仅针对环境变量名、内部函数名、本地路径与品牌文案；外部 JSON-RPC 协议字段和 Anthropic Messages payload 字段（如 `content_block_delta`、`message_stop`）严禁改动。
3. **分阶段提交与验证**：每完成一个阶段（P1–P5）立即运行 `npm run typecheck && npm run build && npm run build:runtime:host && npm test` 与 Electron 冒烟测试，确保每步可独立核验与回滚。
